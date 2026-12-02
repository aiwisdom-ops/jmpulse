import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { post } from '../api/client';
import { useAuth, useMe } from '../auth';
import { ChangePasswordFields } from '../components/Shell';
import { BrandMark, FieldError } from '../components/ui';

/** REQ-AUTH-07: users on the default or an admin-set password must change it before using PULSE. */
export default function ForceChangePassword() {
  const me = useMe();
  const { refresh, logout } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ cur: '', next: '', confirm: '' });
  const [err, setErr] = useState('');
  const save = async () => {
    try {
      await post('/auth/change-password', { currentPassword: f.cur, newPassword: f.next, confirmPassword: f.confirm });
      await refresh();
      nav(me.home, { replace: true });
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="page-center">
      <div className="card" style={{ width: '100%', maxWidth: 440 }}>
        <div className="card-header" style={{ gap: 12, justifyContent: 'flex-start' }}>
          <span style={{ width: 32, height: 32, color: 'var(--brand)', display: 'flex' }}><BrandMark /></span>
          <h3>Choose a new password</h3>
        </div>
        <form className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} onSubmit={e => { e.preventDefault(); save(); }}>
          <ChangePasswordFields f={f} setF={setF}
            intro={`Welcome, ${me.user.name.split(' ')[0]}. You're signed in with a password your administrator set. Choose a new password only you know to continue.`} />
          <FieldError msg={err} />
          <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between' }}>
            <button type="button" className="btn btn-ghost" onClick={() => logout().then(() => nav('/login'))}>Sign out</button>
            <button type="submit" className="btn btn-primary">Update Password</button>
          </div>
        </form>
      </div>
    </div>
  );
}
