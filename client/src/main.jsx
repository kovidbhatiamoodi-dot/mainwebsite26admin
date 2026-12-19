import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { api } from './api.js';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import CollectionPage from './pages/CollectionPage.jsx';
import EditItem from './pages/EditItem.jsx';
import ImportPage from './pages/ImportPage.jsx';
import AppSync from './pages/AppSync.jsx';
import Users from './pages/Users.jsx';
import Account from './pages/Account.jsx';
import { Ctx } from './ctx.js';
import './styles.css';


function Shell() {
  const [user, setUser] = useState(undefined);   // undefined: still checking the session
  const [schema, setSchema] = useState(null);
  const [toastMsg, setToast] = useState(null);
  const nav = useNavigate();

  const toast = useCallback((msg, kind = 'ok') => { setToast({ msg, kind, at: Date.now() }); }, []);
  useEffect(() => { if (!toastMsg) return; const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t); }, [toastMsg]);

  useEffect(() => { api.me().then((r) => setUser(r.user), () => setUser(null)); }, []);
  useEffect(() => { if (user) api.schema().then((r) => setSchema(r.collections)); }, [user]);
  useEffect(() => {
    const out = () => { setUser(null); toast('Your session ended. Sign in again.', 'err'); };
    window.addEventListener('admin:signed-out', out);
    return () => window.removeEventListener('admin:signed-out', out);
  }, [toast]);

  if (user === undefined) return <div className="center muted">Loading…</div>;
  if (!user) return <Login onIn={setUser} />;
  if (!schema) return <div className="center muted">Loading…</div>;

  const signOut = async () => { await api.logout().catch(() => {}); setUser(null); nav('/'); };

  return (
    <Ctx.Provider value={{ user, schema, toast }}>
      <div className="layout">
        <aside className="side">
          <NavLink to="/" end className="brand"><img src="/mi-logo.png" alt="" /> <span>Mood Indigo<small>Admin</small></span></NavLink>
          <nav>
            <NavLink to="/" end>Overview</NavLink>
            <p className="side-h">Content</p>
            {Object.entries(schema).map(([k, c]) => <NavLink key={k} to={`/c/${k}`}>{c.label}</NavLink>)}
            {user.role !== 'sponsors' && <NavLink to="/app">App events</NavLink>}
            <p className="side-h">Settings</p>
            {user.role === 'all' && <NavLink to="/users">Admins</NavLink>}
            <NavLink to="/account">My account</NavLink>
          </nav>
          <div className="side-foot"><span title={user.email}>{user.email}</span><button className="link" onClick={signOut}>Sign out</button></div>
        </aside>
        <main className="main">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/c/:collection" element={<CollectionPage />} />
            <Route path="/c/:collection/new" element={<EditItem />} />
            <Route path="/c/:collection/import" element={<ImportPage />} />
            <Route path="/c/:collection/:id" element={<EditItem />} />
            <Route path="/app" element={<AppSync />} />
            <Route path="/users" element={<Users />} />
            <Route path="/account" element={<Account />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      {toastMsg && <div key={toastMsg.at} className={`toast ${toastMsg.kind}`} role="status">{toastMsg.msg}</div>}
    </Ctx.Provider>
  );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><Shell /></BrowserRouter>);
