/**
 * MSAL LK Utility Functions
 * Pure helper functions decoupled from service implementations to prevent circular dependencies.
 */

/**
 * Format Date to YYYY-MM-DD
 */
export function formatISODate(date) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Format ISO Date string to Russian display date (e.g. 15 сентября)
 */
export function formatDisplayDate(dateStr) {
  if (!dateStr || dateStr.startsWith('0001-01-01')) return '';
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(dateStr)) {
    const [dd, mm, yyyy] = dateStr.split('.');
    const d = new Date(`${yyyy}-${mm}-${dd}`);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
    }
  }
  const d = new Date(dateStr);
  if (isNaN(d.getTime()) || d.getFullYear() <= 1970) return '';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Parse lesson date string (DD.MM.YYYY or ISO) into Date object
 */
export function parseLessonDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).trim().split('.');
  if (parts.length === 3) {
    const d = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const y = parseInt(parts[2], 10);
    if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
      return new Date(y, m, d);
    }
  }
  const iso = new Date(dateStr);
  if (!isNaN(iso.getTime())) return iso;
  return null;
}

/**
 * Check if a date is strictly before today (00:00)
 */
export function isPastDate(d) {
  if (!d) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d < todayStart) return true;
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return now.getHours() >= 16;
  }
  return false;
}

/**
 * Official MSAL (МГЮА) Bell Schedule
 */
export const MSAL_BELL_SCHEDULE = {
  1: { start: "09:00", end: "10:30" },
  2: { start: "10:40", end: "12:10" },
  3: { start: "12:40", end: "14:10" },
  4: { start: "14:20", end: "15:50" },
  5: { start: "16:20", end: "17:50" },
  6: { start: "18:00", end: "19:30" },
  7: { start: "19:40", end: "21:10" },
  8: { start: "21:20", end: "22:50" }
};

function extractTimeStr(val) {
  if (val === null || val === undefined) return "";
  if (typeof val !== "string") val = String(val);
  val = val.trim();
  if (!val) return "";
  if (val.includes("T")) {
    const timePart = val.split("T")[1];
    if (timePart) return timePart.slice(0, 5);
  }
  const match = val.match(/(\d{1,2}:\d{2})/);
  if (match) {
    return match[1].padStart(5, "0");
  }
  return val.slice(0, 5);
}

/**
 * Robust format lesson time range (e.g. 09:00 — 10:30).
 */
export function formatLessonTime(arg1, arg2) {
  if (arg1 === null || arg1 === undefined) {
    if (arg2) return extractTimeStr(arg2);
    return "";
  }

  if (arg2 !== undefined) {
    const s = extractTimeStr(arg1);
    const e = extractTimeStr(arg2);
    if (s && e) return `${s} — ${e}`;
    if (s) return s;
    if (e) return e;
    return "";
  }

  if (typeof arg1 === "number") {
    if (MSAL_BELL_SCHEDULE[arg1]) {
      return `${MSAL_BELL_SCHEDULE[arg1].start} — ${MSAL_BELL_SCHEDULE[arg1].end}`;
    }
    return `${arg1} пара`;
  }

  if (typeof arg1 === "string") {
    if (arg1.includes("-") || arg1.includes("—")) {
      const parts = arg1.split(/[-—]/).map(p => extractTimeStr(p)).filter(Boolean);
      if (parts.length >= 2) return `${parts[0]} — ${parts[1]}`;
      if (parts.length === 1) return parts[0];
    }
    return extractTimeStr(arg1);
  }

  if (typeof arg1 === "object") {
    const lesson = arg1;
    const rawStart = lesson.start || lesson.timeStart || lesson.lesson_start || lesson.start_time || lesson.begin || lesson.time_begin || lesson.from;
    const rawEnd = lesson.end || lesson.timeEnd || lesson.lesson_end || lesson.end_time || lesson.finish || lesson.time_end || lesson.to;

    const start = extractTimeStr(rawStart);
    const end = extractTimeStr(rawEnd);

    if (start && end) {
      return `${start} — ${end}`;
    }
    if (start) {
      return start;
    }

    const timeRange = lesson.time || lesson.interval || lesson.lessonTime;
    if (timeRange && typeof timeRange === "string") {
      return formatLessonTime(timeRange);
    }

    const pairNum = lesson.pair || lesson.num || lesson.number || lesson.lessonNumber || lesson.order;
    if (pairNum && MSAL_BELL_SCHEDULE[pairNum]) {
      return `${MSAL_BELL_SCHEDULE[pairNum].start} — ${MSAL_BELL_SCHEDULE[pairNum].end}`;
    }
    if (pairNum) {
      return `${pairNum} пара`;
    }
  }

  return "";
}

/**
 * Calculate the Monday of the given date's week
 */
export function getMondayOfWeek(date) {
  const d = new Date(date);
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  d.setDate(diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * Safely parse JWT payload (middle segment) without external dependencies.
 */
export function parseJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch (_) {
    try {
      return JSON.parse(atob(parts[1]));
    } catch (_) {
      return null;
    }
  }
}

/**
 * Detect whether the user object belongs to a College student.
 * Inspects user profile fields and extracts subrole from JWT token.
 */
export function isCollegeStudent(user) {
  if (user) {
    const subrole = String(user.subrole || '').toLowerCase();
    const dept = String(user.department || '').toLowerCase();
    const fac = String(user.faculty || '').toLowerCase();
    const group = String(user.group || '').toLowerCase();
    const spec = String(user.speciality || '').toLowerCase();

    if (
      subrole.includes('college') ||
      dept.includes('колледж') ||
      fac.includes('колледж') ||
      group.startsWith('кп') ||
      spec.includes('колледж')
    ) {
      return true;
    }

    if (user.token || user.access_token) {
      const payload = parseJwtPayload(user.token || user.access_token);
      if (payload?.subrole && String(payload.subrole).toUpperCase().includes('COLLEGE')) {
        return true;
      }
    }
  }

  // Fallback: check stored access_token from localStorage
  try {
    if (typeof localStorage !== 'undefined') {
      const storedToken = localStorage.getItem('access_token') || localStorage.getItem('token');
      if (storedToken) {
        const payload = parseJwtPayload(storedToken);
        if (payload?.subrole && String(payload.subrole).toUpperCase().includes('COLLEGE')) {
          return true;
        }
      }
    }
  } catch (_) {}

  return false;
}

/**
 * Accurately detects active semester for current calendar period.
 * Academic year in Russia:
 * - Autumn semester (Sept 1 to Jan 31): Course C -> Semester (C * 2 - 1)
 * - Spring semester (Feb 1 to Aug 31): Course C -> Semester (C * 2)
 */
export function detectActiveSemester(progressData = [], user = null, studentInfo = null) {
  const now = new Date();
  const month = now.getMonth(); // 0 = Jan, 8 = Sep
  const isAutumn = month >= 8 || month === 0;

  // 1. Determine active course
  let detectedCourse = Number(user?.course || user?.curse || studentInfo?.course || studentInfo?.curse || 0);

  // If user group has college course clue (e.g. "КП-31" or "КП-3...")
  if (!detectedCourse && user?.group) {
    const groupMatch = String(user.group).match(/кп-?(\d)/i);
    if (groupMatch && groupMatch[1]) {
      detectedCourse = Number(groupMatch[1]);
    }
  }

  if (!detectedCourse && Array.isArray(progressData) && progressData.length > 0) {
    for (const item of progressData) {
      const c = Number(item.course || item.coures || 0);
      if (c > detectedCourse) detectedCourse = c;
    }
    if (!detectedCourse) {
      for (const item of progressData) {
        const s = Number(item.semester || item.semestr || 0);
        if (s > 0) {
          const c = Math.ceil(s / 2);
          if (c > detectedCourse) detectedCourse = c;
        }
      }
    }
  }

  detectedCourse = Math.max(1, detectedCourse || 1);
  const expectedSem = isAutumn ? (detectedCourse * 2 - 1) : (detectedCourse * 2);
  const clampToSeason = (sem, course) => {
    const n = Number(sem) || 0;
    const courseMax = Math.max(1, Number(course) || detectedCourse) * 2;
    // A semester is never before the course started nor after its last one.
    return Math.min(courseMax, Math.max(Math.max(1, courseMax - 1), n));
  };

  // 2. If progressData has item.semesters structure (Bachelor / MSAL 1C standard)
  if (Array.isArray(progressData) && progressData.length > 0) {
    for (const item of progressData) {
      if (Array.isArray(item.semesters) && item.semesters.length > 0) {
        const itemCourse = Number(item.course || item.coures || detectedCourse);

        // Exact match for expected semester based on course and autumn/spring
        const exactMatch = item.semesters.find(s => {
          const sNum = Number(s.semester || s.num || s.semestr || 0);
          return sNum === expectedSem;
        });
        if (exactMatch) {
          return {
            course: itemCourse,
            semester: Number(exactMatch.semester || exactMatch.num || exactMatch.semestr),
            isAutumn
          };
        }

        // Season parity match (odd for autumn, even for spring). Seasons are ordered,
        // so the last one is the furthest ahead: clamp it to the current course so
        // that leftover years in the payload cannot select a semester we never reached.
        const seasonal = item.semesters.filter(s => {
          const sNum = Number(s.semester || s.num || s.semestr || 0);
          return sNum > 0 && (isAutumn ? (sNum % 2 !== 0) : (sNum % 2 === 0));
        });
        if (seasonal.length > 0) {
          const matched = seasonal[seasonal.length - 1];
          return {
            course: itemCourse,
            semester: clampToSeason(matched.semester || matched.num || matched.semestr, itemCourse),
            isAutumn
          };
        }

        // Fallback: first semester of the course in autumn, last in spring
        const chosen = isAutumn ? item.semesters[0] : item.semesters[item.semesters.length - 1];
        return {
          course: itemCourse,
          semester: clampToSeason(chosen?.semester || chosen?.num || chosen?.semestr || expectedSem, itemCourse),
          isAutumn
        };
      }
    }

    // Flat list where each item has .semester
    const hasSemesterField = progressData.some(d => d.semester !== undefined || d.semestr !== undefined);
    if (hasSemesterField) {
      const match = progressData.find(s => {
        const sNum = Number(s.semester || s.semestr || 0);
        return sNum === expectedSem;
      });
      if (match) {
        return {
          course: Number(match.coures || match.course || detectedCourse),
          semester: expectedSem,
          isAutumn
        };
      }

      // Prefer the seasonal entry of the detected course that is closest to today
      // (the list may contain other courses, so "find" order is not a priority).
      const candidates = progressData.filter(s => {
        const sNum = Number(s.semester || s.semestr || 0);
        const cNum = Number(s.course || s.coures || Math.ceil(sNum / 2));
        return sNum > 0 && cNum === detectedCourse && (isAutumn ? (sNum % 2 !== 0) : (sNum % 2 === 0));
      });
      if (candidates.length > 0) {
        const closest = candidates.reduce((best, s) => (
          Math.abs(Number(s.semester || s.semestr) - expectedSem) <
          Math.abs(Number(best.semester || best.semestr) - expectedSem) ? s : best
        ));
        return {
          course: detectedCourse,
          semester: clampToSeason(closest.semester || closest.semestr, detectedCourse),
          isAutumn
        };
      }
    }
  }

  // 3. The calendar wins over the profile: 1C reports the last semester of the
  // academic year (e.g. 6 during the autumn term), so `user.semester` is only a
  // hint that must be normalised to the current course/season.
  const userSem = Number(user?.semester || studentInfo?.semester || 0);
  if (userSem > 0) {
    let normalised = userSem;
    if (isAutumn && normalised % 2 === 0) {
      normalised -= 1;
    } else if (!isAutumn && normalised % 2 !== 0) {
      normalised += 1;
    }
    return {
      course: detectedCourse,
      semester: clampToSeason(normalised, detectedCourse),
      isAutumn
    };
  }

  return {
    course: detectedCourse,
    semester: expectedSem,
    isAutumn
  };
}

/**
 * Filter raw /progress array to find the chosen semester's disciplines.
 */
export function filterSemesterProgress(data, targetCourse, targetSemester) {
  if (!Array.isArray(data)) return [];
  const cNum = Number(targetCourse);
  const sNum = Number(targetSemester);

  const matched = data.find(item => {
    const itemCourse = Number(item.coures || item.course || 0);
    const itemSemester = Number(item.semester || 0);
    return itemSemester === sNum && (!itemCourse || itemCourse === cNum);
  });

  if (matched && Array.isArray(matched.disciplines)) {
    return matched.disciplines;
  }

  if (data.length > 0 && (data[0].discipline || data[0].name) && !data[0].disciplines) {
    const hasSem = data.some(d => d.semester !== undefined);
    if (hasSem) {
      return data.filter(d => {
        const itemCourse = Number(d.course || 0);
        const itemSemester = Number(d.semester || 0);
        return (!itemCourse || itemCourse === cNum) && (!itemSemester || itemSemester === sNum);
      });
    }
    return data;
  }

  return [];
}

/**
 * Normalize discipline name for comparison
 */
/**
 * Clean and normalize discipline name for robust comparison
 */
export function cleanDisciplineName(name) {
  if (!name || typeof name !== 'string') return '';
  let s = name.trim();
  // Strip curricular code at start: e.g. "Б1.О.14.01 ", "Б1.О.14 ", "Б1.В.02 ", "1. ", "ФТД.1 "
  s = s.replace(/^([А-ЯA-Z0-9_.-]*[0-9.][А-ЯA-Z0-9_.-]*\s*)+/i, '');
  // Strip parenthetical text: "(семинары)", "(лек.)", "(ДОТ)", etc.
  s = s.replace(/\([^)]*\)/g, ' ');
  // Replace punctuation with spaces
  s = s.replace(/[^a-zа-я0-9]/gi, ' ');
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function normalizeDisciplineName(name) {
  return cleanDisciplineName(name).replace(/\s+/g, '');
}

/**
 * Robust date matching supporting ISO (YYYY-MM-DD), RU (DD.MM.YYYY, DD.MM.YY, DD.MM without year)
 */
export function datesMatch(dateVal, targetDateVal) {
  if (!dateVal || !targetDateVal) return false;

  const extractYMD = (val) => {
    if (!val) return null;
    if (val instanceof Date && !isNaN(val.getTime())) {
      return { y: val.getFullYear(), m: val.getMonth() + 1, d: val.getDate() };
    }
    if (typeof val === 'number') {
      const d = new Date(val);
      if (!isNaN(d.getTime())) return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
    }
    const s = String(val).trim();
    if (!s) return null;

    // ISO: YYYY-MM-DD
    const iso = s.match(/^(\d{4})[./\-](\d{1,2})[./\-](\d{1,2})/);
    if (iso) return { y: parseInt(iso[1], 10), m: parseInt(iso[2], 10), d: parseInt(iso[3], 10) };

    // RU 4-digit year: DD.MM.YYYY
    const ru4 = s.match(/^(\d{1,2})[./\-](\d{1,2})[./\-](\d{4})/);
    if (ru4) return { y: parseInt(ru4[3], 10), m: parseInt(ru4[2], 10), d: parseInt(ru4[1], 10) };

    // RU 2-digit year: DD.MM.YY
    const ru2 = s.match(/^(\d{1,2})[./\-](\d{1,2})[./\-](\d{2})(?!\d)/);
    if (ru2) {
      let y = parseInt(ru2[3], 10);
      y = y < 50 ? 2000 + y : 1900 + y;
      return { y, m: parseInt(ru2[2], 10), d: parseInt(ru2[1], 10) };
    }

    // RU No-year: DD.MM (e.g. 08.10 or 08.10.)
    const ruNoYear = s.match(/^(\d{1,2})[./\-](\d{1,2})/);
    if (ruNoYear) {
      return { y: null, m: parseInt(ruNoYear[2], 10), d: parseInt(ruNoYear[1], 10) };
    }

    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) {
      return { y: parsed.getFullYear(), m: parsed.getMonth() + 1, d: parsed.getDate() };
    }
    return null;
  };

  const t = extractYMD(targetDateVal);
  if (!t) return false;

  const d = extractYMD(dateVal);
  if (!d) return false;

  // If either has no year specified, match month and day
  if (t.y === null || d.y === null) {
    return t.m === d.m && t.d === d.d;
  }

  return t.y === d.y && t.m === d.m && t.d === d.d;
}

/**
 * Fuzzy matches two discipline names considering noise, prefixes, and word tokens
 */
export function matchDiscipline(discName1, discName2) {
  if (!discName1 || !discName2) return false;
  const c1 = cleanDisciplineName(discName1);
  const c2 = cleanDisciplineName(discName2);
  if (!c1 || !c2) return false;
  if (c1 === c2) return true;

  const n1 = c1.replace(/\s+/g, '');
  const n2 = c2.replace(/\s+/g, '');
  if (n1 === n2) return true;
  if (n1.length >= 6 && n2.length >= 6 && (n1.startsWith(n2) || n2.startsWith(n1))) return true;

  // Word token overlap with stemming
  const stem = w => w.slice(0, 5);
  const words1 = c1.split(' ').filter(w => w.length >= 3);
  const words2 = c2.split(' ').filter(w => w.length >= 3);

  if (words1.length > 0 && words2.length > 0) {
    if (words1.length === 1 && words2.length === 1) {
      const w1 = words1[0];
      const w2 = words2[0];
      return w1 === w2 || (w1.length >= 6 && w2.length >= 6 && (w1.startsWith(w2) || w2.startsWith(w1)));
    }

    const stems1 = words1.map(stem);
    const stems2 = words2.map(stem);
    const commonStems = stems1.filter(s => stems2.includes(s));
    if (commonStems.length >= 2) return true;
    if (commonStems.length === 1 && (words1.length === 1 || words2.length === 1)) {
      const shortWord = words1.length === 1 ? words1[0] : words2[0];
      const otherWords = words1.length === 1 ? words2 : words1;
      return otherWords.some(w => w.startsWith(shortWord) || shortWord.startsWith(w));
    }
  }
  return false;
}

function isGenericTopic(s) {
  if (!s || typeof s !== 'string') return true;
  const l = s.trim().toLowerCase();
  return (
    !l ||
    l === 'занятие' ||
    l === 'семинар' ||
    l === 'семинарское занятие' ||
    l === 'лекция' ||
    l === 'практика' ||
    l === 'практическое занятие' ||
    l === 'пара' ||
    l === 'тема' ||
    l === 'кт' ||
    l === 'контрольная точка'
  );
}

function resolveTopic(itemTopic, themeTitle) {
  const i = (itemTopic || '').trim();
  const t = (themeTitle || '').trim();
  if (i && !isGenericTopic(i)) return i;
  if (t && !isGenericTopic(t)) return t;
  if (i) return i;
  if (t) return t;
  return null;
}

/**
 * Finds seminar/class topic for a lesson on a given date from progress/grades data
 */
export function getLessonTopic(lesson, lessonDateStr, progressData = null) {
  if (!lesson) return null;

  const scheduleDiscName = (lesson.discipline || lesson.subject || lesson.name || lesson.title || '').trim();
  if (!scheduleDiscName) return null;

  // Если название предмета содержит "по физической культуре", тему занятия писать не нужно
  const lowerDisc = scheduleDiscName.toLowerCase();
  if (
    lowerDisc.includes('по физической культуре') ||
    lowerDisc.includes('физической культур') ||
    lowerDisc.includes('физическая культур')
  ) {
    return null;
  }

  // 1. Explicit theme or topic on lesson object (e.g. consultations or API)
  if (lesson.theme && typeof lesson.theme === 'string' && lesson.theme.trim() && !isGenericTopic(lesson.theme)) {
    return lesson.theme.trim();
  }
  if (lesson.topic && typeof lesson.topic === 'string' && lesson.topic.trim() && !isGenericTopic(lesson.topic)) {
    return lesson.topic.trim();
  }
  if (lesson.isConsultation && lesson.comment && typeof lesson.comment === 'string' && lesson.comment.trim()) {
    return lesson.comment.trim();
  }

  // Fallback to cache if progressData wasn't explicitly provided
  let effectiveProgress = progressData;
  if (!effectiveProgress && typeof window !== 'undefined' && window.cacheService) {
    effectiveProgress = window.cacheService.get('progress_with_lessons_latest');
  }

  if (!effectiveProgress) {
    return null;
  }

  const targetDateISO = lessonDateStr || lesson.date;
  if (!targetDateISO) return null;

  let disciplines = [];
  if (Array.isArray(effectiveProgress)) {
    disciplines = effectiveProgress;
  } else if (Array.isArray(effectiveProgress.disciplines)) {
    disciplines = effectiveProgress.disciplines;
  } else if (Array.isArray(effectiveProgress.data)) {
    disciplines = effectiveProgress.data;
  }
  if (disciplines.length === 0) return null;

  // Match discipline in progress
  const matchedDisc = disciplines.find(d => matchDiscipline(scheduleDiscName, d.name || d.discipline));
  if (!matchedDisc) return null;

  // 1. Check Bachelor BARS modules -> themes -> items
  const modulesList = Array.isArray(matchedDisc.modules) ? matchedDisc.modules : [];
  const directThemes = Array.isArray(matchedDisc.themes) ? [{ themes: matchedDisc.themes }] : [];
  const allModules = [...modulesList, ...directThemes];

  if (allModules.length > 0) {
    let candidateTheme = null;
    for (const mod of allModules) {
      const themesList = Array.isArray(mod.themes)
        ? mod.themes
        : (Array.isArray(mod.items) ? mod.items : (Array.isArray(mod.lessons) ? mod.lessons : []));

      for (const t of themesList) {
        const themeTitle = (t.theme || t.name || t.title || t.topic || '').trim();
        const itemsList = Array.isArray(t.items)
          ? t.items
          : (Array.isArray(t.lessons) ? t.lessons : (Array.isArray(t.classes) ? t.classes : []));

        if (itemsList.length > 0) {
          for (const it of itemsList) {
            const itemDate = it.date || it.lessonDate || it.lesson_date || it.day || it.dt || t.date;
            if (datesMatch(itemDate, targetDateISO)) {
              const rawItemTopic = (it.theme || it.topic || it.title || it.name || '').trim();
              const chosen = resolveTopic(rawItemTopic, themeTitle);
              if (chosen) {
                // If subgroup matches, priority match
                if (lesson.subgroup && it.subgroup && String(lesson.subgroup) === String(it.subgroup)) {
                  return chosen;
                }
                if (!candidateTheme) candidateTheme = chosen;
              }
            }
          }
        } else if (t.date && datesMatch(t.date, targetDateISO) && themeTitle) {
          if (!candidateTheme && !isGenericTopic(themeTitle)) candidateTheme = themeTitle;
        }
      }
    }
    if (candidateTheme) return candidateTheme;
  }

  // 2. Check College lessons
  if (Array.isArray(matchedDisc.lessons) && matchedDisc.lessons.length > 0) {
    for (const l of matchedDisc.lessons) {
      const lDate = l.date || l.lessonDate || l.lesson_date || l.day;
      if (datesMatch(lDate, targetDateISO)) {
        const lTheme = (l.theme || l.topic || l.title || l.name || '').trim();
        if (lTheme && !isGenericTopic(lTheme)) return lTheme;
      }
    }
  }

  // 3. Fallback: Check missedLessons in progressData
  if (Array.isArray(effectiveProgress.missedLessons)) {
    const missed = effectiveProgress.missedLessons.find(m => {
      if (!datesMatch(m.date, targetDateISO)) return false;
      return matchDiscipline(scheduleDiscName, m.discipline);
    });
    if (missed && missed.theme && !isGenericTopic(missed.theme)) {
      return missed.theme.trim();
    }
  }

  return null;
}

export function normalizeDateToISO(dateVal) {
  if (!dateVal) return null;
  if (dateVal instanceof Date && !isNaN(dateVal.getTime())) {
    return formatISODate(dateVal);
  }
  const str = String(dateVal).trim();
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const ru = str.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (ru) {
    return `${ru[3]}-${ru[2].padStart(2, '0')}-${ru[1].padStart(2, '0')}`;
  }
  const parsed = parseLessonDate(str);
  if (parsed && !isNaN(parsed.getTime())) {
    return formatISODate(parsed);
  }
  return null;
}
