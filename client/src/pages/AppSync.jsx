import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAdmin } from '../ctx.js';

const GROUPS = [
  ['create', 'Will be added to the app'],
  ['update', 'Will be changed in the app'],
  ['remove', 'Will be removed from the app'],
  ['wait', 'Waiting for details'],
  ['same', 'Already the same'],
];
const LABEL = { name: 'Name', description: 'Details', category: 'Category', venue: 'Venue', coords: 'Map position', startTime: 'Starts', endTime: 'Ends' };
const when = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const show = (k, v) => (v == null || v === '' ? 'empty' : k.endsWith('Time') ? when(v) : v);

/** One line per thing that differs; long or technical values are only named. */
function changesOf(r) {
  const out = Object.entries(r.changes ?? {}).map(([k, v]) => (k === 'description' || k === 'coords' ? LABEL[k] : `${LABEL[k]}: ${show(k, r.before?.[k])} → ${show(k, v)}`));
  if (r.image) out.push('Poster');
  return out;
}

export default function AppSync() {
  const { toast } = useAdmin();
  const [data, setData] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => api.appPlan().then((r) => { setData(r); setErr(''); }, (e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const rows = data?.rows ?? [], of = (a) => rows.filter((r) => r.action === a);
  const pending = of('create').length + of('update').length + of('remove').length;
  const run = async () => {
    const parts = [[of('create').length, 'add'], [of('update').length, 'change'], [of('remove').length, 'remove']].filter(([n]) => n).map(([n, w]) => `${w} ${n}`);
    if (!confirm(`This will ${parts.join(', ')} event(s) in the live app. Continue?`)) return;
    setBusy(true);
    try { const r = await api.appSync(); toast(r.errors.length ? `${r.errors.length} event(s) could not be updated` : 'The app now matches', r.errors.length ? 'err' : 'ok'); }
    catch (e) { toast(e.message, 'err'); }
    await load(); setBusy(false);
  };

  return (
    <>
      <header className="page-h">
        <h1>App events</h1>
        <span className="toolbar">
          <button className="btn" onClick={load} disabled={busy}>Check again</button>
          <button className="btn primary" onClick={run} disabled={busy || !pending || !data?.status.canWrite}>{busy ? 'Updating the app…' : 'Update the app'}</button>
        </span>
      </header>
      <p className="muted">The Mood Indigo app shows the same events as the website. Edit events here, not in the app’s admin: this list wins.</p>
      {err && <p className="error" role="alert">{err}</p>}
      {!data && !err && <p className="muted">Comparing with the app…</p>}
      {data && <>
        {!data.status.canWrite
          ? <p className="notice">Only comparing for now. To let this panel change the app, set <code>APP_EVENTS_USERNAME</code> and <code>APP_EVENTS_PASSWORD</code> in <code>.env</code> and restart.</p>
          : <p className="muted small">{data.status.auto ? 'Every saved change goes to the app by itself within a few seconds.' : 'Changes go to the app when you press Update the app. Set APP_SYNC=auto in .env to send them by themselves.'}</p>}
        {data.last?.errors.length > 0 && <div className="notice"><strong>The last update had problems</strong><ul>{data.last.errors.map((e, i) => <li key={i}>{e.name}: {e.error}</li>)}</ul></div>}
        {GROUPS.map(([a, label]) => of(a).length > 0 && (
          <section className="group" key={a}>
            <h2>{label} <span className="muted small">({of(a).length})</span></h2>
            <ol className="rows card">
              {of(a).map((r) => (
                <li className="row" key={r.id}>
                  <span className="row-main sync">
                    {r.note === 'Deleted here' ? <strong>{r.name}</strong> : <Link to={`/c/events/${r.id}`}><strong>{r.name}</strong></Link>}
                    {a === 'create' && <span className="muted small">{when(r.fields.startTime)} · {r.fields.venue}</span>}
                    {a === 'update' && changesOf(r).map((t) => <span className="muted small" key={t}>{t}</span>)}
                    {r.note && <span className="muted small">{r.note}</span>}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        ))}
        {data.appOnly.length > 0 && (
          <section className="group">
            <h2>Only in the app <span className="muted small">({data.appOnly.length})</span></h2>
            <p className="muted small">These are left alone. Add them here to show them on the website too, or delete them in the app’s admin.</p>
            <ol className="rows card">{data.appOnly.map((e) => <li className="row" key={e.id}><span className="row-main"><strong>{e.name}</strong></span></li>)}</ol>
          </section>
        )}
      </>}
    </>
  );
}
