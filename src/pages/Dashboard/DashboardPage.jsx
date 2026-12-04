import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import * as Icons from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { lkService, scheduleService, formatISODate, formatDisplayDate, formatLessonTime, getLessonTopic, getMondayOfWeek, parseLessonDate } from '../../api';
import { cacheService } from '../../api';
import { resolveMissedLessons } from '../../api/utils/missedLessons';


function getGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Доброе утро';
  if (hour >= 12 && hour < 18) return 'Добрый день';
  if (hour >= 18 && hour < 23) return 'Добрый вечер';
  return 'Доброй ночи';
}

function getFirstName(fullName = '') {
  if (!fullName || typeof fullName !== 'string') return 'Студент';
  const parts = fullName.trim().split(/\s+/);
  if (parts.length >= 2 && parts[1]) {
    return parts[1];
  }
  return parts[0] || 'Студент';
}

function extractTodayLessons(weekData, todayISO) {
  if (!Array.isArray(weekData)) return null;
  const todayItem = weekData.find(day => {
    const title = day.title || day.date;
    if (!title) return false;
    return title === todayISO || title.startsWith(todayISO);
  });
  return (todayItem && Array.isArray(todayItem.data)) ? todayItem.data : [];
}

export const DashboardPage = () => {
  const { user, isCollege } = useAuth();
  const navigate = useNavigate();

  const now = new Date();
  const todayISO = formatISODate(now);
  const monday = getMondayOfWeek(now);

  // 1. Synchronous Instant State Initialization from Encrypted Cache
  const [scheduleToday, setScheduleToday] = useState(() => {
    const cachedWeek = scheduleService.getCachedWeek(monday);
    const lessons = extractTodayLessons(cachedWeek, todayISO);
    return lessons !== null ? lessons : [];
  });

  const [isScheduleLoading, setIsScheduleLoading] = useState(() => {
    const cachedWeek = scheduleService.getCachedWeek(monday);
    return !Array.isArray(cachedWeek);
  });

  const [progressData, setProgressData] = useState(() => {
    return cacheService.get("progress_with_lessons_latest") || null;
  });

  useEffect(() => {
    const handleProgressUpdate = (e) => {
      if (e.detail) {
        setProgressData(e.detail);
      } else {
        const latest = cacheService.get("progress_with_lessons_latest");
        if (latest) setProgressData(latest);
      }
    };
    window.addEventListener("msal-progress-updated", handleProgressUpdate);
    return () => window.removeEventListener("msal-progress-updated", handleProgressUpdate);
  }, []);

  const [stats, setStats] = useState(() => {
    const cachedStudentInfo = cacheService.get('student_info');
    const cachedProgress = cacheService.get('progress_with_lessons_latest');
    let ratingVal = cachedStudentInfo?.reting ?? cachedStudentInfo?.rating ?? cachedProgress?.studentInfo?.reting ?? cachedProgress?.rating;
    if ((ratingVal === undefined || ratingVal === null || ratingVal === '—') && cachedProgress?.gpa && cachedProgress.gpa !== '—') {
      ratingVal = cachedProgress.gpa;
    }
    if (!ratingVal) ratingVal = '—';

    // Official count from studentInfo (lk.msal.ru site value) takes precedence everywhere by default
    const officialPasses = (cachedStudentInfo?.passes !== undefined && cachedStudentInfo?.passes !== null && !isNaN(Number(cachedStudentInfo.passes)))
      ? Number(cachedStudentInfo.passes)
      : (user?.passes !== undefined && user?.passes !== null && !isNaN(Number(user.passes)) ? Number(user.passes) : cachedProgress?.officialPasses);

    const passesVal = officialPasses !== undefined && officialPasses !== null
      ? Number(officialPasses)
      : (cachedProgress?.passes ?? 0);

    const missedLessons = resolveMissedLessons(cachedProgress);
    const calculatedPasses = cachedProgress?.calculatedPasses ?? missedLessons.length;

    // The journal list is the source of truth: the official counter lags behind it.
    const passesDisplay = missedLessons.length > passesVal ? missedLessons.length : passesVal;

    return {
      rating: ratingVal,
      passes: passesDisplay,
      officialPasses: officialPasses ?? passesVal,
      calculatedPasses,
      missedLessons,
      loading: !cachedStudentInfo && !cachedProgress
    };
  });

  // The dashboard block speaks about the current month only: the journal list holds
  // the whole semester, and that number is not what the student cares about now.
  const currentMonthLabel = useMemo(
    () => now.toLocaleDateString('ru-RU', { month: 'long' }),
    [now.getMonth(), now.getFullYear()]
  );

  const currentMonthMisses = useMemo(() => {
    const list = Array.isArray(stats.missedLessons) ? stats.missedLessons : [];
    const year = now.getFullYear();
    const month = now.getMonth();
    return list.filter((lesson) => {
      const d = parseLessonDate(lesson?.date);
      return d && d.getFullYear() === year && d.getMonth() === month;
    }).length;
  }, [stats.missedLessons, now.getFullYear(), now.getMonth()]);

  

  // 2. Fetch fresh data in background (decoupled for instant schedule render)
  useEffect(() => {
    let isMounted = true;

    async function fetchSchedule(forceRefresh = false) {
      try {
        const week = await lkService.getScheduleWeek(monday, { forceRefresh });
        if (isMounted && Array.isArray(week)) {
          const todayItems = extractTodayLessons(week, todayISO);
          if (todayItems !== null) {
            setScheduleToday(todayItems);
          }
        }
      } catch (err) {
        console.warn('[DashboardPage] Schedule fetch failed, using cache:', err.message);
      } finally {
        if (isMounted) setIsScheduleLoading(false);
      }
    }

    async function fetchStats(forceRefresh = false) {
      try {
        const studentInfo = await lkService.getStudentInfo(forceRefresh);
        if (isMounted && studentInfo) {
          const passesNumber = (studentInfo.passes !== undefined && studentInfo.passes !== null && !isNaN(Number(studentInfo.passes)))
            ? Number(studentInfo.passes)
            : (studentInfo.passes ?? 0);

          setStats(prev => {
            // The journal is the source of truth: the official counter lags behind
            // it, so never let a refresh lower the displayed number of misses.
            const journalPasses = Array.isArray(prev.missedLessons) ? prev.missedLessons.length : 0;
            return {
              ...prev,
              passes: journalPasses > passesNumber ? journalPasses : passesNumber,
              officialPasses: passesNumber,
              rating: studentInfo.reting ?? studentInfo.rating ?? prev.rating,
              loading: false
            };
          });
        }
      } catch (err) {
        console.warn('[DashboardPage] StudentInfo fetch failed:', err.message);
      }
    }

    fetchSchedule();
    fetchStats();

    return () => {
      isMounted = false;
    };
  }, [monday, todayISO]);

  // Handle pull-to-refresh
  useEffect(() => {
    const handlePullRefresh = () => {
      if (typeof window !== 'undefined') {
        lkService.getScheduleWeek(monday, { forceRefresh: true }).then(week => {
          if (Array.isArray(week)) {
            const todayItems = extractTodayLessons(week, todayISO);
            if (todayItems !== null) setScheduleToday(todayItems);
          }
        }).catch(() => {});
      }
    };
    window.addEventListener('app-pull-to-refresh', handlePullRefresh);
    return () => window.removeEventListener('app-pull-to-refresh', handlePullRefresh);
  }, [monday, todayISO]);

  return (
    <div className="space-y-6 pb-12 w-full min-w-0">
      {/* 1. Header with Greeting */}
      <div className="flex items-center justify-between gap-3 w-full min-w-0">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wider text-textMuted dark:text-[#8E98A8]">
            {getGreeting(now)},
          </p>
          <h1 className="text-xl sm:text-2xl font-black text-dark dark:text-white truncate mt-0.5">
            {getFirstName(user?.name)}
          </h1>
        </div>
        <div className="flex items-center space-x-2 shrink-0">
          <div className="h-10 w-10 sm:h-11 sm:w-11 rounded-2xl bg-gradient-to-tr from-primary to-accent dark:from-[#1E6685] dark:to-[#38BDF8] flex items-center justify-center text-white font-black text-base shadow-sm">
            {user?.name ? user.name.charAt(0).toUpperCase() : 'С'}
          </div>
        </div>
      </div>

      {/* 2. Primary KPI Metric Cards (2 Columns: Rating & Passes) */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 w-full min-w-0">
        {/* Rating Card */}
        <div
          onClick={() => navigate('/grades')}
          className="group relative overflow-hidden rounded-2xl p-4 sm:p-5 bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] shadow-sm hover:shadow-md hover:border-accent dark:hover:border-[#38BDF8] transition-all cursor-pointer flex flex-col justify-between min-h-[110px] sm:min-h-[125px]"
        >
          <div className="flex items-center justify-between text-textMuted dark:text-[#8E98A8]">
            <span className="text-[11px] sm:text-xs font-bold tracking-wide uppercase">Рейтинг</span>
            <div className="p-1.5 rounded-lg bg-bg dark:bg-[#12151B] text-primary dark:text-[#38BDF8] group-hover:scale-110 transition-transform">
              <Icons.Award size={16} />
            </div>
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl sm:text-3xl font-black text-dark dark:text-white tracking-tight">
              {stats.rating}
            </span>
            <span className="text-[10px] sm:text-xs font-bold text-accent dark:text-[#38BDF8] flex items-center">
              Баллы <Icons.ChevronRight size={12} className="ml-0.5" />
            </span>
          </div>
        </div>

        {/* Passes Card */}
        <div
          onClick={() => navigate('/missed')}
          className="group relative overflow-hidden rounded-2xl p-4 sm:p-5 bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] shadow-sm hover:shadow-md hover:border-accent dark:hover:border-[#38BDF8] transition-all cursor-pointer flex flex-col justify-between min-h-[110px] sm:min-h-[125px]"
        >
          <div className="flex items-center justify-between text-textMuted dark:text-[#8E98A8]">
            <span className="text-[11px] sm:text-xs font-bold tracking-wide uppercase">Пропуски</span>
            <div className="p-1.5 rounded-lg bg-bg dark:bg-[#12151B] text-warning dark:text-amber-400 group-hover:scale-110 transition-transform">
              <Icons.Clock size={16} />
            </div>
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl sm:text-3xl font-black text-dark dark:text-white tracking-tight">
              {currentMonthMisses}
            </span>
            <span className="text-[10px] sm:text-xs font-bold text-warning dark:text-amber-400 flex items-center capitalize">
              За {currentMonthLabel} <Icons.ChevronRight size={12} className="ml-0.5" />
            </span>
          </div>
        </div>
      </div>

      {/* 3. Today's Schedule Card */}
      <div className="space-y-3 w-full min-w-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Icons.Calendar size={18} className="text-primary dark:text-[#38BDF8]" />
            <h2 className="text-sm sm:text-base font-bold text-dark dark:text-white">
              Расписание на сегодня
            </h2>
          </div>
          <button
            onClick={() => navigate('/schedule')}
            className="text-xs font-bold text-accent dark:text-[#38BDF8] hover:underline flex items-center"
          >
            Все расписание <Icons.ChevronRight size={13} className="ml-0.5" />
          </button>
        </div>

        {isScheduleLoading ? (
          <div className="p-8 text-center rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242]">
            <Icons.Loader2 size={24} className="animate-spin mx-auto text-primary dark:text-[#38BDF8] mb-2" />
            <p className="text-xs text-textMuted dark:text-[#8E98A8] font-medium">Загрузка расписания...</p>
          </div>
        ) : scheduleToday.length === 0 ? (
          <div className="p-8 text-center rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242]">
            <div className="w-12 h-12 rounded-full bg-accent/10 dark:bg-[#1E6685]/30 mx-auto flex items-center justify-center text-accent dark:text-[#38BDF8] mb-2.5">
              <Icons.CheckCircle size={22} />
            </div>
            <h3 className="text-sm font-bold text-dark dark:text-white">Сегодня пар нет</h3>
            <p className="text-xs text-textMuted dark:text-[#8E98A8] mt-0.5">Отличный день для отдыха или повторения материала</p>
          </div>
        ) : (
          <div className="space-y-2.5 w-full min-w-0">
            {scheduleToday.map((lesson, idx) => {
              const topic = getLessonTopic(lesson, todayISO, progressData);
              return (
              <div
                key={lesson.id || idx}
                className="p-3.5 sm:p-4 rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] shadow-sm flex flex-col space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-black text-primary dark:text-[#38BDF8] px-2 py-0.5 rounded-lg bg-primary/10 dark:bg-[#1E6685]/30 shrink-0">
                    {formatLessonTime(lesson.start, lesson.end)}
                  </span>
                  <span className="text-[11px] font-bold text-textMuted dark:text-[#8E98A8] bg-bg dark:bg-[#12151B] px-2 py-0.5 rounded-lg shrink-0">
                    {lesson.auditory || lesson.audience || lesson.classroom || 'Аудитория не указана'}
                  </span>
                </div>
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-dark dark:text-white line-clamp-2 leading-snug">
                    {lesson.title || lesson.discipline}
                  </h4>
                  {topic && (
                    <p className="text-xs mt-1 flex items-start leading-snug">
                      <Icons.BookOpen size={12} className="mr-1 mt-0.5 shrink-0 text-primary dark:text-[#38BDF8]" />
                      <span className="text-dark dark:text-[#E2E8F0] break-words">
                        <span className="font-semibold text-textMuted dark:text-[#8E98A8]">Тема: </span>
                        {topic}
                      </span>
                    </p>
                  )}
                  {lesson.teacher && (
                    <p className="text-xs text-textMuted dark:text-[#8E98A8] mt-1 flex items-center min-w-0">
                      <Icons.User size={12} className="mr-1 shrink-0" />
                      <button
                        type="button"
                        onClick={() => navigate('/mail', { state: { composeTo: (lesson.teacher || '').split(',')[0].trim() } })}
                        title="Написать преподавателю"
                        className="truncate text-left hover:underline hover:text-secondary dark:hover:text-[#38BDF8] cursor-pointer"
                      >
                        {lesson.teacher}
                      </button>
                    </p>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Quick Nav Links — hidden on desktop, the sidebar already has all of them */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 w-full min-w-0 md:hidden">
        <button
          onClick={() => navigate('/grades')}
          className="p-3.5 rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] hover:border-accent dark:hover:border-[#38BDF8] flex flex-col items-center justify-center space-y-2 text-center transition-all shadow-sm"
        >
          <div className="p-2.5 rounded-xl bg-primary/10 dark:bg-[#1E6685]/30 text-primary dark:text-[#38BDF8]">
            <Icons.GraduationCap size={20} />
          </div>
          <span className="text-xs font-bold text-dark dark:text-white">Успеваемость</span>
        </button>

        <button
          onClick={() => navigate('/recordbook')}
          className="p-3.5 rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] hover:border-accent dark:hover:border-[#38BDF8] flex flex-col items-center justify-center space-y-2 text-center transition-all shadow-sm"
        >
          <div className="p-2.5 rounded-xl bg-accent/10 dark:bg-[#1E6685]/30 text-accent dark:text-[#38BDF8]">
            <Icons.BookOpen size={20} />
          </div>
          <span className="text-xs font-bold text-dark dark:text-white">Зачетка</span>
        </button>

        <button
          onClick={() => navigate('/consultations')}
          className="p-3.5 rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] hover:border-accent dark:hover:border-[#38BDF8] flex flex-col items-center justify-center space-y-2 text-center transition-all shadow-sm"
        >
          <div className="p-2.5 rounded-xl bg-purple-500/10 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400">
            <Icons.HelpCircle size={20} />
          </div>
          <span className="text-xs font-bold text-dark dark:text-white">Консультации</span>
        </button>

        <button
          onClick={() => navigate('/mail')}
          className="p-3.5 rounded-2xl bg-card dark:bg-[#1A1F2C] border border-border dark:border-[#2B3242] hover:border-accent dark:hover:border-[#38BDF8] flex flex-col items-center justify-center space-y-2 text-center transition-all shadow-sm"
        >
          <div className="p-2.5 rounded-xl bg-blue-500/10 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400">
            <Icons.Mail size={20} />
          </div>
          <span className="text-xs font-bold text-dark dark:text-white">Почта</span>
        </button>
      </div>
    </div>
  );
};
