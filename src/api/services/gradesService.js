import { apiClient } from '../client';
import { cacheService } from '../cacheService';
import { cryptoStorage } from '../cryptoStorage';
import { studentService } from './studentService';
import { isCollegeStudent, detectActiveSemester } from '../lkUtils';
import { parseCollegeProgress } from '../parsers/collegeParser';
import { parseBachelorProgress } from '../parsers/bachelorParser';

export const gradesService = {
  /**
   * Get overall student progress list (disciplines, admissions, scores)
   * API: /progress?course={course}&semester={semester}
   */
  async getProgress(course = null, semester = null, options = {}) {
    const user = cryptoStorage.getUser();
    // An explicit course/semester always wins; otherwise the calendar decides, not the
    // profile (1C reports the end-of-year semester, which is the wrong default).
    const activeCourse = course || user?.course || null;
    const activeInfo = detectActiveSemester([], user);
    const activeSem = semester || (activeCourse
      ? (activeInfo.isAutumn ? activeCourse * 2 - 1 : activeCourse * 2)
      : activeInfo.semester);

    let query = '';
    if (activeCourse && activeSem) {
      query = `?course=${activeCourse}&semester=${activeSem}`;
    }

    const cacheKey = `progress_${activeCourse || 'all'}_${activeSem || 'all'}`;

    return cacheService.withOfflineFallback(cacheKey, async () => {
      const data = await apiClient(`/progress${query}`, {
        timeout: options.timeout || 10000
      });
      return Array.isArray(data) ? data : [];
    }, {
      ttl: options.ttl ?? 300000,
      forceRefresh: options.forceRefresh || false
    });
  },

  /**
   * Get granular discipline progress details: /progress/details
   */
  async getProgressDetails(course = null, semester = null, disciplineId = null, options = {}) {
    const params = [];
    if (course) params.push(`course=${course}`);
    if (semester) params.push(`semester=${semester}`);
    if (disciplineId) params.push(`disciplineID=${disciplineId}`);
    const cacheKey = `progress_details_${disciplineId || 'all'}_${course || 'all'}_${semester || 'all'}`;

    return cacheService.withOfflineFallback(cacheKey, async () => {
      const queryString = params.length > 0 ? `?${params.join('&')}` : '';
      const data = await apiClient(`/progress/details${queryString}`, {
        timeout: options.timeout || 10000
      });
      return data || null;
    }, {
      ttl: options.ttl ?? 300000,
      forceRefresh: options.forceRefresh || false
    });
  },

  /**
   * Parse full progress tree with lesson attendances and scores.
   * Auto-selects between Bachelor (BARS) and College parsers.
   */
  async getProgressWithLessons(currentUser = null, options = {}) {
    const user = currentUser || cryptoStorage.getUser();
    const isCollege = isCollegeStudent(user);

    const targetCourse = options.course || null;
    const targetSemester = options.semester || null;

    // 1. Fetch raw progress overview and studentInfo
    const [rawProgressResult, studentInfoResult] = await Promise.allSettled([
      this.getProgress(targetCourse, targetSemester, options),
      !isCollege ? studentService.getStudentInfo(options) : Promise.resolve({})
    ]);

    const rawProgress = rawProgressResult.status === 'fulfilled' ? rawProgressResult.value : [];
    const studentInfo = studentInfoResult.status === 'fulfilled' ? studentInfoResult.value : null;

    // Detect active course and semester accurately by calendar period or options
    const activeInfo = this.extractActiveSemester(rawProgress, user, studentInfo);
    const activeCourse = targetCourse || activeInfo.course;
    const activeSemester = targetSemester || activeInfo.semester;

    const cacheKey = `progress_with_lessons_c${activeCourse}_s${activeSemester}`;

    return cacheService.withOfflineFallback(cacheKey, async () => {
      const isCollegeData = isCollege || (
        Array.isArray(rawProgress) &&
        rawProgress.length > 0 &&
        rawProgress[0].disciplineID &&
        !rawProgress[0].disciplines
      );

      let result;
      if (isCollegeData) {
        result = await parseCollegeProgress(rawProgress, activeCourse, activeSemester, {
          apiClient,
          cacheService,
          studentInfo,
          options
        });
      } else {
        result = await parseBachelorProgress(rawProgress, activeCourse, activeSemester, studentInfo, {
          apiClient,
          cacheService,
          getProgressDetails: this.getProgressDetails.bind(this),
          options
        });
      }

      try {
        cacheService.set('progress_with_lessons_latest', result);
        cacheService.set(cacheKey, result);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('msal-progress-updated', { detail: result }));
        }
      } catch (_) {}

      return result;
    }, {
      ttl: options.ttl ?? 300000,
      forceRefresh: options.forceRefresh || false
    });
  },

  /**
   * Extract active course and semester number
   */
  extractActiveSemester(progressData, user = null, studentInfo = null) {
    return detectActiveSemester(progressData, user, studentInfo);
  },

  /**
   * Normalize student stats
   */
  normalizeStudentStats(progressData = null, studentInfo = null, user = null) {
    let rating = '—';
    const rawRating = studentInfo?.reting ?? studentInfo?.rating ?? user?.rating ?? user?.reting ?? progressData?.studentInfo?.reting ?? progressData?.rating;
    if (rawRating !== undefined && rawRating !== null && rawRating !== 0 && rawRating !== '0') {
      rating = String(rawRating);
    }

    let passes = 0;
    let missedLessons = [];

    // Official count from studentInfo / user (from lk.msal.ru official site) has top priority by default
    const officialPasses = studentInfo?.passes ?? user?.passes ?? progressData?.officialPasses;
    if (officialPasses !== undefined && officialPasses !== null && !isNaN(Number(officialPasses))) {
      passes = Number(officialPasses);
    } else if (progressData) {
      if (typeof progressData.passes === 'number') {
        passes = progressData.passes;
      } else if (Array.isArray(progressData.passes)) {
        passes = progressData.passes.reduce((sum, p) => sum + (Number(p.hours || p.passes || 1) || 0), 0);
      } else if (Array.isArray(progressData.disciplines)) {
        passes = progressData.disciplines.reduce((sum, d) => sum + (Number(d.passes) || 0), 0);
      }
    }

    if (Array.isArray(progressData?.missedLessons)) {
      missedLessons = progressData.missedLessons;
    }

    const calculatedPasses = progressData?.calculatedPasses ?? (Array.isArray(missedLessons) ? missedLessons.length : 0);

    return {
      rating,
      passes,
      officialPasses: (officialPasses !== undefined && officialPasses !== null && !isNaN(Number(officialPasses))) ? Number(officialPasses) : null,
      calculatedPasses,
      missedLessons,
      gpa: progressData?.gpa || rating,
      unadmittedCount: progressData?.unadmittedCount || 0,
      isAdmitted: progressData?.isAdmitted !== false,
      disciplines: progressData?.disciplines || []
    };
  }
};
