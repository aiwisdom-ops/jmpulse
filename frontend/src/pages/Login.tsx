import { FormEvent, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { applyTheme, getTheme, useAuth } from '../auth';
import { Icon, PasswordInput } from '../components/ui';

const FEATURES: [string, string, string][] = [
  ['clock', 'Log employee meetings in seconds', 'Quick capture built for on-site enrollment days.'],
  ['trend', 'See your production live', 'Your numbers update the moment a meeting is logged.'],
  ['pin', 'Keep every location on track', 'Engagement and coverage across all your accounts.'],
];

/** Login. Desktop: brand hero on the left, sign-in panel on the right. Phone: just the sign-in panel. */
export default function Login() {
  const { me, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const [help, setHelp] = useState<'' | 'password' | 'support'>('');
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState(getTheme());
  if (me) return <Navigate to={me.home} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const m = await login(email, password, remember);
      nav(loc.state?.from && !m.mustChangePassword ? loc.state.from : m.home, { replace: true });   // REQ-AUTH-02
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(false); }
  };
  const toggleTheme = () => { const n = theme === 'dark' ? 'light' : 'dark'; applyTheme(n); setTheme(n); };
  const nextTheme = theme === 'dark' ? 'Light' : 'Dark';

  const brand = (
    <div className="lg-brand">
      <img className="lg-brand-tile lg-tile-light" src="/brand/logo-tile-light.png" alt="JM Benefits Insurance Agency" />
      <img className="lg-brand-tile lg-tile-dark" src="/brand/logo-tile.png" alt="JM Benefits Insurance Agency" />
      <div className="lg-brand-words"><strong>PULSE</strong><span>by JM Benefits Insurance Agency</span></div>
    </div>
  );

  return (
    <main className="lg">
      {/* ---------------- Brand hero (desktop) ---------------- */}
      <section className="lg-hero" aria-label="About PULSE">
        {brand}
        <div className="lg-hero-body">
          <div className="lg-eyebrow">Field platform for agents</div>
          <h2 className="lg-headline"><span>Strategic Benefits.</span><span className="accent">Elite Enrollment.</span></h2>
          <p className="lg-lead">Everything you need in the field, in one place.</p>
          <ul className="lg-features">
            {FEATURES.map(([icon, title, text]) => (
              <li key={icon}><span className="lg-feature-icon"><Icon name={icon} /></span>
                <div><strong>{title}</strong><span>{text}</span></div></li>
            ))}
          </ul>
        </div>
        <div className="lg-hero-foot"><span className="lg-tagline">Performance &amp; Location Sales / Engagement</span>
          <span>© {new Date().getFullYear()} JM Benefits</span></div>
      </section>

      {/* ---------------- Sign-in panel ---------------- */}
      <section className="lg-panel">
        <div className="lg-panel-top">
          <div className="lg-mobile-only">{brand}</div>
          <button type="button" className="lg-theme" onClick={toggleTheme} aria-label={`Switch to ${nextTheme.toLowerCase()} mode`} title={`Switch to ${nextTheme.toLowerCase()} mode`}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} /><span className="lg-theme-label">{nextTheme}</span>
          </button>
        </div>

        <div className="lg-form-wrap">
          <div className="lg-eyebrow lg-desktop-only">Agent login</div>
          <h1 className="lg-desktop-only">Welcome back</h1>
          <h1 className="lg-headline lg-mobile-only"><span>Strategic Benefits.</span><span className="accent">Elite Enrollment.</span></h1>
          <p className="lg-sub">Sign in to PULSE with your JM Benefits email.</p>

          <form className="lg-form" onSubmit={submit} noValidate>
            <div className="lg-field">
              <label htmlFor="login-email">Work email</label>
              <input type="email" id="login-email" autoComplete="username" placeholder="first.last@jmbenefits.com"
                value={email} onChange={e => setEmail(e.target.value)} />
            </div>
            <div className="lg-field lg-field-password">
              <div className="lg-label-row"><label htmlFor="login-password">Password</label>
                <button type="button" className="lg-link" onClick={() => setHelp(help === 'password' ? '' : 'password')}>Forgot password?</button></div>
              <PasswordInput id="login-password" autoComplete="current-password" placeholder="Enter your password" value={password}
                onChange={e => setPassword(e.target.value)} />
            </div>
            {help === 'password' && <p className="lg-help" role="status">Ask your administrator to reset your password. They'll give you a temporary one, and PULSE will ask you to choose a new password when you sign in.</p>}
            <label className="lg-check"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
              <span>Keep me signed in<span className="lg-desktop-only-inline"> on this device</span></span></label>
            <div className="lg-error" role="alert">{error}</div>
            <button type="submit" className="btn btn-primary lg-submit" disabled={busy}>
              {busy ? 'Signing in…' : <>Sign in <Icon name="arrowright" /></>}</button>
          </form>
          <p className="lg-trouble">Trouble signing in? <button type="button" className="lg-link" onClick={() => setHelp(help === 'support' ? '' : 'support')}>Contact support</button></p>
          {help === 'support' && <p className="lg-help" role="status">Contact your team leader or the PULSE administrator at JM Benefits. They can unlock your account or reset your password.</p>}
        </div>

        <div className="lg-secure"><Icon name="lock" /><span>Secure connection · Authorized<span className="lg-desktop-only-inline"> JM Benefits</span> agents only</span></div>
      </section>
    </main>
  );
}
