import { apiClient } from '../client';
import { cacheService } from '../cacheService';
import { cryptoStorage } from '../cryptoStorage';
import {
  isCollegeStudent,
  formatISODate,
  getMondayOfWeek,
  normalizeDateToISO
} from '../lkUtils';

/**
 * Schedule caching model
 * ----------------------
 * The whole schedule is stored as a single blob per "API year":
 *
 *   schedule_year_<startYear> = {
 *     year: 2026,
 *     days: { 'YYYY-MM-DD': { at: <timestamp>, items: [lesson, ...], suspect?: true } }
 *   }
 *
 * The bucket follows the university API, which only accepts ranges inside
 * 1 August YYYY — 31 July YYYY+1 and answers 400 otherwise:
 *   {"message":["Допустимо только в рамках учебного года с 01.08.2027 по 31.08.2027"]}
 * Sticking to the server's own window means no request ever crosses a boundary.
 *
 * Readings (week / month) are just slices of that blob, so there is no longer any
 * need to reconstruct a week out of month caches or to split months into weekly
 * buckets — those two were the most fragile parts of the old cache.
 *
 * Server behaviour worth knowing (measured on lk.msal.ru):
 * - It returns ONLY days that have lessons; a missing day means "no lessons".
 * - Unpublished periods (e.g. next semester) come back as an empty array with 200.
 *   That is precisely the "future schedule disappears" symptom this cache guards,
 *   so empty responses never erase last known data.
 * - Lesson objects are ~1.1 KB each, ~65% of that unused by the UI, so lessons are
 *   trimmed before they are written to storage.
 *
 * Invariants:
 * - A non-empty cached day is NEVER erased by an empty server response.
 *   Instead the last known lessons are kept and the day is marked `suspect`, so it
 *   is retried after EMPTY_SCHEDULE_TTL instead of after the full TTL. After
 *   LAST_GOOD_MAX_AGE of repeated empty responses the emptiness is accepted.
 * - A day can only be confirmed empty when the answer for it is trustworthy:
 *   the day is in the past, or the response proved the period is published (it
 *   carried at least one lesson on or after that day). Otherwise the assumed
 *   emptiness is stored as `provisional` and retried within PROVISIONAL_SCHEDULE_TTL.
 * - Provisional days are still stored: leaving the day out entirely would keep the
 *   whole read at `null`, i.e. an endless spinner instead of "no lessons".
 * - A missing day entry means "never fetched" (returns null), an entry with an
 *   empty array means "fetched, no lessons" (possibly provisional).
 * - Consultations (bookings / retakes) are date scoped and change often, so they
 *   live in a separate per-year store with a short TTL and are merged at read time.
 */

// Future schedules: 12 hours, historical schedules: 30 days (past lessons never change)
const DEFAULT_SCHEDULE_TTL = 12 * 60 * 60 * 1000;
const PAST_SCHEDULE_TTL = 30 * 24 * 60 * 60 * 1000;
// An empty response may mean "not published yet" or a hiccup, so retry it sooner
const EMPTY_SCHEDULE_TTL = 60 * 60 * 1000;
// A day we cannot confirm yet (no published lesson anywhere near it) is retried
// aggressively, but only close to today: retrying the whole year every 20 minutes
// would hammer the server for data the university has not published yet.
const PROVISIONAL_SCHEDULE_TTL = 20 * 60 * 1000;
const PROVISIONAL_NEAR_DAYS = 14;
// How long last known lessons survive repeated empty responses
const LAST_GOOD_MAX_AGE = 24 * 60 * 60 * 1000;
// Consultations are date scoped and mutable, so they are refreshed aggressively
const CONSULTATIONS_TTL = 4 * 60 * 60 * 1000;
// Days beyond this horizon are not requested: the university publishes the schedule
// roughly a semester ahead, and asking for them returns empty arrays that must not be
// cached as "no lessons".
const FAR_FUTURE_HORIZON_DAYS = 120;

// Long ranges are requested in slices: a whole year in one request risks the 15s timeout
const CHUNK_MAX_DAYS = 31;
const CHUNK_DELAY_MS = 400;

const YEAR_CACHE_PREFIX = 'schedule_year_';
const CONSULTATIONS_CACHE_PREFIX = 'schedule_consultations_';
const LEGACY_SCHEDULE_KEY_RE = /^schedule_(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/;
const MIGRATION_FLAG = 'msal_schedule_cache_v2_migrated';

// The university publishes the session as ordinary lessons whose `type` is
// "Зачет" / "Экзамен" / "Дифференцированный зачет". Nothing else in the schedule
// carries these words, so a simple type test is enough to tell a session slot apart.
const SESSION_LESSON_TYPE_RE = /(зач[её]т|экзамен)/i;
// The recordbook needs exam dates around today; the session window is deliberately
// wider than a semester so past and upcoming retakes are found as well.
const SESSION_LOOKBACK_DAYS = 60;
const SESSION_LOOKAHEAD_DAYS = 120;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseISODate(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function toISODate(date) {
  return date instanceof Date ? formatISODate(date) : normalizeDateToISO(date);
}

function shiftISODate(iso, days) {
  const date = parseISODate(iso);
  if (!date) return null;
  date.setDate(date.getDate() + days);
  return formatISODate(date);
}

/**
 * Iterate every ISO date of [from, to] inclusive without timezone drift.
 */
function* eachDate(from, to) {
  let cursor = from;
  while (cursor && cursor <= to) {
    yield cursor;
    cursor = shiftISODate(cursor, 1);
  }
}

/**
 * Academic year bucket used by the API: 1 August YYYY — 31 July YYYY+1.
 * (August is month index 7.)
 */
function getYearStartYear(dateVal) {
  const iso = toISODate(dateVal);
  if (!iso) return new Date().getFullYear();
  const date = parseISODate(iso);
  return date.getMonth() >= 7 ? date.getFullYear() : date.getFullYear() - 1;
}

function getAcademicYearRange(dateVal = new Date()) {
  const startYear = getYearStartYear(dateVal);
  return {
    startYear,
    from: `${startYear}-08-01`,
    to: `${startYear + 1}-07-31`
  };
}

function normalizeDayTitle(day) {
  const raw = day?.title ?? day?.date;
  return normalizeDateToISO(raw);
}

/** A session (credit/exam) slot inside the regular schedule payload. */
function isSessionLesson(lesson) {
  if (!lesson || typeof lesson !== 'object') return false;
  return SESSION_LESSON_TYPE_RE.test(String(lesson.type || ''));
}

function sessionExamRecord(lesson, date) {
  return {
    date,
    type: String(lesson.type || ''),
    discipline: String(lesson.discipline || lesson.subject || lesson.name || lesson.title || '').trim(),
    start: lesson.start || '',
    end: lesson.end || '',
    auditory: lesson.auditory || lesson.audience || '',
    teacher: lesson.teacher || ''
  };
}

// Fields the UI actually renders or feeds into topic matching. Everything else the API
// returns (meta, links, ids, group lists) is dropped: it is ~65% of a lesson's weight and
// never read, and the year blob is persisted to localStorage.
const STORED_LESSON_FIELDS = [
  'id', 'day', 'start', 'end',
  'discipline', 'subject', 'theme', 'topic', 'name', 'title',
  'type', 'teacher', 'auditory', 'audience', 'corps',
  'subgroup', 'comment', 'status'
];

function trimLesson(lesson) {
  if (!lesson || typeof lesson !== 'object') return lesson;

  // Schedule items always carry these; treat anything else as already-slim
  if (lesson.isConsultation) return lesson;

  const trimmed = {};
  for (const field of STORED_LESSON_FIELDS) {
    if (lesson[field] !== undefined) trimmed[field] = lesson[field];
  }

  return trimmed;
}

function readYearStore(startYear) {
  const stored = cacheService.get(`${YEAR_CACHE_PREFIX}${startYear}`);
  if (stored && typeof stored === 'object' && stored.days && typeof stored.days === 'object') {
    return stored;
  }
  return { year: startYear, days: {} };
}

/**
 * Persist day entries grouped by academic year (a single write per year).
 * @param {Map<string, {at: number, items: Array, suspect?: boolean, suspectSince?: number}>} entriesByDate
 */
function writeYearEntries(entriesByDate) {
  if (!(entriesByDate instanceof Map) || entriesByDate.size === 0) return;

  const byYear = new Map();
  for (const [date, entry] of entriesByDate) {
    const year = getYearStartYear(date);
    if (!byYear.has(year)) byYear.set(year, {});
    byYear.get(year)[date] = entry;
  }

  for (const [year, entries] of byYear) {
    const store = readYearStore(year);
    cacheService.set(`${YEAR_CACHE_PREFIX}${year}`, {
      year,
      days: { ...store.days, ...entries }
    });
  }
}

function readConsultationStore(startYear) {
  const stored = cacheService.get(`${CONSULTATIONS_CACHE_PREFIX}${startYear}`);
  if (stored && typeof stored === 'object' && stored.days && typeof stored.days === 'object') {
    return stored;
  }
  return { year: startYear, days: {} };
}

function writeConsultationEntries(entriesByDate) {
  if (!(entriesByDate instanceof Map) || entriesByDate.size === 0) return;

  const byYear = new Map();
  for (const [date, entry] of entriesByDate) {
    const year = getYearStartYear(date);
    if (!byYear.has(year)) byYear.set(year, {});
    byYear.get(year)[date] = entry;
  }

  for (const [year, entries] of byYear) {
    const store = readConsultationStore(year);
    cacheService.set(`${CONSULTATIONS_CACHE_PREFIX}${year}`, {
      year,
      days: { ...store.days, ...entries }
    });
  }
}

function isDayFresh(entry, ttl, date) {
  if (!entry || typeof entry.at !== 'number') return false;
  let effectiveTtl = ttl;
  if (entry.provisional) {
    const near = formatISODate(new Date(Date.now() + PROVISIONAL_NEAR_DAYS * 24 * 60 * 60 * 1000));
    if (date && date <= near) effectiveTtl = Math.min(ttl, PROVISIONAL_SCHEDULE_TTL);
  } else if (entry.suspect) {
    effectiveTtl = Math.min(ttl, EMPTY_SCHEDULE_TTL);
  }
  return Date.now() - entry.at < effectiveTtl;
}

/**
 * Slice a range into chunks that never cross the 1 August year boundary: the API
 * rejects such ranges with 400, which used to break the week spanning the holiday.
 */
function splitRange(from, to, maxDays) {
  const chunks = [];
  let start = from;
  while (start <= to) {
    const yearEnd = getAcademicYearRange(start).to;
    const rangeEnd = to < yearEnd ? to : yearEnd;

    let end = start;
    let length = 1;
    while (length < maxDays) {
      const next = shiftISODate(end, 1);
      if (!next || next > rangeEnd) break;
      end = next;
      length += 1;
    }
    chunks.push({ from: start, to: end });
    start = shiftISODate(end, 1);
  }
  return chunks;
}

// Guards concurrent background prefetches
let prefetchInFlight = null;

export const scheduleService = {
  // ---------------------------------------------------------------- helpers

  /**
   * Academic year bucket (1 August — 31 July) that the given date belongs to.
   * Matches the range the university API accepts.
   */
  getAcademicYearRange(dateVal = new Date()) {
    return getAcademicYearRange(dateVal);
  },

  /**
   * Helper: check if a date string/date is strictly before the current week
   */
  isPastWeek(date) {
    const today = new Date();
    const curMonday = getMondayOfWeek(today);
    const targetDate = date instanceof Date ? date : parseISODate(toISODate(date));
    if (!targetDate || isNaN(targetDate.getTime())) return false;
    const targetMonday = getMondayOfWeek(targetDate);
    return targetMonday < curMonday;
  },

  // ------------------------------------------------------------- sync reads

  /**
   * Synchronously look up cached schedule for an arbitrary range.
   * Returns an array of day groups, or null when some days were never fetched.
   */
  getCachedSchedule(from, to) {
    const start = toISODate(from);
    const end = toISODate(to);
    if (!start || !end || end < start) return null;

    try {
      const stores = new Map();
      const days = [];

      for (const date of eachDate(start, end)) {
        const year = getYearStartYear(date);
        if (!stores.has(year)) stores.set(year, readYearStore(year));

        const entry = stores.get(year).days[date];
        if (!entry || !Array.isArray(entry.items)) return null;
        if (entry.items.length > 0) days.push({ title: date, data: entry.items });
      }

      return days;
    } catch (_) {
      return null;
    }
  },

  /**
   * Synchronously retrieve cached week schedule
   */
  getCachedWeek(monday) {
    const mondayDate = monday instanceof Date
      ? new Date(monday)
      : parseISODate(toISODate(monday));
    if (!mondayDate || isNaN(mondayDate.getTime())) return null;
    const sundayDate = new Date(mondayDate);
    sundayDate.setDate(mondayDate.getDate() + 6);
    return this.getCachedRange(formatISODate(mondayDate), formatISODate(sundayDate));
  },

  /**
   * Synchronously retrieve cached range schedule (e.g. month), consultations included
   */
  getCachedRange(from, to) {
    const schedule = this.getCachedSchedule(from, to);
    if (schedule === null) return null;
    return this.mergeScheduleWithConsultations(schedule, this.readCachedConsultations(from, to));
  },

  /**
   * Is the requested window known to be unpublished? True when every day we looked at
   * is a `provisional` guess (the server answered empty and nothing nearby was published).
   * The UI uses this to say "ещё не опубликовано" instead of the misleading "пар нет".
   */
  isUnpublishedRange(from, to) {
    const start = toISODate(from);
    const end = toISODate(to);
    if (!start || !end || end < start) return false;

    const stores = new Map();
    let sawProvisional = false;

    for (const date of eachDate(start, end)) {
      const year = getYearStartYear(date);
      if (!stores.has(year)) stores.set(year, readYearStore(year));
      const entry = stores.get(year).days[date];
      if (!entry) return false;
      if (entry.provisional) { sawProvisional = true; continue; }
      if (Array.isArray(entry.items) && entry.items.length > 0) return false;
    }

    return sawProvisional;
  },

  /**
   * Raw consultations (as returned by the API) cached for the given range
   */
  readCachedConsultations(from, to) {
    const start = toISODate(from);
    const end = toISODate(to);
    if (!start || !end) return [];

    const stores = new Map();
    const consultations = [];

    for (const date of eachDate(start, end)) {
      const year = getYearStartYear(date);
      if (!stores.has(year)) stores.set(year, readConsultationStore(year));
      const entry = stores.get(year).days[date];
      if (entry && Array.isArray(entry.items) && entry.items.length > 0) {
        consultations.push(...entry.items);
      }
    }

    return consultations;
  },

  // ------------------------------------------------------------- network I/O

  /**
   * Turn the raw API response into a Map<date, lessons>.
   * Days without lessons are not stored here: "absent" is decided by the caller.
   */
  normalizeDaysResponse(data) {
    const byDate = new Map();
    if (!Array.isArray(data)) return byDate;

    for (const day of data) {
      const date = normalizeDayTitle(day);
      const items = Array.isArray(day?.data) ? day.data.map(trimLesson) : [];
      if (!date || items.length === 0) continue;

      const existing = byDate.get(date);
      byDate.set(date, existing ? [...existing, ...items] : items);
    }

    return byDate;
  },

  /**
   * Fetch one slice of the schedule and merge it into the yearly blob.
   * Empty responses never erase already known lessons (see mergeScheduleDays).
   * @returns {Promise<{ received: number, totalItems: number, empty: boolean, settled: boolean }>}
   */
  async fetchScheduleChunk(from, to) {
    const data = await apiClient(`/schedule?from=${from}&to=${to}`);

    if (data !== null && data !== undefined && !Array.isArray(data)) {
      console.warn('[ScheduleService] Unexpected /schedule payload, keeping cached data');
    }

    const byDate = this.normalizeDaysResponse(data);
    let totalItems = 0;
    for (const date of eachDate(from, to)) {
      const items = byDate.get(date);
      if (items) totalItems += items.length;
    }

    // Everything before today is settled: a missing day there means "no lessons", never
    // "not published yet". Only today and the future are ambiguous, so only they need the
    // provisional (last-good preserving) treatment.
    const settled = to < formatISODate(new Date());

    this.mergeScheduleDays(from, to, byDate, { settled });

    return { received: byDate.size, totalItems, empty: totalItems === 0, settled };
  },

  /**
   * Merge a fetched response into the yearly blob, day by day.
   * - A non-empty day in the response replaces the cached day.
   * - A missing day can only be confirmed as "no lessons" when the day is in the
   *   past, or when the response proves the period is published (it contains at
   *   least one lesson on or after that day). Otherwise the emptiness is recorded
   *   as `provisional`, so it is retried within PROVISIONAL_SCHEDULE_TTL.
   * - A previously known future day is kept and flagged `suspect` while the answer
   *   stays empty, and is only dropped after LAST_GOOD_MAX_AGE.
   *   This is what makes the future schedule stop disappearing.
   */
  mergeScheduleDays(from, to, incomingByDate, { settled = false } = {}) {
    const now = Date.now();
    const todayISO = formatISODate(new Date(now));
    const entries = new Map();
    const stores = new Map();

    // Last day of the response that actually carries lessons: everything up to it is
    // published, so an absent day there really has no lessons.
    let publishedUntil = null;
    for (const [date, items] of incomingByDate) {
      if (Array.isArray(items) && items.length > 0 && (!publishedUntil || date > publishedUntil)) {
        publishedUntil = date;
      }
    }

    for (const date of eachDate(from, to)) {
      const year = getYearStartYear(date);
      if (!stores.has(year)) stores.set(year, readYearStore(year));
      const prev = stores.get(year).days[date];
      const items = incomingByDate.get(date) || [];

      if (items.length > 0) {
        entries.set(date, { at: now, items });
        continue;
      }

      const confirmedEmpty = settled || date < todayISO || (publishedUntil !== null && date <= publishedUntil);
      if (confirmedEmpty) {
        entries.set(date, { at: now, items: [] });
        continue;
      }

      // Not published yet (or the answer is a hiccup): keep the last known lessons
      const hasLastKnown = prev && Array.isArray(prev.items) && prev.items.length > 0;
      if (hasLastKnown) {
        const suspectSince = prev.suspectSince || now;
        if (now - suspectSince < LAST_GOOD_MAX_AGE) {
          entries.set(date, { ...prev, at: now, suspect: true, suspectSince });
        } else {
          entries.set(date, { at: now, items: [], suspect: true });
        }
        continue;
      }

      // Never fetched and unconfirmable: assume empty but retry soon. Leaving the day
      // out would keep the whole week at `null`, i.e. an endless spinner.
      entries.set(date, { at: now, items: [], provisional: true });
    }

    writeYearEntries(entries);
  },

  /**
   * Fetch consultations for a range (separate short-lived store, not part of the year blob)
   */
  async ensureConsultations(from, to, { forceRefresh = false } = {}) {
    if (isCollegeStudent(cryptoStorage.getUser())) return;
    if (!forceRefresh && this.areConsultationsFresh(from, to)) return;

    try {
      const data = await apiClient(`/consultation/student?from=${from}&to=${to}`, { timeout: 10000 });
      const list = Array.isArray(data)
        ? data
        : (data && Array.isArray(data.consultations)
          ? data.consultations
          : (data && Array.isArray(data.data) ? data.data : []));
      this.writeConsultations(from, to, list);
    } catch (err) {
      console.warn('[ScheduleService] Consultations refresh failed, keeping cache:', err.message);
    }
  },

  writeConsultations(from, to, consultations) {
    const now = Date.now();
    const grouped = new Map();

    for (const consultation of Array.isArray(consultations) ? consultations : []) {
      const date = normalizeDateToISO(consultation?.date);
      if (!date) continue;
      if (!grouped.has(date)) grouped.set(date, []);
      grouped.get(date).push(consultation);
    }

    const entries = new Map();
    for (const date of eachDate(from, to)) {
      entries.set(date, { at: now, items: grouped.get(date) || [] });
    }
    // Keep consultations that the server returned outside the requested range
    for (const [date, items] of grouped) {
      if (!entries.has(date)) entries.set(date, { at: now, items });
    }

    writeConsultationEntries(entries);
  },

  areConsultationsFresh(from, to) {
    const now = Date.now();
    const stores = new Map();

    for (const date of eachDate(from, to)) {
      const year = getYearStartYear(date);
      if (!stores.has(year)) stores.set(year, readConsultationStore(year));
      const entry = stores.get(year).days[date];
      if (!entry || typeof entry.at !== 'number' || now - entry.at >= CONSULTATIONS_TTL) {
        return false;
      }
    }

    return true;
  },

  // ------------------------------------------------------------ public reads

  /**
   * Session (credit/exam) slots cached for [from, to], sorted by date and start time.
   * The recordbook uses them to show real exam dates instead of "Дата уточняется".
   */
  getCachedExams(from, to) {
    const start = toISODate(from);
    const end = toISODate(to);
    if (!start || !end || end < start) return [];

    const stores = new Map();
    const exams = [];

    for (const date of eachDate(start, end)) {
      const year = getYearStartYear(date);
      if (!stores.has(year)) stores.set(year, readYearStore(year));
      const items = stores.get(year).days[date]?.items;
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        if (!isSessionLesson(item)) continue;
        const record = sessionExamRecord(item, date);
        if (record.discipline) exams.push(record);
      }
    }

    return exams.sort((a, b) => (
      a.date === b.date
        ? String(a.start).localeCompare(String(b.start))
        : a.date.localeCompare(b.date)
    ));
  },

  /**
   * Session slots around `baseDate` from the cache only (synchronous, for first paint).
   */
  getCachedSessionExams(baseDate = new Date()) {
    const anchor = toISODate(baseDate) || formatISODate(new Date());
    return this.getCachedExams(
      shiftISODate(anchor, -SESSION_LOOKBACK_DAYS),
      shiftISODate(anchor, SESSION_LOOKAHEAD_DAYS)
    );
  },

  /**
   * Session slots around `baseDate`, warming the cache first.
   * `loadRange` only asks the server for missing/stale days, so repeated calls are cheap.
   */
  async getSessionExams(baseDate = new Date(), options = {}) {
    const anchor = toISODate(baseDate) || formatISODate(new Date());
    const from = shiftISODate(anchor, -SESSION_LOOKBACK_DAYS);
    const to = shiftISODate(anchor, SESSION_LOOKAHEAD_DAYS);

    try {
      await this.loadRange(from, to, { skipConsultations: true, ...options });
    } catch (err) {
      console.warn('[ScheduleService] Session schedule refresh failed, using cache:', err.message);
    }

    return this.getCachedExams(from, to);
  },

  /**
   * Schedule for an arbitrary range (e.g. whole month): GET /schedule?from=YYYY-MM-DD&to=YYYY-MM-DD
   */
  async getScheduleRange(from, to, options = {}) {
    const start = toISODate(from);
    const end = toISODate(to);
    if (!start || !end) throw new Error('Invalid schedule range');
    if (end < start) return [];
    return this.loadRange(start, end, options);
  },

  /**
   * Schedule for a week given its Monday: GET /schedule?from=YYYY-MM-DD&to=YYYY-MM-DD
   */
  async getScheduleWeek(monday, options = {}) {
    const mondayDate = monday instanceof Date
      ? new Date(monday)
      : parseISODate(toISODate(monday));
    if (!mondayDate || isNaN(mondayDate.getTime())) throw new Error('Invalid week start date');
    const sundayDate = new Date(mondayDate);
    sundayDate.setDate(mondayDate.getDate() + 6);
    return this.loadRange(formatISODate(mondayDate), formatISODate(sundayDate), options);
  },

  /**
   * Alias for getScheduleWeek (backwards compatibility)
   */
  async getSchedule(monday, forceRefresh = false) {
    return this.getScheduleWeek(monday, { forceRefresh });
  },

  /**
   * Days of the range that are missing or stale, chunked to keep requests small
   */
  getStaleRanges(from, to, { forceRefresh = false, ttl = null } = {}) {
    const ranges = [];
    let cursor = null;
    const stores = new Map();

    for (const date of eachDate(from, to)) {
      const dayTtl = ttl ?? (this.isPastWeek(date) ? PAST_SCHEDULE_TTL : DEFAULT_SCHEDULE_TTL);
      const year = getYearStartYear(date);
      if (!stores.has(year)) stores.set(year, readYearStore(year));
      const entry = stores.get(year).days[date];
      const isFresh = !forceRefresh && isDayFresh(entry, dayTtl, date);

      if (isFresh) {
        if (cursor) { ranges.push(cursor); cursor = null; }
        continue;
      }

      if (cursor) cursor.to = date;
      else cursor = { from: date, to: date };
    }
    if (cursor) ranges.push(cursor);

    return ranges.flatMap((range) => splitRange(range.from, range.to, CHUNK_MAX_DAYS));
  },

  /**
   * Avoid asking the API for days that cannot be published yet.
   * Days so far ahead are deliberately NOT marked as "no lessons": they stay missing,
   * so they are fetched (and appear) as soon as the server publishes them, instead of
   * being pinned as empty for the whole TTL — that is what used to hide future weeks.
   */
  filterRequestable(ranges, { skipFarFuture = true } = {}) {
    if (!skipFarFuture) return ranges;

    const furthest = formatISODate(new Date(Date.now() + FAR_FUTURE_HORIZON_DAYS * 24 * 60 * 60 * 1000));
    return ranges
      .map((range) => ({
        from: range.from,
        to: range.to < furthest ? range.to : furthest
      }))
      .filter((range) => range.from <= range.to);
  },

  /**
   * Core loader: serves the yearly blob, fetches only missing/stale slices,
   * merges consultations on top. Never publishes an empty result over known data.
   */
  async loadRange(from, to, options = {}) {
    const forceRefresh = options.forceRefresh ?? false;
    const previous = this.getCachedSchedule(from, to);
    const staleRanges = this.filterRequestable(
      this.getStaleRanges(from, to, { forceRefresh, ttl: options.ttl ?? null }),
      // An explicit read (week / month the user navigated to) is never clamped: if the
      // university did publish that far ahead, the user must see it. The clamp is for
      // background prefetching only.
      { skipFarFuture: options.skipFarFuture ?? false }
    );

    let lastError = null;
    for (let i = 0; i < staleRanges.length; i++) {
      const chunk = staleRanges[i];
      try {
        await this.fetchScheduleChunk(chunk.from, chunk.to);
      } catch (err) {
        lastError = err;
        console.warn(`[ScheduleService] Failed to load ${chunk.from}..${chunk.to}:`, err.message);
      }
      if (i < staleRanges.length - 1) await delay(CHUNK_DELAY_MS);
    }

    if (!options.skipConsultations) {
      await this.ensureConsultations(from, to, { forceRefresh });
    }

    let days = this.getCachedSchedule(from, to);
    // Partial coverage (some chunk failed) or a network hiccup: serve the last good copy
    if (days === null) days = previous;

    if (days === null) {
      if (lastError) throw lastError;
      days = [];
    }

    return this.mergeScheduleWithConsultations(days, this.readCachedConsultations(from, to));
  },

  /**
   * Background prefetcher: warms the academic year lazily, closest slices first.
   *
   * It keeps going past `maxChunks` while the server is still returning published
   * lessons, so a single session fills the whole published semester (measured: 150
   * days are ~5 chunks on lk.msal.ru). Two consecutive empty slices mean the edge
   * of the published period has been reached: further requests would only add load
   * for data that cannot exist yet.
   */
  async prefetchUpcoming(baseDate = new Date(), options = {}) {
    return this.prefetchYear(baseDate, options);
  },

  async prefetchYear(baseDate = new Date(), { maxChunks = 4, maxChunksWhileProgressing = 12, emptyTolerance = 2 } = {}) {
    if (prefetchInFlight) return prefetchInFlight;

    prefetchInFlight = (async () => {
      try {
        const baseISO = toISODate(baseDate) || formatISODate(new Date());
        const { from, to } = getAcademicYearRange(baseISO);
        const staleRanges = this.filterRequestable(this.getStaleRanges(from, to));

        staleRanges.sort((a, b) => this.rangeDistance(a, baseISO) - this.rangeDistance(b, baseISO));

        const hardLimit = Math.max(1, maxChunksWhileProgressing);
        let budget = Math.max(1, maxChunks);
        let consecutiveEmpty = 0;

        for (let i = 0; i < staleRanges.length && i < hardLimit; i++) {
          if (i >= budget) break;
          if (consecutiveEmpty >= emptyTolerance) break;

          let progressed = false;
          try {
            const result = await this.fetchScheduleChunk(staleRanges[i].from, staleRanges[i].to);
            progressed = result.totalItems > 0;
          } catch (_) {
            // Offline or server hiccup: the next session will retry
          }

          if (progressed) {
            consecutiveEmpty = 0;
            // Real data means the semester continues: allow the queue to grow.
            budget = Math.min(hardLimit, budget + 1);
          } else {
            consecutiveEmpty += 1;
          }

          if (i < staleRanges.length - 1) await delay(CHUNK_DELAY_MS);
        }
      } finally {
        prefetchInFlight = null;
      }
    })();

    return prefetchInFlight;
  },

  /**
   * Distance in days between a range and a date (0 when the date is inside)
   */
  rangeDistance(range, dateISO) {
    if (dateISO >= range.from && dateISO <= range.to) return 0;
    const from = parseISODate(range.from);
    const to = parseISODate(range.to);
    const date = parseISODate(dateISO);
    if (!from || !to || !date) return Number.MAX_SAFE_INTEGER;
    const dayMs = 24 * 60 * 60 * 1000;
    if (date < from) return Math.round((from - date) / dayMs);
    return Math.round((date - to) / dayMs);
  },

  // ---------------------------------------------------------------- merging

  /**
   * Merges consultations with normal schedule items and sorts by time
   */
  mergeScheduleWithConsultations(scheduleList, consultations) {
    if (!Array.isArray(scheduleList)) return [];
    if (!Array.isArray(consultations) || consultations.length === 0) return scheduleList;

    const result = scheduleList.map(day => ({
      ...day,
      data: Array.isArray(day.data) ? [...day.data] : []
    }));

    consultations.forEach(c => {
      const consultDateStr = c.date ? c.date.split('T')[0] : null;
      if (!consultDateStr) return;

      const consultItem = {
        title: c.discipline || 'Консультация (отработка)',
        type: 'Консультация',
        isConsultation: true,
        start: c.start || c.timeStart || '18:00',
        end: c.end || c.timeEnd || '19:30',
        teacher: c.teacher || '',
        classroom: c.auditory || c.room || 'Кафедра',
        subgroup: c.subgroup || 0,
        comment: c.theme || c.comment || '',
        status: c.status || 'Записан',
        id: c.id
      };

      const existingDay = result.find(d => d.title === consultDateStr);
      if (existingDay) {
        existingDay.data.push(consultItem);
        existingDay.data.sort((a, b) => (a.start || '').localeCompare(b.start || ''));
      } else {
        result.push({
          title: consultDateStr,
          data: [consultItem]
        });
      }
    });

    result.sort((a, b) => a.title.localeCompare(b.title));
    return result;
  },

  /**
   * Extract today's lessons from a week schedule array
   */
  extractTodayLessons(weekData, todayISO) {
    if (!Array.isArray(weekData)) return null;
    const todayGroup = weekData.find(d => d.title === todayISO);
    return Array.isArray(todayGroup?.data) ? todayGroup.data : [];
  }
};

/**
 * One-time migration from the legacy per-week / per-month keys
 * (`schedule_<from>_<to>`) into the yearly blob.
 * Only non-empty days are carried over: empty legacy arrays were produced by the
 * very bug this change fixes, so they must not be preserved. Lessons are trimmed
 * on the way in, exactly like fresh responses.
 */
function migrateLegacyScheduleCache() {
  if (typeof localStorage === 'undefined') return;

  try {
    if (localStorage.getItem(MIGRATION_FLAG)) return;
  } catch (_) {
    return;
  }

  try {
    const legacyKeys = [];
    for (const key of cacheService.keys()) {
      const match = LEGACY_SCHEDULE_KEY_RE.exec(key);
      if (match) legacyKeys.push({ key, from: match[1], to: match[2] });
    }

    for (const { key, from, to } of legacyKeys) {
      const data = cacheService.get(key);
      const info = cacheService.getInfo(key);
      const at = info?.timestamp || Date.now();

      if (Array.isArray(data)) {
        const incoming = new Map();
        for (const day of data) {
          const date = normalizeDayTitle(day);
          const items = Array.isArray(day?.data) ? day.data : [];
          if (!date || items.length === 0) continue;
          if (date < from || date > to) continue;
          if (!incoming.has(date)) incoming.set(date, []);
          incoming.get(date).push(...items);
        }

        if (incoming.size > 0) {
          const entries = new Map();
          for (const date of eachDate(from, to)) {
            const items = (incoming.get(date) || []).map(trimLesson);
            entries.set(date, items.length > 0 ? { at, items } : { at, items: [] });
          }
          writeYearEntries(entries);
        }
      }

      cacheService.remove(key);
    }

    // Drop year blobs older than the previous academic year
    const currentStart = getYearStartYear(new Date());
    for (const key of cacheService.keys()) {
      if (!key.startsWith(YEAR_CACHE_PREFIX) && !key.startsWith(CONSULTATIONS_CACHE_PREFIX)) continue;
      const year = Number(key.slice(key.lastIndexOf('_') + 1));
      if (Number.isFinite(year) && year < currentStart - 1) cacheService.remove(key);
    }

    localStorage.setItem(MIGRATION_FLAG, '1');
  } catch (err) {
    console.warn('[ScheduleService] Legacy schedule cache migration failed:', err.message);
  }
}

migrateLegacyScheduleCache();
