import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Alert } from '@mui/material';
import { useAuth } from './auth/AuthContext.jsx';
import { AppShell } from './components/AppShell.jsx';
import { LoadingState } from './components/LoadingState.jsx';

const LoginPage = lazy(() =>
  import('./pages/LoginPage.jsx').then((module) => ({ default: module.LoginPage }))
);
const HomePage = lazy(() =>
  import('./pages/HomePage.jsx').then((module) => ({ default: module.HomePage }))
);
const PlantPage = lazy(() =>
  import('./pages/PlantPages.jsx').then((module) => ({ default: module.PlantPage }))
);
const DevicePage = lazy(() =>
  import('./pages/PlantPages.jsx').then((module) => ({ default: module.DevicePage }))
);
const TrendsPage = lazy(() =>
  import('./pages/TrendsPage.jsx').then((module) => ({ default: module.TrendsPage }))
);
const CurrentAlertsPage = lazy(() =>
  import('./pages/AlertsPage.jsx').then((module) => ({ default: module.CurrentAlertsPage }))
);
const AlertRecordsPage = lazy(() =>
  import('./pages/AlertsPage.jsx').then((module) => ({ default: module.AlertRecordsPage }))
);
const ReportPage = lazy(() =>
  import('./pages/ReportPage.jsx').then((module) => ({ default: module.ReportPage }))
);
const DetailedPlantViewPage = lazy(() =>
  import('./pages/DetailedPlantViewPage.jsx').then((module) => ({
    default: module.DetailedPlantViewPage
  }))
);

function ProtectedRoutes() {
  const { profile, loading } = useAuth();
  if (loading) return <LoadingState />;
  if (!profile) return <Navigate to="/login" replace />;
  return <AppShell />;
}

function PublicLogin() {
  const { profile, loading } = useAuth();
  if (loading) return <LoadingState />;
  if (profile) return <Navigate to="/" replace />;
  return <LoginPage />;
}

function NotFound() {
  return <Alert severity="warning">The requested page was not found.</Alert>;
}

export function App() {
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route path="/login" element={<PublicLogin />} />
        <Route element={<ProtectedRoutes />}>
          <Route index element={<HomePage />} />
          <Route path="plants/:plantName" element={<PlantPage />} />
          <Route path="plants/:plantName/devices/:deviceName" element={<DevicePage />} />
          <Route path="detailed-plant-view" element={<DetailedPlantViewPage />} />
          <Route path="trends" element={<TrendsPage />} />
          <Route path="alerts" element={<CurrentAlertsPage />} />
          <Route path="alert-records" element={<AlertRecordsPage />} />
          <Route path="reports" element={<ReportPage />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
