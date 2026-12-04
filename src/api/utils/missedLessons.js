/**
 * Rebuild the "missed lessons" list straight from a parsed progress object.
 *
 * Parsers return `missedLessons`, but cached progress objects written by older
 * builds may carry an empty or partial list (the official LK counter used to
 * truncate it). The grades tree is the source of truth, so this helper walks it
 * and reports every lesson the student did not attend:
 *
 *   Bachelor: disciplines[].modules[].themes[].items[]
 *   College:  disciplines[].lessons[]
 *
 * Pure functions only — no React, no network, no caching.
 */

/** First positive mark of a lesson: `ball`, then `ratings`, then `grades`. */
export function lessonMark(item) {
  if (!item || typeof item !== 'object') return 0;

  const ball = Number(item.ball);
  if (Number.isFinite(ball) && ball > 0) return ball;

  for (const key of ['ratings', 'grades']) {
    const raw = item[key];
    const list = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
    for (const value of list) {
      const num = Number(value);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }

  return 0;
}

/** Whether a lesson record carries an explicit absence flag. */
export function isLessonMissed(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.missed === true || item.missed === 1 || item.missed === '1') return true;
  if (Number(item.missedBall) > 0) return true;
  return item.turnout === false || item.turnout === 'false' || item.turnout === 0 || item.turnout === '0';
}

/**
 * A lesson counts as missed only when the journal marks it explicitly
 * (`missed`, `missedBall`, or `turnout === false`).
 *
 * The old rule also treated any past lesson without a positive mark as an absence,
 * but the LK simply does not fill `turnout` (every record has it undefined) — so
 * that heuristic turned ~80 graded-free lessons into "misses" while the official
 * counter was 3. A lesson without a mark is unknown, not an absence.
 */
function isAbsence(item) {
  if (!item || typeof item !== 'object') return false;
  return isLessonMissed(item);
}

function pushLesson(result, entry) {
  if (!entry.discipline && !entry.theme) return;
  result.push(entry);
}

/** Flatten `disciplines[].modules[].themes[].items[]` (Bachelor / BARS). */
function deriveFromModules(progress, result) {
  const disciplines = Array.isArray(progress?.disciplines) ? progress.disciplines : [];

  disciplines.forEach((disc) => {
    const modules = Array.isArray(disc?.modules) ? disc.modules : [];
    modules.forEach((mod) => {
      const themes = Array.isArray(mod?.themes) ? mod.themes : [];
      themes.forEach((theme) => {
        const items = Array.isArray(theme?.items) ? theme.items : [];
        items.forEach((item) => {
          const date = item.date || theme.date || '';
          if (!isAbsence(item)) return;

          pushLesson(result, {
            discipline: disc.name || disc.discipline || '',
            date,
            teacher: item.teacher || (Array.isArray(disc.professors) ? disc.professors[0] : '') || disc.teacher || '',
            theme: item.theme || theme.theme || item.name || '',
            subgroup: item.subgroup || 0,
            type: item.type || '',
            module: mod.module || mod.name || ''
          });
        });
      });
    });
  });
}

/** Flatten `disciplines[].lessons[]` (College). */
function deriveFromLessons(progress, result) {
  const disciplines = Array.isArray(progress?.disciplines) ? progress.disciplines : [];

  disciplines.forEach((disc) => {
    const lessons = Array.isArray(disc?.lessons) ? disc.lessons : [];
    lessons.forEach((lesson) => {
      const date = lesson.date || '';
      if (!isAbsence(lesson)) return;

      pushLesson(result, {
        discipline: disc.name || disc.discipline || '',
        date,
        teacher: lesson.teacher || disc.teacher || (Array.isArray(disc.professors) ? disc.professors[0] : '') || '',
        theme: lesson.theme || '',
        subgroup: lesson.subgroup || 0,
        type: lesson.type || ''
      });
    });
  });
}

/** Stable identity used both for de-duplication and for merging parser output. */
function lessonKey(lesson) {
  return [
    String(lesson?.discipline || '').trim().toLowerCase(),
    String(lesson?.date || '').trim(),
    String(lesson?.subgroup || '')
  ].join('|');
}

/**
 * Every lesson without attendance proof, rebuilt from the grades tree.
 * Handles both Bachelor modules/themes/items and College lessons arrays.
 */
export function deriveMissedLessons(progress) {
  const result = [];
  if (!progress) return result;

  deriveFromModules(progress, result);
  deriveFromLessons(progress, result);

  return result;
}

/**
 * Single entry point for the UI: derive from the grades tree, then merge in the
 * parser's own list (it may know about an absence the tree does not expose).
 * The derived records win, since they carry the discipline/theme context.
 */
export function resolveMissedLessons(progress) {
  if (!progress) return [];

  const derived = deriveMissedLessons(progress);
  const seen = new Set(derived.map(lessonKey));

  const parsed = Array.isArray(progress.missedLessons) ? progress.missedLessons : [];
  const merged = derived.slice();

  parsed.forEach((lesson) => {
    const key = lessonKey(lesson);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(lesson);
  });

  return merged;
}