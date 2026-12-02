import { FormEvent, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { applyTheme, getTheme, useAuth } from '../auth';
import { BrandMark, PasswordInput } from '../components/ui';

export default function Login() {
  const { me, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState(getTheme());
  if (me) return <Navigate to={me.home} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const m = await login(email, password);
      nav(loc.state?.from && !m.mustChangePassword ? loc.state.from : m.home, { replace: true });   // REQ-AUTH-02
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <main className="login-split">
      <section className="login-hero">
        <div className="login-brand">
          <span className="brand-mark"><BrandMark /></span>
          <span className="brand-words"><small>BENEFITS</small><strong>PULSE</strong></span>
        </div>
        <h2 className="login-headline">
          <span>Strategic</span><span>Benefits.</span><span className="accent">Elite</span><span className="accent">Enrollment.</span>
        </h2>
        <p className="login-pitch">PULSE is the JM Benefits field platform: log employee meetings in seconds, see your production live, and keep every location on track.</p>
        <div className="login-tagline">Performance &amp; Location Sales / Engagement</div>
      </section>
      <section className="login-panel">
        <button type="button" className="theme-toggle" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          onClick={() => { const n = theme === 'dark' ? 'light' : 'dark'; applyTheme(n); setTheme(n); }}>
          {theme === 'dark' ? 'Light mode' : 'Dark mode'}
        </button>
        <div className="login-form-wrap">
          <div className="login-eyebrow">Agent Login</div>
          <h1>Sign in to PULSE</h1>
          <p className="sub">Use your JM Benefits email.</p>
          <form className="login-form" onSubmit={submit} noValidate>
            <div className="login-field">
              <label htmlFor="login-email">Email</label>
              <input type="text" id="login-email" autoComplete="username" placeholder="first.last@jmbenefits.com"
                value={email} onChange={e => setEmail(e.target.value)} />
            </div>
            <div className="login-field">
              <label htmlFor="login-password">Password</label>
              <PasswordInput id="login-password" autoComplete="current-password" value={password}
                onChange={e => setPassword(e.target.value)} />
            </div>
            <div className="login-error" role="alert">{error}</div>
            <button type="submit" className="btn btn-primary btn-login" disabled={busy}>{busy ? 'Signing in…' : 'Sign In'}</button>
          </form>
        </div>
      </section>
    </main>
  );
}
