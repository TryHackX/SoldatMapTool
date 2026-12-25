import React from 'react';
import ReactDOM from 'react-dom/client';
import { AdminPage } from './components/AdminPage';
import { loadToolIcons } from './editor/toolIcons';
const App = React.lazy(() => import('./App').then(module => ({default: module.App})));
import { ErrorBoundary } from './components/ErrorBoundary';
import { CorrectText } from './components/CorrectText';
import { t, useWords } from './i18n';
// Fonts are bundled locally (no Google Fonts request: works offline and leaks nothing to third parties)
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import './index.css';

const root = ReactDOM.createRoot(document.getElementById('root')!);
const loading = <div className="bg-zinc-950 text-zinc-300 p-6">Soldat Map Studio…</div>;

const adminPage = /^\/admin\/?$/.test(window.location.pathname);
if (!adminPage) void fetch('/api/admin/status').then(response => response.json()).then(status => { if (status.font) void loadToolIcons(); }).catch(() => {});
function Page() {
  useWords();
  return <ErrorBoundary fallbackTitle={t('Soldat Map Studio ran into an error')}>
    {adminPage ? <AdminPage/> : <React.Suspense fallback={loading}><App/></React.Suspense>}
    <CorrectText/>
  </ErrorBoundary>;
}
root.render(<React.StrictMode><Page/></React.StrictMode>);
