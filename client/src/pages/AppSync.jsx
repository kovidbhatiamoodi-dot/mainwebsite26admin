import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAdmin } from '../ctx.js';

const GROUPS = [
  ['create', 'New here, will be added to the app'],
  ['import', 'New in the app, will be added here'],
  ['update', 'Different, will be made the same'],
  ['remove', 'Will be removed from the app'],
  ['hide', 'Will be hidden here'],
  ['wait', 'Waiting for details'],
  ['same', 'Already the same'],
];
const LABEL = { name: 'Name', description: 'Details', category: 'Category', venue: 'Venue', coords: 'Map position', startTime: 'Starts', endTime: 'Ends', imageUrl: 'Poster' };
const when = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const show = (k, v) => (v == null || v === '' ? 'empty' : k.endsWith('Time') ? when(v) : v);

/** One line per thing that differs; long or technical values are only named. */
function changesOf(r) {
  const out = Object.entries(r.push).map(([k, v]) => `To the app: ${LABEL[k]}${k === 'description' || k === 'coords' ? '' : ` ${show(k, r.before?.[k])} → ${show(k, v)}`}`);
  if (r.image) out.push('To the app: Poster');
  if (r.pull.length) out.push(`From the app: ${r.pull.map((k) => LABEL[k]).join(', ')}`);
  return out;
}

export default function AppSync() {
  const { toast } = useAdmin();
  const [data, setData] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => api.appPlan().then((r) => { setData(r); setErr(''); }, (e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const rows = data?.rows ?? [], of = (a) => rows.filter((r) => r.action === a);
  const pending = rows.filter((r) => !['same', 'wait'].includes(r.action)).length;
  const run = async () => {
    if (!confirm(`This will update ${pending} event(s) so the website and the live app are the same. Continue?`)) return;
    setBusy(true);
    try { const r = await api.appSync(); toast(r.errors.length ? `${r.errors.length} event(s) could not be updated` : 'Both are the same now', r.errors.length ? 'err' : 'ok'); }
    catch (e) { toast(e.message, 'err'); }
    await load(); setBusy(false);
  };

  return (
    <>
      <header className="page-h">
        <h1>App events</h1>
        <span className="toolbar">
          <button className="btn" onClick={load} disabled={busy}>Check again</button>
          <button className="btn primary" onClick={run} disabled={busy || !pending || !data?.status.canWrite}>{busy ? 'Updating…' : 'Update both now'}</button>
        </span>
      </header>
      <p className="muted">The website and the Mood Indigo app show the same events. Edit them here or in the app’s admin: the change reaches the other one by itself.</p>
      {err && <p className="error" role="alert">{err}</p>}
      {!data && !err && <p className="muted">Comparing with the app…</p>}
      {data && <>
        {!data.status.canWrite
          ? <p className="notice">Only comparing for now. To connect the two, set <code>APP_EVENTS_USERNAME</code> and <code>APP_EVENTS_PASSWORD</code> in <code>.env</code> and restart.</p>
          : <p className="muted small">{data.status.auto ? 'Changes made here reach the app in a few seconds. Changes made in the app’s admin reach the website within a minute.' : 'Changes move when you press Update both now. Set APP_SYNC=auto in .env to have them move by themselves.'}</p>}
        {data.last?.errors.length > 0 && <div className="notice"><strong>The last update had problems</strong><ul>{data.last.errors.map((e, i) => <li key={i}>{e.name}: {e.error}</li>)}</ul></div>}
        {GROUPS.map(([a, label]) => of(a).length > 0 && (
          <section className="group" key={a}>
            <h2>{label} <span className="muted small">({of(a).length})</span></h2>
            <ol className="rows card">
              {of(a).map((r) => (
                <li className="row" key={r.id}>
                  <span className="row-main sync">
                    {r.note === 'Deleted here' || a === 'import' ? <strong>{r.name}</strong> : <Link to={`/c/events/${r.id}`}><strong>{r.name}</strong></Link>}
                    {a === 'create' && <span className="muted small">{when(r.push.startTime)} · {r.push.venue}</span>}
                    {a === 'import' && <span className="muted small">{when(r.startTime)} · {r.venue}</span>}
                    {a === 'update' && changesOf(r).map((t) => <span className="muted small" key={t}>{t}</span>)}
                    {r.note && <span className="muted small">{r.note}</span>}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </>}
    </>
  );
}
