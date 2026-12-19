import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../ctx.js';

export default function Users() {
  const { user, toast } = useAdmin();
  const [list, setList] = useState(null);
  const [form, setForm] = useState({ email: '', name: '', password: '', role: 'all' });
  const [busy, setBusy] = useState(false);
  const load = () => api.users().then((r) => setList(r.users));
  useEffect(() => { load(); }, []);

  const add = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api.addUser(form); toast(`Added ${form.email}. Send them their password privately.`); setForm({ email: '', name: '', password: '', role: 'all' }); load(); }
    catch (x) { toast(x.message, 'err'); } finally { setBusy(false); }
  };
  const remove = async (u) => {
    if (!confirm(`Remove ${u.email}? They will be signed out and can no longer edit the site.`)) return;
    try { await api.removeUser(u.id); toast('Removed'); load(); } catch (x) { toast(x.message, 'err'); }
  };

  return (
    <>
      <header className="page-h"><h1>Admins</h1></header>
      <p className="muted">Full admins can edit all website content and add or remove admins. Sponsors-only and events-only logins can edit just those pages.</p>
      <ol className="rows card">
        {(list ?? []).map((u) => (
          <li key={u.id} className="row">
            <span className="row-main"><strong>{u.name || u.email}</strong><span className="muted small">{u.email}{u.role !== 'all' ? ` · ${u.role} only` : ''}{u.id === user.id ? ' · you' : ''}</span></span>
            {u.id !== user.id && <button className="btn sm danger" onClick={() => remove(u)}>Remove</button>}
          </li>
        ))}
      </ol>
      <h2>Add an admin</h2>
      <form className="card form narrow" onSubmit={add}>
        <div className="field"><label htmlFor="u-email">Email</label><input id="u-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="u-name">Name</label><input id="u-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="u-pw">Starting password</label><input id="u-pw" type="password" autoComplete="new-password" required minLength={10} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          <p className="help">At least 10 characters. They can change it under My account.</p></div>
        <div className="field"><label htmlFor="u-role">Can edit</label><select id="u-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="all">Everything</option><option value="events">Events only</option><option value="sponsors">Sponsors only</option></select></div>
        <button className="btn primary" disabled={busy}>Add admin</button>
      </form>
    </>
  );
}
