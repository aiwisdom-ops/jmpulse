import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, get, post, put, setUnauthenticatedHandler } from './api/client';

export type NavItem = { to?: string; id?: string; label: string; icon: string; badge?: string; children?: NavItem[] };
export type Me = {
  user: { id: string; name: string; email: string; role: 'agent' | 'team_leader' | 'admin'; teamId: string | null;
    teamName: string | null; regionIds: string[]; regionName: string | null };
  role: 'agent' | 'team_leader' | 'admin';
  team: { id: string; name: string; regionIds: string[]; regionName: string | null } | null;
  passwordStatus: 'default' | 'temporary' | 'changed';
  mustChangePassword: boolean;
  home: string;
  nav: NavItem[];
  preferences: Record<string, string>;
  today: string;
  week: { number: number; label: string; start: string };
};

type Ctx = {
  me: Me | null; loading: boolean;
  refresh: () => Promise<void>;
  login: (email: string, password: string, remember?: boolean) => Promise<Me>;
  logout: () => Promise<void>;
  setPref: (key: string, value: string) => void;
};
const AuthCtx = createContext<Ctx>(null as unknown as Ctx);

export function getTheme(): 'light' | 'dark' {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}
export function applyTheme(t: 'light' | 'dark') {
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  try { localStorage.setItem('pulse_theme', t); } catch { /* storage unavailable */ }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const adopt = (m: Me) => {
    setMe(m);
    const t = m.preferences?.theme;
    if (t === 'light' || t === 'dark') applyTheme(t);   // REQ-UI-01: remembered per user
  };
  const refresh = useCallback(async () => {
    try { adopt(await get<Me>('/auth/me')); }
    catch (e) { if (e instanceof ApiError && e.status === 401) setMe(null); else throw e; }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { setUnauthenticatedHandler(() => setMe(null)); refresh(); }, [refresh]);

  const login = async (email: string, password: string, remember = false) => {
    const m = await post<Me>('/auth/login', { email, password, remember });
    adopt(m);
    return m;
  };
  const logout = async () => {
    try { await post('/auth/logout'); } finally {
      setMe(null);
      try { sessionStorage.removeItem('pulse_pw_banner_dismissed'); } catch { /* ignore */ }
    }
  };
  const setPref = (key: string, value: string) => {
    setMe(m => (m ? { ...m, preferences: { ...m.preferences, [key]: value } } : m));
    if (me && !me.mustChangePassword) put(`/me/preferences/${key}`, { value }).catch(() => {});
  };
  return <AuthCtx.Provider value={{ me, loading, refresh, login, logout, setPref }}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
export function useMe(): Me {
  const { me } = useAuth();
  if (!me) throw new Error('Not signed in');
  return me;
}
