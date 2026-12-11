import { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { Loading } from './components/ui';
import Login from './pages/Login';
import ForceChangePassword from './pages/ForceChangePassword';
import AgentDashboard from './pages/AgentDashboard';
import ManagementDashboard from './pages/ManagementDashboard';
import LogActivity from './pages/LogActivity';
import MyLocations from './pages/MyLocations';
import MyActivity from './pages/MyActivity';
import CalendarPage from './pages/Calendar';
import ApBreakdown from './pages/ApBreakdown';
import Accounts from './pages/admin/Accounts';
import Locations from './pages/admin/Locations';
import Assignment from './pages/admin/Assignment';
import DataImport from './pages/admin/DataImport';
import Agents from './pages/admin/Agents';
import Teams from './pages/admin/Teams';
import Regions from './pages/admin/Regions';
import Config from './pages/admin/Config';
import Carriers from './pages/admin/Carriers';
import Reports from './pages/admin/Reports';
import ActivityLogs from './pages/admin/ActivityLogs';
import Groups from './pages/admin/Groups';

type Role = 'agent' | 'team_leader' | 'admin';

function Guard({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (me.mustChangePassword) return <ForceChangePassword />;   // REQ-AUTH-07
  if (roles && !roles.includes(me.role)) return <Navigate to={me.home} replace />;
  return <>{children}</>;
}

const FIELD: Role[] = ['agent', 'team_leader'];
const ADMIN: Role[] = ['admin'];

export default function App() {
  const { me } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/dashboard" element={<Guard roles={FIELD}><AgentDashboard /></Guard>} />
      <Route path="/management" element={<Guard roles={['admin', 'team_leader']}><ManagementDashboard /></Guard>} />
      <Route path="/log-activity" element={<Guard roles={[...FIELD, 'admin']}><LogActivity /></Guard>} />
      <Route path="/my-locations" element={<Guard roles={FIELD}><MyLocations /></Guard>} />
      <Route path="/my-activity" element={<Guard roles={FIELD}><MyActivity /></Guard>} />
      <Route path="/my-activity/:id/edit" element={<Guard roles={[...FIELD, 'admin']}><LogActivity key="edit" /></Guard>} />
      <Route path="/ap-breakdown" element={<Guard roles={[...FIELD, 'admin']}><ApBreakdown /></Guard>} />
      <Route path="/calendar" element={<Guard><CalendarPage /></Guard>} />
      <Route path="/admin/activity-logs" element={<Guard roles={ADMIN}><ActivityLogs /></Guard>} />
      <Route path="/admin/accounts" element={<Guard roles={ADMIN}><Accounts /></Guard>} />
      <Route path="/admin/locations" element={<Guard roles={ADMIN}><Locations /></Guard>} />
      <Route path="/admin/assignment" element={<Guard roles={ADMIN}><Assignment /></Guard>} />
      <Route path="/admin/groups" element={<Guard roles={ADMIN}><Groups /></Guard>} />
      <Route path="/admin/import" element={<Guard roles={ADMIN}><DataImport /></Guard>} />
      <Route path="/admin/agents" element={<Guard roles={ADMIN}><Agents /></Guard>} />
      <Route path="/admin/teams" element={<Guard roles={ADMIN}><Teams /></Guard>} />
      <Route path="/admin/regions" element={<Guard roles={ADMIN}><Regions /></Guard>} />
      <Route path="/admin/carriers" element={<Guard roles={ADMIN}><Carriers /></Guard>} />
      <Route path="/admin/config" element={<Guard roles={ADMIN}><Config /></Guard>} />
      <Route path="/reports" element={<Guard roles={ADMIN}><Reports /></Guard>} />
      <Route path="*" element={<Navigate to={me ? me.home : '/login'} replace />} />
    </Routes>
  );
}
