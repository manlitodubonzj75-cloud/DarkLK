import React, { useEffect } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { LoginPage } from '../pages/Login/LoginPage';
import { DashboardPage } from '../pages/Dashboard/DashboardPage';
import { SchedulePage } from '../pages/Schedule/SchedulePage';
import { GradesPage } from '../pages/Grades/GradesPage';
import { RecordbookPage } from '../pages/Recordbook/RecordbookPage';
import { ConsultationsPage } from '../pages/Consultations/ConsultationsPage';
import { MailPage } from '../pages/Mail/MailPage';
import { SettingsPage } from '../pages/Settings/SettingsPage';
import { MissedLessonsPage } from '../pages/MissedLessons/MissedLessonsPage';
import { NotFoundPage } from '../pages/NotFound/NotFoundPage';
import { LoadingSpinner } from '../components/common/LoadingSpinner';

const ProtectedRoute = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  const isMailDomain = typeof window !== 'undefined' && window.location.hostname.includes('mail.msal.ru');

  if (isLoading && !isMailDomain) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-bg">
        <LoadingSpinner size={12} text="Авторизация в системе..." />
      </div>
    );
  }

  if (!isAuthenticated && !isMailDomain) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return children;
};

const MailRoute = () => {
  useEffect(() => {
    if (typeof window !== 'undefined' && window.__DARKMSAL_USERSCRIPT__ && window.location.hostname.includes('lk.msal.ru')) {
      window.location.href = 'https://mail.msal.ru/owa/#/mail';
    }
  }, []);

  return <MailPage />;
};

const UserscriptCrossDomainSync = () => {
  const location = useLocation();

  useEffect(() => {
    if (typeof window !== 'undefined' && window.__DARKMSAL_USERSCRIPT__ && window.location.hostname.includes('mail.msal.ru')) {
      const p = location.pathname;
      if (p !== '/mail' && p !== '/settings') {
        const cleanPath = p.startsWith('/') ? p : `/${p}`;
        window.location.href = `https://lk.msal.ru/#${cleanPath}`;
      }
    }
  }, [location.pathname]);

  return null;
};

export const AppRouter = () => {
  const { isAuthenticated, isLoading, isCollege } = useAuth();

  return (
    <>
      <UserscriptCrossDomainSync />
      <Routes>
        {/* Public Route */}
        <Route
          path="/login"
          element={
            !isLoading && isAuthenticated ? <Navigate to="/" replace /> : <LoginPage />
          }
        />

        {/* Protected Routes inside AppShell */}
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <AppShell />
            </ProtectedRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="schedule" element={<SchedulePage />} />
          <Route path="grades" element={<GradesPage />} />
          <Route path="recordbook" element={<RecordbookPage />} />
          <Route path="mail" element={<MailRoute />} />
          <Route
            path="consultations"
            element={isCollege ? <Navigate to="/" replace /> : <ConsultationsPage />}
          />
          <Route path="missed" element={<MissedLessonsPage />} />
          <Route path="attendance" element={<Navigate to="/missed" replace />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </>
  );
};
