import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import * as Icons from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { lkService, formatISODate, formatDisplayDate, formatLessonTime, getLessonTopic, getMondayOfWeek, detectActiveSemester } from '../../api';
import { cacheService } from '../../api';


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
  if (!Array.isArray(weekData) || weekData.length === 0) return null;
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
  const mondayISO = formatISODate(monday);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const sundayISO = formatISODate(sunday);
  const scheduleCacheKey = `schedule_${mondayISO}_${sundayISO}`;

  const currentSemester = useMemo(() => {
    return detectActiveSemester([], user).semester;
  }, [user]);

  // 1. Synchronous Instant State Initialization from Encrypted Cache
  const [scheduleToday, setScheduleToday] = useState(() => {
    const cachedWeek = cacheService.get(scheduleCacheKey);
    const lessons = extractTodayLessons(cachedWeek, todayISO);
    return lessons !== null ? lessons : [];
  });

  const [isScheduleLoading, setIsScheduleLoading] = useState(() => {
    const cachedWeek = cacheService.get(scheduleCacheKey);
    return !Array.isArray(cachedWeek) || cachedWeek.length === 0;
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

    const missedLessons = Array.isArray(cachedProgress?.missedLessons) ? cachedProgress.missedLessons : [];
    const calculatedPasses = cachedProgress?.calculatedPasses ?? missedLessons.length;

    return {
      rating: ratingVal,
      passes: passesVal,
      officialPasses: officialPasses ?? passesVal,
      calculatedPasses,
      missedLessons,
      loading: !cachedStudentInfo && !cachedProgress
    };
  });

  

  // 2. Fetch fresh data in background (decoupled for instant schedule render)
  useEffect(() => {
    let isMounted = true;

    async function fetchSchedule(forceRefresh = false) {
      try {
        const weekSchedule = await lkService.getScheduleWeek(monday, { forceRefresh, ttl: 300000 });
        if (!isMounted) return;
        const lessons = extractTodayLessons(weekSchedule, todayISO);
        if (lessons !== null) {
          setScheduleToday(lessons);
        }
      } catch (err) {
        console.warn('[Dashboard] Schedule load warning:', err.message);
        if (!isMounted) return;
        const cachedWeek = cacheService.get(scheduleCacheKey);
        const lessons = extractTodayLessons(cachedWeek, todayISO);
        if (lessons !== null) {
          setScheduleToday(lessons);
        }
      } finally {
        if (isMounted) setIsScheduleLoading(false);
      }
    }

    async function fetchOtherData(forceRefresh = false) {
      const fetchOpts = { forceRefresh, ttl: 300000 };
      try {
        const [progressInfo, studentInfoResp] = await Promise.allSettled([
          lkService.getProgressWithLessons(user, fetchOpts),
          !isCollege ? lkService.getStudentInfo(fetchOpts) : Promise.resolve({})
        ]);

        if (!isMounted) return;

        // Process rating/GPA and absences
        const studentInfo = studentInfoResp.status === 'fulfilled' ? studentInfoResp.value : null;
        const progressVal = progressInfo.status === 'fulfilled' ? progressInfo.value : null;
        let ratingVal = studentInfo?.reting ?? studentInfo?.rating ?? progressVal?.studentInfo?.reting ?? progressVal?.rating;
        if ((ratingVal === undefined || ratingVal === null || ratingVal === '—') && progressVal?.gpa && progressVal.gpa !== '—') {
          ratingVal = progressVal.gpa;
        }
        if (!ratingVal) ratingVal = '—';

        // Official count from studentInfo takes precedence by default
        const officialPasses = (studentInfo?.passes !== undefined && studentInfo?.passes !== null && !isNaN(Number(studentInfo.passes)))
          ? Number(studentInfo.passes)
          : (user?.passes !== undefined && user?.passes !== null && !isNaN(Number(user.passes)) ? Number(user.passes) : progressVal?.officialPasses);

        const passesVal = officialPasses !== undefined && officialPasses !== null
          ? Number(officialPasses)
          : (progressVal?.passes ?? prev.passes ?? 0);

        const missedLessons = Array.isArray(progressVal?.missedLessons) ? progressVal.missedLessons : [];
        const calculatedPasses = progressVal?.calculatedPasses ?? (missedLessons.length > 0 ? missedLessons.length : 0);

        setStats(prev => ({
          rating: ratingVal || prev.rating || '—',
          passes: passesVal ?? prev.passes ?? 0,
          officialPasses: officialPasses ?? prev.officialPasses ?? passesVal,
          calculatedPasses: calculatedPasses || prev.calculatedPasses || missedLessons.length,
          missedLessons: missedLessons.length > 0 ? missedLessons : (prev.missedLessons || []),
          loading: false
        }));
      } catch (err) {
        console.warn('Dashboard secondary data warning:', err);
      }
    }

    function loadDashboardData(forceRefresh = false) {
      fetchSchedule(forceRefresh);
      fetchOtherData(forceRefresh);
    }

    loadDashboardData(false);

    const handlePull = () => {
      loadDashboardData(true);
    };

    window.addEventListener('app-pull-to-refresh', handlePull);

    return () => {
      isMounted = false;
      window.removeEventListener('app-pull-to-refresh', handlePull);
    };
  }, [user, isCollege, monday, scheduleCacheKey, todayISO]);

  const QUICK_ACTIONS = isCollege
    ? [
        { title: 'Расписание', icon: Icons.Calendar, path: '/schedule', color: 'text-primary dark:text-[#4E80EE] bg-primary/10 dark:bg-[#4E80EE]/10' },
        { title: 'Успеваемость', icon: Icons.Award, path: '/grades', color: 'text-secondary dark:text-emerald-400 bg-secondary/10 dark:bg-emerald-400/10' },
        { title: 'Зачётка', icon: Icons.BookOpen, path: '/recordbook', color: 'text-accent dark:text-cyan-400 bg-accent/10 dark:bg-cyan-400/10' },
        { title: 'Почта', icon: Icons.Mail, path: '/mail', color: 'text-sky-500 dark:text-sky-400 bg-sky-500/10 dark:bg-sky-400/10' },
        { title: 'Группа', icon: Icons.Users, path: '/groupmates', color: 'text-violet-500 dark:text-violet-400 bg-violet-500/10 dark:bg-violet-400/10' }
      ]
    : [
        { title: 'Расписание', icon: Icons.Calendar, path: '/schedule', color: 'text-primary dark:text-[#4E80EE] bg-primary/10 dark:bg-[#4E80EE]/10' },
        { title: 'Успеваемость', icon: Icons.Award, path: '/grades', color: 'text-secondary dark:text-emerald-400 bg-secondary/10 dark:bg-emerald-400/10' },
        { title: 'Зачётка', icon: Icons.BookOpen, path: '/recordbook', color: 'text-accent dark:text-cyan-400 bg-accent/10 dark:bg-cyan-400/10' },
        { title: 'Почта', icon: Icons.Mail, path: '/mail', color: 'text-sky-500 dark:text-sky-400 bg-sky-500/10 dark:bg-sky-400/10' },
        { title: 'Консультации', icon: Icons.HelpCircle, path: '/consultations', color: 'text-amber-500 dark:text-amber-400 bg-amber-500/10 dark:bg-amber-400/10' },
        { title: 'Группа', icon: Icons.Users, path: '/groupmates', color: 'text-violet-500 dark:text-violet-400 bg-violet-500/10 dark:bg-violet-400/10' }
      ];

  const handleOpenLink = (url) => {
    try {
      if (window.Capacitor?.isNativePlatform?.()) {
        window.open(url, '_system');
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (_) {
      window.location.href = url;
    }
  };

  return (
    <div className="space-y-6">
      {/* Student Welcome Banner */}
      <div className="bg-gradient-to-r from-primary to-accent dark:from-[#1E6685] dark:to-[#0F2A38] rounded-2xl p-6 text-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-sm sm:text-base font-medium text-white/90">
            {getGreeting(now)},
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold mt-0.5">
            {getFirstName(user?.name)}
          </h1>
        </div>
        <div className="text-left sm:text-right border-t sm:border-t-0 border-white/20 pt-3 sm:pt-0">
          <p className="text-xs text-white/80">Сегодня</p>
          <p className="text-sm font-semibold capitalize">
            {now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
        </div>
      </div>

      {/* Metrics Row */}
      <section aria-label="Учебная сводка">
        <div className={`grid ${isCollege ? 'grid-cols-3' : 'grid-cols-4'} gap-3`}>
          <div className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 flex flex-col justify-between">
            <span className="text-xs text-textMuted dark:text-[#8E98A8]">Курс</span>
            <span className="text-2xl font-bold text-text dark:text-[#F1F5F9] mt-1 text-center">
              {user?.course || '1'}
            </span>
          </div>
          {!isCollege && (
            <div className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 flex flex-col justify-between">
              <span className="text-xs text-textMuted dark:text-[#8E98A8]">Семестр</span>
              <span className="text-2xl font-bold text-text dark:text-[#F1F5F9] mt-1 text-center">
                {currentSemester || '1'}
              </span>
            </div>
          )}
          <div className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 flex flex-col justify-between">
            <div className="flex items-center justify-between text-secondary dark:text-emerald-400">
              <span className="text-xs text-textMuted dark:text-[#8E98A8]">
                {isCollege ? 'Средний балл' : 'Рейтинг'}
              </span>
              {isCollege ? <Icons.GraduationCap size={16} /> : <Icons.Award size={16} />}
            </div>
            <span className="text-2xl font-bold text-text dark:text-[#F1F5F9] mt-1 text-center">
              {stats.loading ? '—' : stats.rating}
            </span>
          </div>
          <div
            onClick={() => navigate('/missed')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && navigate('/missed')}
            className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 flex flex-col justify-between cursor-pointer hover:bg-slate-50 dark:hover:bg-[#232D3F] transition-colors focus:outline-none focus:ring-2 focus:ring-primary dark:focus:ring-[#4E80EE] active:scale-[0.98]"
          >
            <div className="flex items-center justify-between text-rose-500">
              <span className="text-xs text-textMuted dark:text-[#8E98A8]">
                Пропуски
              </span>
              <Icons.Clock size={16} />
            </div>
            <div className="flex items-center justify-center mt-1">
              <span className="text-2xl font-bold text-text dark:text-[#F1F5F9] text-center">
                {stats.loading ? '—' : stats.passes}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Quick Navigation Actions */}
      <section aria-label="Быстрый доступ">
        <h2 className="text-sm font-semibold text-textMuted dark:text-[#8E98A8] uppercase tracking-wider mb-3">
          Быстрый доступ
        </h2>
        <div className={`grid grid-cols-2 ${isCollege ? 'sm:grid-cols-5' : 'sm:grid-cols-3 lg:grid-cols-6'} gap-3`}>
          {QUICK_ACTIONS.map(action => {
            const Icon = action.icon;
            return (
              <button
                key={action.path}
                onClick={() => navigate(action.path)}
                className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 hover:bg-slate-50 dark:hover:bg-[#232D3F] transition-all flex flex-col items-center justify-center text-center group active:scale-[0.98]"
              >
                <div className={`p-3 rounded-xl mb-2 group-hover:scale-110 transition-transform ${action.color}`}>
                  <Icon size={22} />
                </div>
                <span className="text-xs font-semibold text-text dark:text-[#F1F5F9] truncate w-full">
                  {action.title}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Today Schedule Section */}
      <section aria-label="Расписание на сегодня">
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-textMuted dark:text-[#8E98A8] uppercase tracking-wider">
              Расписание на сегодня
            </h2>
            <button
              onClick={() => navigate('/schedule')}
              className="text-xs font-semibold text-primary dark:text-[#4E80EE] hover:underline"
            >
              Всё расписание →
            </button>
          </div>

          {isScheduleLoading ? (
            <div className="bg-surface dark:bg-[#1C2433] p-8 rounded-xl border border-border/40 dark:border-[#283245]/60 flex flex-col items-center justify-center text-center">
              <Icons.Loader2 size={24} className="animate-spin text-primary dark:text-[#4E80EE] mb-2" />
              <p className="text-xs text-textMuted dark:text-[#8E98A8]">Загрузка расписания...</p>
            </div>
          ) : scheduleToday.length === 0 ? (
            <div className="bg-surface dark:bg-[#1C2433] p-8 rounded-xl border border-border/40 dark:border-[#283245]/60 text-center">
              <Icons.Smile size={32} className="mx-auto text-textMuted dark:text-[#8E98A8] mb-2 opacity-60" />
              <h3 className="font-semibold text-text dark:text-[#F1F5F9] text-sm">Пар нет</h3>
              <p className="text-xs text-textMuted dark:text-[#8E98A8] mt-0.5">Сегодня учебных занятий не запланировано</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {scheduleToday.map((lesson, idx) => {
                const timeStr = formatLessonTime(lesson);
                const topic = getLessonTopic(lesson, todayISO, progressData);
                const room = lesson.room || lesson.auditory || lesson.classroom;
                const teacher = lesson.teacher || lesson.lecturer || lesson.professors?.[0];

                return (
                  <div
                    key={idx}
                    className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 hover:bg-slate-50 dark:hover:bg-[#232D3F] transition-colors"
                  >
                    {/* Header: Time, Type, Corps, and Room */}
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {timeStr && (
                          <span className="px-2 py-0.5 rounded-md bg-primary/10 dark:bg-[#4E80EE]/10 text-primary dark:text-[#4E80EE] font-bold text-xs">
                            {timeStr}
                          </span>
                        )}
                        {lesson.type && (
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-bg dark:bg-[#12151B] border border-border/40 dark:border-[#283245]/60 text-textMuted dark:text-[#8E98A8]">
                            {lesson.type}
                          </span>
                        )}
                        {lesson.corps && (
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-bg dark:bg-[#12151B] border border-border/40 dark:border-[#283245]/60 text-textMuted dark:text-[#8E98A8]">
                            {lesson.corps}
                          </span>
                        )}
                      </div>
                      {room && (
                        <span className="text-xs font-semibold px-2 py-0.5 bg-bg dark:bg-[#12151B] border border-border/40 dark:border-[#283245]/60 rounded-md text-textMuted dark:text-[#8E98A8] shrink-0">
                          ауд. {room}
                        </span>
                      )}
                    </div>

                    {/* Discipline Name */}
                    <h4 className="font-semibold text-text dark:text-[#F1F5F9] text-sm sm:text-base leading-snug break-words">
                      {lesson.name || lesson.discipline || lesson.subject || "Учебное занятие"}
                    </h4>

                    {/* Seminar Lesson Topic */}
                    {topic && (
                      <div className="mt-2 text-xs text-textMuted dark:text-[#8E98A8] flex items-start gap-1.5 bg-bg/50 dark:bg-[#12151B]/60 p-2 rounded-lg border border-border/40 dark:border-[#283245]/60 leading-relaxed">
                        <Icons.BookOpen size={14} className="text-primary dark:text-[#4E80EE] shrink-0 mt-0.5" />
                        <span className="text-text dark:text-[#E2E8F0] break-words">
                          <span className="font-semibold text-textMuted dark:text-[#8E98A8]">Тема: </span>
                          {topic}
                        </span>
                      </div>
                    )}

                    {/* Teacher */}
                    {teacher && (
                      <div className="flex items-center gap-1.5 mt-2 text-xs text-textMuted dark:text-[#8E98A8]">
                        <Icons.User size={13} className="shrink-0" />
                        <span className="truncate">{teacher}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

            {/* Footer Support & Source Code Links */}
      <footer aria-label="Ссылки и поддержка" className="pt-2 pb-6 flex items-center justify-center gap-3">
        <button
          onClick={() => handleOpenLink('https://t.me/DarkMSAL_supportbot')}
          className="px-4 py-2.5 rounded-xl bg-surface dark:bg-[#1C2433] hover:bg-slate-100 dark:hover:bg-[#232D3F] border border-border/40 dark:border-[#283245]/60 text-xs font-semibold text-textMuted dark:text-[#8E98A8] hover:text-primary dark:hover:text-[#4E80EE] flex items-center space-x-2 transition-all active:scale-[0.98] shadow-sm"
        >
          <Icons.Send size={14} className="text-[#2AABEE]" />
          <span>Поддержка</span>
        </button>

        <button
          onClick={() => handleOpenLink('https://github.com/manlitodubonzj75-cloud/DarkLK')}
          className="px-4 py-2.5 rounded-xl bg-surface dark:bg-[#1C2433] hover:bg-slate-100 dark:hover:bg-[#232D3F] border border-border/40 dark:border-[#283245]/60 text-xs font-semibold text-textMuted dark:text-[#8E98A8] hover:text-dark dark:hover:text-white flex items-center space-x-2 transition-all active:scale-[0.98] shadow-sm"
        >
          <Icons.Code2 size={14} />
          <span>Исходники</span>
        </button>
      </footer>
    </div>
  );
};

export default DashboardPage;
