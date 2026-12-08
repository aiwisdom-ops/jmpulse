import { ReactNode, useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api/client';
import { applyTheme, getTheme, NavItem, useAuth, useMe } from '../auth';
import { initials } from '../lib/format';
import { BrandMark, FieldError, Icon, Modal, PasswordInput, useToast } from './ui';

const ROLE_LABEL = { agent: 'Agent', team_leader: 'Team Leader', admin: 'Administrator' } as const;

export function useAssignedWork() {
  const me = useMe();
  return useQuery({ queryKey: ['assigned-work'], queryFn: () => get('/me/assigned-work'), enabled: me.role !== 'admin',
    refetchInterval: 60_000 });
}

function Sidebar({ mobileOpen, closeMobile }: { mobileOpen: boolean; closeMobile: () => void }) {
  const me = useMe();
  const { setPref, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const work = useAssignedWork();
  const badge = me.role === 'admin' ? 0 : (work.data?.newCount || 0);
  const groups = useQuery({ queryKey: ['groups', 'pending-count'], queryFn: () => get('/groups/pending-count'), enabled: me.role === 'admin',
    refetchInterval: 60_000 });
  const pendingGroups = groups.data?.pending || 0;
  const [collapsed, setCollapsed] = useState(() => {
    const p = me.preferences.sidebarCollapsed;
    return p ? p === 'true' : window.innerWidth < 900;
  });
  const [cpOpen, setCpOpen] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const footerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!userMenu) return;
    const onDown = (e: MouseEvent) => { if (!footerRef.current?.contains(e.target as Node)) setUserMenu(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setUserMenu(false); };
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [userMenu]);
  const groupOpen = (g: NavItem) => {
    const active = g.children!.some(c => loc.pathname.startsWith(c.to!));
    const stored = me.preferences['navGroup.' + g.id];
    return active || stored === undefined || stored === 'true';
  };
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(me.nav.filter(n => n.children).map(g => [g.id!, groupOpen(g)])));
  const toggleCollapsed = () => { const v = !collapsed; setCollapsed(v); setPref('sidebarCollapsed', String(v)); };

  const link = (l: NavItem, sub = false) => (
    <NavLink key={l.to} to={l.to!} title={l.label} onClick={closeMobile}
      className={({ isActive }) => 'sidebar-link' + (sub ? ' sidebar-sublink' : '') + (isActive ? ' active' : '')}>
      <Icon name={l.icon} /><span className="sidebar-link-label">{l.label}</span>
      {l.badge === 'assignments' && badge > 0 && <span className="nav-badge" title={`${badge} new work assignment${badge > 1 ? 's' : ''}`}>{badge}</span>}
      {l.badge === 'groups' && pendingGroups > 0 && <span className="nav-badge" title={`${pendingGroups} group${pendingGroups > 1 ? 's' : ''} to review`}>{pendingGroups}</span>}
    </NavLink>
  );

  return (
    <>
      <nav id="pulse-nav" className={(collapsed ? 'collapsed' : '') + (mobileOpen ? ' mobile-open' : '')} aria-label="Main">
        <div className="sidebar-header">
          <a className="nav-brand" href={me.home} onClick={e => { e.preventDefault(); nav(me.home); }}>
            <span className="nav-brand-mark"><BrandMark /></span>
            <span className="nav-brand-text"><small>Benefits</small><strong>PULSE</strong></span>
          </a>
        </div>
        <div className="sidebar-links">
          {me.nav.map(l => l.children ? (
            <div key={l.id} className={'sidebar-group' + (openGroups[l.id!] ? ' open' : '')}>
              <button type="button" title={l.label} aria-expanded={!!openGroups[l.id!]}
                className={'sidebar-link sidebar-group-header' + (l.children.some(c => loc.pathname.startsWith(c.to!)) ? ' active' : '')}
                onClick={() => {
                  if (collapsed && window.innerWidth > 768) { setCollapsed(false); setPref('sidebarCollapsed', 'false'); return; }
                  const v = !openGroups[l.id!];
                  setOpenGroups({ ...openGroups, [l.id!]: v });
                  setPref('navGroup.' + l.id, String(v));
                }}>
                <Icon name={l.icon} /><span className="sidebar-link-label">{l.label}</span>
                <span className="sidebar-group-chevron"><Icon name="chevrondown" /></span>
              </button>
              <div className="sidebar-group-children">{l.children.map(c => link(c, true))}</div>
            </div>
          ) : link(l))}
        </div>
        <button className="sidebar-toggle" onClick={toggleCollapsed} title={(collapsed ? 'Expand' : 'Collapse') + ' sidebar'}>
          <Icon name="chevron" /><span className="sidebar-toggle-label">Collapse</span>
        </button>
        <div className="sidebar-footer" ref={footerRef}>
          <button type="button" className={'sidebar-user' + (userMenu ? ' open' : '')} aria-expanded={userMenu} aria-controls="sidebar-user-menu"
            title={`${me.user.name} — ${ROLE_LABEL[me.role]}`} onClick={() => setUserMenu(!userMenu)}>
            <div className="nav-avatar">{initials(me.user.name)}</div>
            <div className="sidebar-user-meta"><strong>{me.user.name}</strong><span>{ROLE_LABEL[me.role]}</span></div>
            <span className="sidebar-user-caret"><Icon name="chevrondown" /></span>
          </button>
          {userMenu && <div className="sidebar-user-menu" id="sidebar-user-menu">
            <button type="button" className="nav-logout" title="Change password" onClick={() => { setUserMenu(false); closeMobile(); setCpOpen(true); }}>
              <Icon name="key" /><span className="nav-logout-label">Change password</span>
            </button>
            <button type="button" className="nav-logout" title="Sign out" onClick={() => { setUserMenu(false); logout().then(() => nav('/login')); }}>
              <Icon name="logout" /><span className="nav-logout-label">Sign out</span>
            </button>
          </div>}
        </div>
      </nav>
      <div className={'sidebar-backdrop' + (mobileOpen ? ' show' : '')} onClick={closeMobile} />
      <ChangePasswordModal open={cpOpen} onClose={() => setCpOpen(false)} />
    </>
  );
}

export function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const [f, setF] = useState({ cur: '', next: '', confirm: '' });
  const [err, setErr] = useState('');
  useEffect(() => { if (open) { setF({ cur: '', next: '', confirm: '' }); setErr(''); } }, [open]);
  const save = async () => {
    try {
      await post('/auth/change-password', { currentPassword: f.cur, newPassword: f.next, confirmPassword: f.confirm });
      await refresh(); onClose(); toast('Password updated');
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal open={open} title="Change Password" onClose={onClose} maxWidth={420}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Update Password</button></>}>
      <ChangePasswordFields f={f} setF={setF} intro={me.mustChangePassword
        ? 'You are signed in with a password your administrator set. Choose a new password only you know.'
        : 'Enter your current password, then choose a new one.'} />
      <FieldError msg={err} />
    </Modal>
  );
}

export function ChangePasswordFields({ f, setF, intro }: { f: { cur: string; next: string; confirm: string }; setF: (v: any) => void; intro: string }) {
  return (
    <>
      <p className="sub">{intro}</p>
      <div className="field-group"><label htmlFor="cp-current">Current Password</label>
        <PasswordInput id="cp-current" autoComplete="current-password" value={f.cur} onChange={e => setF({ ...f, cur: e.target.value })} /></div>
      <div className="field-group"><label htmlFor="cp-new">New Password</label>
        <PasswordInput id="cp-new" autoComplete="new-password" value={f.next} onChange={e => setF({ ...f, next: e.target.value })} />
        <span className="hint">At least 8 characters, with a letter and a number.</span></div>
      <div className="field-group"><label htmlFor="cp-confirm">Confirm New Password</label>
        <PasswordInput id="cp-confirm" autoComplete="new-password" value={f.confirm} onChange={e => setF({ ...f, confirm: e.target.value })} /></div>
    </>
  );
}

/** Opt-in browser reminders while PULSE is open (§6). Server decides what to send, once per trigger. */
function useReminders() {
  const [perm, setPerm] = useState<string>(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  useEffect(() => {
    if (perm !== 'granted') return;
    const run = async () => {
      try {
        const { items } = await get('/notifications');
        const fresh = items.filter((n: any) => !n.read);
        fresh.forEach((n: any) => {
          const note = new Notification(n.title, { body: n.body || '', tag: n.id });
          note.onclick = () => { window.focus(); if (n.url) window.location.href = n.url; };
        });
        if (fresh.length) await post('/notifications/read', { ids: fresh.map((n: any) => n.id) });
      } catch { /* offline: try next time */ }
    };
    run();
    const t = window.setInterval(run, 5 * 60_000);
    return () => window.clearInterval(t);
  }, [perm]);
  const enable = async () => { if ('Notification' in window) setPerm(await Notification.requestPermission()); };
  return { perm, enable };
}

function Topbar({ title, openMobile }: { title: string; openMobile: () => void }) {
  const { setPref } = useAuth();
  const [theme, setThemeState] = useState(getTheme());
  const { perm, enable } = useReminders();
  return (
    <header id="pulse-topbar">
      <div className="topbar-left">
        <button className="topbar-menu-btn" onClick={openMobile} title="Open menu" aria-label="Open menu"><Icon name="menu" /></button>
        <div className="topbar-crumb">{title}</div>
      </div>
      <div className="topbar-right">
        {perm !== 'unsupported' && (
          <button className="theme-toggle" onClick={() => perm === 'default' && enable()}
            title={{ granted: "Reminders are on. Turn them off in your browser's site settings.", denied: "Reminders are blocked in your browser's site settings." }[perm] || 'Get reminders for assigned work and scheduling alerts'}>
            <Icon name="bell" /><span className="theme-toggle-label">{{ granted: 'Reminders on', denied: 'Reminders blocked' }[perm] || 'Turn on reminders'}</span>
          </button>
        )}
        <button className="theme-toggle" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          onClick={() => { const n = theme === 'dark' ? 'light' : 'dark'; applyTheme(n); setThemeState(n); setPref('theme', n); }}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          <span className="theme-toggle-label">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>
      </div>
    </header>
  );
}

export function Shell({ title, children, pageStyle }: { title: string; children: ReactNode; pageStyle?: React.CSSProperties }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const loc = useLocation();
  const qc = useQueryClient();
  useEffect(() => { document.title = title + ' — PULSE'; }, [title]);
  useEffect(() => {
    const onResize = () => { if (window.innerWidth > 768) setMobileOpen(false); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => { qc.invalidateQueries({ queryKey: ['assigned-work'] }); }, [loc.pathname, qc]);
  useEffect(() => { document.body.classList.add('has-sidebar'); return () => document.body.classList.remove('has-sidebar'); }, []);
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <Sidebar mobileOpen={mobileOpen} closeMobile={() => setMobileOpen(false)} />
      <div id="pulse-content">
        <Topbar title={title} openMobile={() => setMobileOpen(true)} />
        <main className="page" id="main" style={pageStyle}>{children}</main>
      </div>
    </>
  );
}
