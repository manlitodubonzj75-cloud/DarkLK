import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import * as Icons from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { lkService, cacheService, formatDisplayDate, parseLessonDate } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';

function getMonthKey(date) {
  if (!date) return 'unknown';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getMonthTitle(date) {
  if (!date) return 'Без точной даты';
  const name = date.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function formatDayOfWeek(date) {
  if (!date) return '';
  return date.toLocaleDateString('ru-RU', { weekday: 'short' });
}

export const MissedLessonsPage = () => {
  const { user, isCollege } = useAuth();
  const navigate = useNavigate();

  const [selectedMonth, setSelectedMonth] = useState('all');
  const [isLoading, setIsLoading] = useState(false);

  const getCachedStats = useCallback(() => {
    const cachedStudentInfo = cacheService.get('student_info');
    const cachedProgress = cacheService.get('progress_with_lessons_latest');

    const officialPasses = (cachedStudentInfo?.passes !== undefined && cachedStudentInfo?.passes !== null && !isNaN(Number(cachedStudentInfo.passes)))
      ? Number(cachedStudentInfo.passes)
      : (user?.passes !== undefined && user?.passes !== null && !isNaN(Number(user.passes)) ? Number(user.passes) : cachedProgress?.officialPasses);

    const passesVal = officialPasses !== undefined && officialPasses !== null
      ? Number(officialPasses)
      : (cachedProgress?.passes ?? 0);

    const missedLessons = Array.isArray(cachedProgress?.missedLessons) ? cachedProgress.missedLessons : [];

    return {
      passes: passesVal,
      missedLessons
    };
  }, [user]);

  const [stats, setStats] = useState(() => getCachedStats());

  const refreshData = useCallback(async (forceRefresh = false) => {
    setIsLoading(true);
    try {
      const data = await lkService.getProgressWithLessons(user, { forceRefresh });
      if (data) {
        setStats(getCachedStats());
      }
    } catch (err) {
      console.warn('[MissedLessonsPage] Failed to fetch:', err);
    } finally {
      setIsLoading(false);
    }
  }, [user, getCachedStats]);

  useEffect(() => {
    if (!stats.missedLessons.length) {
      refreshData(false);
    }

    const handleProgressUpdate = () => {
      setStats(getCachedStats());
    };
    window.addEventListener('msal-progress-updated', handleProgressUpdate);
    return () => window.removeEventListener('msal-progress-updated', handleProgressUpdate);
  }, [refreshData, getCachedStats, stats.missedLessons.length]);

  const displayedCount = Number(stats.passes ?? 0);

  // Align displayed lessons strictly with displayed passes count
  const displayedLessons = useMemo(() => {
    const raw = Array.isArray(stats.missedLessons) ? stats.missedLessons : [];
    if (displayedCount === 0) return [];
    if (raw.length <= displayedCount) return raw;
    const explicit = raw.filter((m) => m.isExplicit);
    if (explicit.length === displayedCount) return explicit;
    if (explicit.length > displayedCount) return explicit.slice(0, displayedCount);
    return raw.slice(0, displayedCount);
  }, [stats.missedLessons, displayedCount]);

  // Group missed lessons by month
  const { monthGroups, availableMonths } = useMemo(() => {
    const groups = new Map();

    displayedLessons.forEach((item) => {
      const d = parseLessonDate(item.date);

      let key = 'unknown';
      let title = 'Без точной даты';
      let timestamp = 0;

      if (d) {
        key = getMonthKey(d);
        title = getMonthTitle(d);
        timestamp = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
      }

      if (!groups.has(key)) {
        groups.set(key, {
          key,
          title,
          timestamp,
          lessons: [],
          count: 0
        });
      }

      const g = groups.get(key);
      g.lessons.push({ ...item, parsedDate: d });
      g.count += 1;
    });

    const sortedGroups = Array.from(groups.values()).sort((a, b) => b.timestamp - a.timestamp);

    sortedGroups.forEach((g) => {
      g.lessons.sort((a, b) => {
        if (!a.parsedDate) return 1;
        if (!b.parsedDate) return -1;
        return b.parsedDate.getTime() - a.parsedDate.getTime();
      });
    });

    const months = sortedGroups.map((g) => ({ key: g.key, title: g.title, count: g.count }));

    return {
      monthGroups: sortedGroups,
      availableMonths: months
    };
  }, [displayedLessons]);

  const filteredGroups = selectedMonth === 'all'
    ? monthGroups
    : monthGroups.filter((g) => g.key === selectedMonth);

  const formatPassesWord = (num) => {
    const n = Math.abs(num) % 100;
    const n1 = n % 10;
    if (isCollege) {
      if (n > 10 && n < 20) return 'пар';
      if (n1 > 1 && n1 < 5) return 'пары';
      if (n1 === 1) return 'пара';
      return 'пар';
    }
    if (n > 10 && n < 20) return 'пропусков';
    if (n1 > 1 && n1 < 5) return 'пропуска';
    if (n1 === 1) return 'пропуск';
    return 'пропусков';
  };

  return (
    <div className="space-y-4 pb-8 w-full min-w-0 animate-in fade-in duration-150">
      {/* Top Header Row with Back Button */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center space-x-3 min-w-0">
          <button
            onClick={() => navigate(-1)}
            className="w-10 h-10 rounded-xl bg-card border border-border dark:border-[#2B3242] text-dark dark:text-white flex items-center justify-center hover:bg-bg dark:hover:bg-[#232D3F] transition-colors shrink-0 shadow-sm cursor-pointer"
            title="Назад"
          >
            <Icons.ArrowLeft size={18} />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl sm:text-2xl font-black text-dark dark:text-white tracking-wide truncate">
                Пропущенные занятия
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-500/10 text-rose-500 border border-rose-500/20 shrink-0">
                {displayedCount} {formatPassesWord(displayedCount)}
              </span>
            </div>
            <p className="text-xs text-textMuted dark:text-[#8E98A8] truncate mt-0.5">
              Журнал посещаемости за семестр
            </p>
          </div>
        </div>

        <button
          onClick={() => refreshData(true)}
          disabled={isLoading}
          className="h-10 px-3.5 rounded-xl bg-card border border-border dark:border-[#2B3242] text-xs font-bold text-dark dark:text-white hover:bg-bg dark:hover:bg-[#232D3F] transition-colors flex items-center space-x-1.5 shrink-0 shadow-sm cursor-pointer"
          title="Обновить"
        >
          <Icons.RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
          <span className="hidden sm:inline">Обновить</span>
        </button>
      </div>

      {/* Month Filter Tabs */}
      {availableMonths.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 pt-1 no-scrollbar">
          <button
            onClick={() => setSelectedMonth('all')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
              selectedMonth === 'all'
                ? 'bg-primary dark:bg-[#4E80EE] text-white shadow-xs'
                : 'bg-surface dark:bg-[#1C2433] text-textMuted dark:text-[#8E98A8] hover:text-text border border-border/40 dark:border-[#283245]'
            }`}
          >
            Все месяцы ({displayedLessons.length})
          </button>
          {availableMonths.map((m) => (
            <button
              key={m.key}
              onClick={() => setSelectedMonth(m.key)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                selectedMonth === m.key
                  ? 'bg-primary dark:bg-[#4E80EE] text-white shadow-xs'
                  : 'bg-surface dark:bg-[#1C2433] text-textMuted dark:text-[#8E98A8] hover:text-text border border-border/40 dark:border-[#283245]'
              }`}
            >
              {m.title} ({m.count})
            </button>
          ))}
        </div>
      )}

      {/* Missed Lessons List */}
      {isLoading && displayedLessons.length === 0 ? (
        <div className="bg-surface dark:bg-[#1C2433] p-12 rounded-2xl border border-border/40 dark:border-[#283245]/60 text-center">
          <LoadingSpinner size={10} text="Загрузка журнала пропусков..." />
        </div>
      ) : filteredGroups.length > 0 ? (
        <div className="space-y-5">
          {filteredGroups.map((group) => (
            <div key={group.key} className="space-y-2.5">
              {/* Group Header */}
              <div className="flex items-center justify-between px-1">
                <div className="flex items-center space-x-2">
                  <Icons.Calendar size={15} className="text-secondary dark:text-[#38BDF8]" />
                  <span className="font-bold text-xs uppercase tracking-wider text-text dark:text-[#F1F5F9]">
                    {group.title}
                  </span>
                </div>
                <span className="text-[11px] font-bold text-rose-500 bg-rose-500/10 px-2 py-0.5 rounded-full">
                  {group.count} {formatPassesWord(group.count)}
                </span>
              </div>

              {/* Group Lessons */}
              <div className="space-y-2">
                {group.lessons.map((item, idx) => {
                  const dateDisplay = item.parsedDate
                    ? `${formatDisplayDate(item.date)} (${formatDayOfWeek(item.parsedDate)})`
                    : (formatDisplayDate(item.date) || item.date || 'Дата не указана');

                  return (
                    <div
                      key={idx}
                      className="bg-surface dark:bg-[#1C2433] p-4 rounded-xl border border-border/40 dark:border-[#283245]/60 hover:bg-slate-50 dark:hover:bg-[#232D3F] transition-colors flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="font-bold text-sm sm:text-base text-text dark:text-[#F1F5F9] leading-snug break-words">
                          {item.discipline || item.name || 'Учебное занятие'}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-textMuted dark:text-[#8E98A8] text-[11px]">
                          <span className="font-semibold text-rose-500 dark:text-rose-400">
                            {dateDisplay}
                          </span>
                          {item.theme && item.theme !== 'Занятие' && (
                            <span className="break-words">
                              • Тема: {item.theme}
                            </span>
                          )}
                          {item.type && (
                            <span>• {item.type}</span>
                          )}
                        </div>

                        {item.teacher && (
                          <div className="text-[11px] text-textMuted dark:text-[#8E98A8] flex items-center space-x-1 pt-0.5">
                            <Icons.User size={12} className="shrink-0" />
                            <span className="truncate">{item.teacher}</span>
                          </div>
                        )}

                        {item.subgroup ? (
                          <div className="pt-0.5">
                            <span className="px-2 py-0.5 rounded bg-bg dark:bg-[#12151B] border border-border/30 dark:border-[#283245]/40 text-[10px] font-semibold text-textMuted">
                              {item.subgroup} подгруппа
                            </span>
                          </div>
                        ) : null}
                      </div>

                      <span className="px-2.5 py-1 rounded-full bg-rose-500/10 text-rose-500 font-bold text-xs shrink-0">
                        Пропуск
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-surface dark:bg-[#1C2433] p-12 rounded-2xl border border-border/40 dark:border-[#283245]/60 text-center space-y-2">
          <Icons.CheckCircle size={40} className="mx-auto text-secondary dark:text-emerald-400 opacity-90 mb-2" />
          <h3 className="font-bold text-base text-text dark:text-[#F1F5F9]">
            Пропусков не обнаружено
          </h3>
          <p className="text-xs text-textMuted dark:text-[#8E98A8] max-w-sm mx-auto leading-relaxed">
            В журнале посещаемости за этот семестр нет отметок об отсутствии на занятиях.
          </p>
        </div>
      )}
    </div>
  );
};

export default MissedLessonsPage;
