/**
 * Module Admission Rules (University / MSAL Bachelor & Specialist)
 *
 * The official LK (`/progress/details`) does not expose a per-module admission
 * field on the module object itself (`module`, `debtBall`, `mediumScore`,
 * `themes` only). Instead it puts the verdict on every theme as
 * `themes[].access`, and in practice that value is constant inside a module:
 * all themes 1 = module admitted, all themes 0 = not admitted. `readApiModuleAccess`
 * reads that verdict, so an explicit LK answer always wins and the computed rule
 * below is only a fallback (and an explanation for the user).
 *
 * The discipline-level `accessTotal` is an aggregate ("есть незакрытые модули
 * текущего семестра"), so it cannot answer which module is closed and which is not.
 *
 * Fallback rule (used when the LK says nothing, e.g. mixed theme values):
 *
 *   занятий  ->  положительных оценок
 *      1     ->  1
 *      2..4  ->  2
 *      5..8  ->  3
 *      9+    ->  4
 *
 *   посещаемость: строго больше половины занятий (50% + 1 посещение)
 *
 * Pure functions only — no React, no network, no caching.
 */

/** Lessons -> required positive grades. Order matters: first matching max wins. */
export const GRADE_RULES = [
  { maxLessons: 1, required: 1 },
  { maxLessons: 4, required: 2 },
  { maxLessons: 8, required: 3 },
  { maxLessons: Infinity, required: 4 }
];

/** Attendance must be strictly above half, i.e. `attended * 2 > total`. */
export const MIN_ATTENDANCE_RATIO = 0.5;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Start of the local day for a date-ish value, or null if unparseable. */
export function startOfDay(value) {
  const d = toDate(value);
  if (!d) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  const s = String(value).trim();
  if (!s) return null;

  const ruFull = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})/);
  if (ruFull) {
    return new Date(parseInt(ruFull[3], 10), parseInt(ruFull[2], 10) - 1, parseInt(ruFull[1], 10));
  }
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return new Date(parseInt(iso[1], 10), parseInt(iso[2], 10) - 1, parseInt(iso[3], 10));
  }
  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/** Required number of positive grades for a conducted-lesson count. */
export function requiredPositiveGrades(lessonCount) {
  const n = Number(lessonCount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const rule = GRADE_RULES.find((r) => n <= r.maxLessons);
  return rule ? rule.required : 4;
}

/** Minimal attendance for a total lesson count: 50% + 1 (strictly above half). */
export function requiredAttendance(totalLessons) {
  const n = Number(totalLessons);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n / 2) + 1;
}

/** Numeric grade 2..5 from a value, else 0. */
function toGrade(value) {
  if (value === null || value === undefined || value === '') return 0;
  const num = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(num)) return 0;
  return num >= 2 && num <= 5 ? num : 0;
}

function firstPositiveFrom(list) {
  if (!list) return 0;
  const arr = Array.isArray(list) ? list : [list];
  for (const raw of arr) {
    const g = toGrade(raw);
    if (g > 0) return g;
  }
  return 0;
}

/** Flatten `themes[].items[]` into plain lesson records with parsed dates. */
export function collectModuleLessons(module) {
  const themes = Array.isArray(module?.themes) ? module.themes : [];
  const lessons = [];
  themes.forEach((theme) => {
    const items = Array.isArray(theme?.items) ? theme.items : [];
    items.forEach((item) => {
      lessons.push({
        item,
        date: startOfDay(item?.date ?? theme?.date)
      });
    });
  });
  return lessons;
}

/** Raw mark of a single lesson: `ball` first, then `ratings`, then `grades`. */
function lessonMark(item) {
  if (!item || typeof item !== 'object') return 0;
  const ball = typeof item.ball === 'number' ? item.ball : parseFloat(String(item.ball));
  if (Number.isFinite(ball)) return ball;
  const fromRatings = firstPositiveFrom(item.ratings);
  if (fromRatings > 0) return fromRatings;
  return firstPositiveFrom(item.grades);
}

function isLessonMissed(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.missed === 1 || item.missed === '1' || item.missed === true) return true;
  if (typeof item.missedBall === 'number' && item.missedBall > 0) return true;
  if (item.turnout === false || item.turnout === 'false') return true;
  return false;
}

function isTruthyFlag(value) {
  if (value === undefined || value === null) return null;
  if (value === true || value === 1) return true;
  const s = String(value).trim().toLowerCase();
  if (s === 'true' || s === 'да' || s === '1') return true;
  if (s === 'false' || s === 'нет' || s === '0') return false;
  return null;
}

/**
 * The official LK puts the module verdict on every theme (`themes[].access`).
 * In practice it is constant inside a module: all themes 1 = admitted, all 0 =
 * not admitted. If the values ever mix, we don't trust it and return null so the
 * computed rule takes over.
 */
function readThemeVerdict(module) {
  const themes = Array.isArray(module?.themes) ? module.themes : [];
  let verdict = null;
  let seen = 0;

  for (const theme of themes) {
    const flag = isTruthyFlag(theme?.access);
    if (flag === null) continue;
    if (verdict === null) verdict = flag;
    else if (verdict !== flag) return null; // mixed -> no module-level verdict
    seen += 1;
  }

  return seen > 0 ? verdict : null;
}

/**
 * Explicit per-module verdict from the API, if it exists.
 * Returns true/false, or null when the API says nothing.
 */
export function readApiModuleAccess(module, moduleScore = null) {
  if (!module || typeof module !== 'object') return null;

  for (const key of ['access', 'accessModule', 'isAdmitted', 'dopusk']) {
    const flag = isTruthyFlag(module[key]);
    if (flag !== null) return flag;
  }
  for (const key of ['debt', 'isDebt', 'hasDebt']) {
    const debt = isTruthyFlag(module[key]);
    if (debt !== null) return !debt;
  }

  const status = module.status ?? module.statusText;
  if (status !== undefined && status !== null) {
    const s = String(status).trim().toLowerCase();
    if (s.includes('недопущ') || s.includes('не допущ') || s.includes('долг') || s.includes('задолж')) return false;
    if (s.includes('допущ') || s.includes('сдан') || s.includes('зачт')) return true;
  }

  const minScore = module.minScore ?? module.minBall;
  if (minScore !== undefined && minScore !== null && Number.isFinite(Number(minScore)) && moduleScore !== null) {
    if (Number(moduleScore) > 0) return Number(moduleScore) >= Number(minScore);
  }

  return readThemeVerdict(module);
}

/**
 * Evaluate one module against the university admission rule.
 *
 * @param {object} module Raw (unmutated) module from `/progress/details`.
 * @param {object} [options]
 * @param {Date|string} [options.today] Reference "now" (defaults to current date).
 * @param {boolean|null} [options.apiAccess] Explicit API verdict, if already known.
 * @returns {object} Admission result.
 */
export function evaluateModuleAdmission(module, options = {}) {
  const today = startOfDay(options.today || new Date()) || startOfDay(new Date());
  const lessons = collectModuleLessons(module);

  // Grade scale detection: a 5-point journal never exceeds 5. Anything higher
  // means BARS-style points, where any recorded mark counts as positive.
  let maxMark = 0;
  for (const entry of lessons) {
    const mark = lessonMark(entry.item);
    if (Number.isFinite(mark) && mark > maxMark) maxMark = mark;
  }
  const pointsScale = maxMark > 5;

  let total = 0;
  let attended = 0;
  let positiveGrades = 0;

  for (const entry of lessons) {
    // Undated lessons are treated as conducted; dated ones only once they're due.
    if (entry.date && entry.date > today) continue;
    total += 1;
    if (!isLessonMissed(entry.item)) attended += 1;
    const mark = lessonMark(entry.item);
    if (pointsScale ? mark > 0 : mark >= 3) positiveGrades += 1;
  }

  const remaining = lessons.length - total;
  const requiredGrades = requiredPositiveGrades(total);
  const requiredAttendanceCount = requiredAttendance(total);

  const gradesOk = positiveGrades >= requiredGrades;
  const attendanceOk = attended >= requiredAttendanceCount;

  // Best case if every remaining lesson is attended and graded.
  const futureTotal = total + remaining;
  const futureGrades = positiveGrades + remaining;
  const futureAttended = attended + remaining;
  const stillPossible = remaining > 0
    ? futureGrades >= requiredPositiveGrades(futureTotal) &&
      futureAttended >= requiredAttendance(futureTotal)
    : false;

  const apiAccess = options.apiAccess !== undefined
    ? options.apiAccess
    : readApiModuleAccess(module, module?.mediumScore ?? module?.score ?? null);

  const reasons = [];
  const pushRuleReasons = () => {
    if (!attendanceOk) {
      reasons.push(`Посещено ${attended} из ${total} занятий (нужно не меньше ${requiredAttendanceCount})`);
    }
    if (!gradesOk) {
      reasons.push(`Положительных оценок ${positiveGrades} из ${requiredGrades} необходимых`);
    }
  };
  let status;
  let admitted;
  let needsRetake = false;

  if (apiAccess === true) {
    status = 'admitted';
    admitted = true;
  } else if (total === 0) {
    // No lessons conducted yet: a negative verdict only means "semester still in
    // progress", never a retake. Future modules must stay out of the retake pool.
    status = 'pending';
    admitted = null;
  } else if (apiAccess === false) {
    // Official verdict is "no admission". If the module is still running and can
    // still be saved, this is just "not yet" — the verdict may flip once the
    // remaining lessons are graded. Only a closed (or unsalvageable) module is a
    // real failure that belongs in the retake pool.
    if (remaining === 0) {
      status = 'failed';
      admitted = false;
      needsRetake = true;
      reasons.push('Официальный ЛК не подтверждает допуск к модулю');
      pushRuleReasons();
    } else if (!stillPossible) {
      status = 'impossible';
      admitted = false;
      needsRetake = true;
      reasons.push('Официальный ЛК не подтверждает допуск к модулю');
      reasons.push(`Оставшихся занятий (${remaining}) недостаточно, чтобы закрыть модуль`);
    } else {
      status = 'pending';
      admitted = null;
      reasons.push('Официальный ЛК пока не подтверждает допуск (модуль ещё идёт)');
      pushRuleReasons();
    }
  } else if (gradesOk && attendanceOk) {
    status = 'admitted';
    admitted = true;
  } else {
    pushRuleReasons();
    if (remaining === 0) {
      status = 'failed';
      admitted = false;
      needsRetake = true;
      reasons.push('Занятия модуля завершены, требования допуска не выполнены');
    } else if (!stillPossible) {
      status = 'impossible';
      admitted = false;
      needsRetake = true;
      reasons.push(`Оставшихся занятий (${remaining}) недостаточно, чтобы закрыть модуль`);
    } else {
      status = 'pending';
      admitted = null;
    }
  }

  return {
    moduleName: String(module?.module || module?.name || '').trim(),
    total,
    attended,
    missed: total - attended,
    positiveGrades,
    remaining,
    requiredGrades,
    requiredAttendance: requiredAttendanceCount,
    attendanceOk,
    gradesOk,
    admitted,
    status,
    needsRetake,
    overdue: status === 'failed',
    // Module still has scheduled lessons: the verdict holds for lessons conducted
    // so far, but requirements may grow as the module continues.
    inProgress: admitted === true && remaining > 0,
    accessSource: apiAccess !== null ? 'api' : 'computed',
    pointsScale,
    reasons
  };
}

/**
 * Evaluate a whole discipline: its modules plus the aggregate verdict.
 * Accepts raw discipline objects (as returned by the parser) — safe to call on
 * cached data that predates this feature.
 */
export function evaluateDisciplineAdmission(discipline, options = {}) {
  const modules = Array.isArray(discipline?.modules)
    ? discipline.modules.filter((m) => m && typeof m === 'object')
    : [];

  const results = Array.isArray(options.moduleResults)
    ? options.moduleResults
    : modules.map((module, index) => {
        const result = evaluateModuleAdmission(module, options);
        if (!result.moduleName) result.moduleName = `БМ${index + 1}`;
        return result;
      });

  const failed = results.filter((r) => r.needsRetake);

  // Discipline-level verdict: the official LK wins when it states one.
  const apiAccess = options.disciplineAccess !== undefined
    ? options.disciplineAccess
    : readApiModuleAccess(discipline, null);

  const reasons = [];
  failed.forEach((r) => {
    r.reasons.forEach((reason) => reasons.push(`${r.moduleName}: ${reason}`));
  });

  let admitted;
  if (apiAccess !== null) {
    admitted = apiAccess;
  } else if (failed.length > 0) {
    admitted = false;
  } else if (results.length > 0 && results.every((r) => r.admitted === true)) {
    admitted = true;
  } else {
    admitted = null;
  }

  return {
    hasModules: results.length > 0,
    modules: results,
    failedModules: failed,
    needsRetake: failed.length > 0,
    allAdmitted: admitted === true,
    admitted,
    reasons,
    accessSource: apiAccess !== null ? 'api' : 'computed'
  };
}

/**
 * Build the "needs retake" pool from a parsed progress object.
 * Returns disciplines that either have a module which is closed without admission,
 * or a module that is still running but already fails the admission rule in the
 * journal (the LK has not closed it yet, so nothing is marked "failed").
 *
 * Disciplines with no conducted lessons at all are never included — future
 * modules must not pollute the retake list.
 */
export function collectRetakeDisciplines(progress, options = {}) {
  const disciplines = Array.isArray(progress?.disciplines) ? progress.disciplines : [];
  const pool = [];

  for (const disc of disciplines) {
    const name = String(disc?.name || disc?.discipline || '').trim();
    // A nameless discipline cannot be booked in the consultations UI, so it never
    // belongs in the retake pool.
    if (!name) continue;

    const admission = disc?.admission && Array.isArray(disc.admission.modules)
      ? disc.admission
      : evaluateDisciplineAdmission(disc, options);

    // Confirmed failures first: a module that is closed (or can no longer be
    // closed) without admission.
    let relevant = Array.isArray(admission.failedModules) ? admission.failedModules : [];

    if (relevant.length === 0) {
      // Mid-semester every module is still "pending", so `failedModules` is empty
      // even though the journal already shows a deficiency. Offer the discipline
      // anyway once a conducted module visibly misses the rule — the retake is worth
      // booking in advance.
      relevant = (Array.isArray(admission.modules) ? admission.modules : []).filter((m) => {
        if (!m || !(m.total > 0) || m.admitted === true) return false;
        // Journal already shows a deficiency…
        if (!m.gradesOk || !m.attendanceOk) return true;
        // …or the official LK explicitly refuses admission to a running module.
        return m.accessSource === 'api';
      });
    }

    if (relevant.length === 0) continue;

    pool.push({
      name,
      id: disc.id ?? null,
      modules: relevant.map((m) => ({
        name: m.moduleName,
        status: m.status,
        total: m.total,
        positiveGrades: m.positiveGrades,
        requiredGrades: m.requiredGrades,
        attended: m.attended,
        requiredAttendance: m.requiredAttendance,
        reasons: m.reasons
      })),
      reasons: admission.reasons || []
    });
  }

  return pool;
}

/** Days between two dates (b - a), rounded down. */
export function daysBetween(a, b) {
  const da = startOfDay(a);
  const db = startOfDay(b);
  if (!da || !db) return 0;
  return Math.floor((db.getTime() - da.getTime()) / MS_PER_DAY);
}
