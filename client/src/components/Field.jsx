import { useId, useRef, useState } from 'react';
import { api } from '../api.js';
import { compressImage } from '../compressImage.js';
import { itemTitle } from '../content.js';

/** One form field, chosen by the schema's field type. */
export default function Field({ name, field: f, value, error, onChange, refs, schema }) {
  const id = useId();
  const v = value ?? '';
  let input;
  switch (f.type) {
    case 'textarea':
      input = <textarea id={id} rows={4} value={v} onChange={(e) => onChange(e.target.value)} />; break;
    case 'number':
      input = <input id={id} type="number" value={v} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />; break;
    case 'url':
      input = <input id={id} type="url" inputMode="url" placeholder="https://" value={v} onChange={(e) => onChange(e.target.value)} />; break;
    case 'date':
      input = <input id={id} type="date" value={v} onChange={(e) => onChange(e.target.value)} />; break;
    case 'time':
      input = <TimePicker id={id} value={v} onChange={onChange} />; break;
    case 'select':
      input = (
        <select id={id} value={v} onChange={(e) => onChange(e.target.value)}>
          {!f.required && !f.options.some((o) => o.value === '') && <option value="">—</option>}
          {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ); break;
    case 'ref': {
      const list = refs?.[f.collection]?.items ?? [];
      input = (
        <select id={id} value={v} onChange={(e) => onChange(e.target.value)}>
          <option value="">{f.required ? 'Choose…' : f.emptyLabel ?? '—'}</option>
          {list.map((it) => <option key={it.id} value={it.id}>{itemTitle(schema[f.collection], it.data)}{it.hidden ? ' (hidden)' : ''}</option>)}
        </select>
      );
      if (!list.length) input = <>{input}<p className="muted small">No {schema[f.collection].label.toLowerCase()} yet: add some first.</p></>;
      break;
    }
    case 'list':
      input = <ListInput id={id} value={Array.isArray(value) ? value : []} onChange={onChange} />; break;
    case 'image':
      input = <ImageInput id={id} value={v} onChange={onChange} />; break;
    default:
      input = <input id={id} type="text" value={v} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <div className={`field ${error ? 'has-error' : ''}`} data-field={name}>
      <label htmlFor={id}>{f.label}{f.required && <span className="req" aria-label="required"> *</span>}</label>
      {input}
      {f.help && <p className="help">{f.help}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

// --- time: hour, minutes and AM/PM dropdowns; stored as 24-hour "HH:MM" (19:30), shown as 7:30 PM everywhere
const HOURS = Array.from({ length: 12 }, (_, i) => i + 1);
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

function TimePicker({ id, value, onChange }) {
  const [h24, m] = value ? value.split(':').map(Number) : [null, null];
  const parts = value ? { h: h24 % 12 || 12, m: String(m).padStart(2, '0'), ap: h24 < 12 ? 'AM' : 'PM' } : { h: '', m: '', ap: '' };
  const set = (next) => {
    const p = { ...parts, ...next };
    // picking any one part fills sensible defaults for the rest (minutes :00, PM for a festival evening)
    const h = Number(p.h || 7), mm = p.m === '' ? '00' : p.m, ap = p.ap || 'PM';
    onChange(`${String((h % 12) + (ap === 'PM' ? 12 : 0)).padStart(2, '0')}:${mm}`);
  };
  // a stored minute that is not a multiple of 5 (from an import) is still offered
  const mins = parts.m && !MINUTES.includes(parts.m) ? [...MINUTES, parts.m].sort() : MINUTES;
  return (
    <div className="time-picker" role="group">
      <select id={id} aria-label="Hour" value={parts.h} onChange={(e) => set({ h: e.target.value })}>
        <option value="" disabled>Hour</option>{HOURS.map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
      <span aria-hidden="true">:</span>
      <select aria-label="Minutes" value={parts.m} onChange={(e) => set({ m: e.target.value })}>
        <option value="" disabled>Min</option>{mins.map((x) => <option key={x} value={x}>{x}</option>)}
      </select>
      <select aria-label="AM or PM" value={parts.ap} onChange={(e) => set({ ap: e.target.value })}>
        <option value="" disabled>AM/PM</option><option>AM</option><option>PM</option>
      </select>
      {value && <button type="button" className="btn sm ghost" onClick={() => onChange('')}>Clear</button>}
    </div>
  );
}

function ListInput({ id, value, onChange }) {
  const rows = value.length ? value : [''];
  const set = (i, s) => onChange(rows.map((r, j) => (j === i ? s : r)));
  return (
    <div className="list-input">
      {rows.map((r, i) => (
        <div key={i} className="list-row">
          <input id={i === 0 ? id : undefined} type="text" value={r} onChange={(e) => set(i, e.target.value)} aria-label={`Entry ${i + 1}`} />
          <button type="button" className="icon" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove entry ${i + 1}`}>✕</button>
        </div>
      ))}
      <button type="button" className="btn sm" onClick={() => onChange([...rows, ''])}>+ Add</button>
    </div>
  );
}

function ImageInput({ id, value, onChange }) {
  const file = useRef(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const pick = async (f) => {
    if (!f) return;
    setBusy(true); setErr('');
    try { onChange((await api.upload(await compressImage(f))).url); } catch (x) { setErr(x.message); } finally { setBusy(false); if (file.current) file.current.value = ''; }
  };
  return (
    <div className="image-input"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files?.[0]); }}>
      <div className="image-preview">{value ? <img src={value} alt="" /> : <span className="muted small">No image</span>}</div>
      <div className="image-controls">
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml" hidden onChange={(e) => pick(e.target.files?.[0])} />
        <div className="row-gap">
          <button type="button" className="btn sm" disabled={busy} onClick={() => file.current?.click()}>{busy ? 'Uploading…' : value ? 'Replace image' : 'Upload image'}</button>
          {value && <button type="button" className="btn sm ghost" onClick={() => onChange('')}>Remove</button>}
        </div>
        <span className="muted small">or drop a file here, or paste a link:</span>
        <input id={id} type="text" inputMode="url" placeholder="https://…" value={value} onChange={(e) => onChange(e.target.value)} />
        {err && <p className="error" role="alert">{err}</p>}
      </div>
    </div>
  );
}
