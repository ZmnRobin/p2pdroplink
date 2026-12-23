import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { manager } from './services/manager';
import { TransferPanel } from './components/TransferPanel';
import { Activity, Receive, Send, SettingsPage } from './pages/pages';
import { Button, Card } from './components/ui';

const PAGES = ['Home', 'Send File', 'Receive File', 'Transfer Activity', 'Settings'] as const;
type Page = (typeof PAGES)[number];

function useServerStatus() {
  const [online, setOnline] = useState<boolean | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      const { serverUrl } = await window.droplink.getSettings();
      const ok = await fetch(`${serverUrl.replace(/\/$/, '')}/health`, { mode: 'no-cors' }).then(
        () => true,
        () => false,
      );
      if (!stopped) setOnline(ok);
    };
    void check();
    const timer = setInterval(() => void check(), 10_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [version]);
  return [online, useCallback(() => setVersion((v) => v + 1), [])] as const;
}

export function App() {
  const [page, setPage] = useState<Page>('Home');
  const { current, history } = useSyncExternalStore(manager.subscribe, manager.getView);
  const [online, recheck] = useServerStatus();

  return (
    <div className="flex h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <nav className="w-48 shrink-0 space-y-1 border-r border-zinc-200 p-3 dark:border-zinc-800">
        <h1 className="mb-4 px-2 text-xl font-bold">⇄ DropLink</h1>
        {PAGES.map((p) => (
          <button
            key={p}
            onClick={() => setPage(p)}
            className={`block w-full rounded-lg px-2 py-2 text-left text-sm ${
              page === p ? 'bg-indigo-600 text-white' : ''
            }`}
          >
            {p}
          </button>
        ))}
        <p className="px-2 pt-4 text-xs text-zinc-500">
          Signaling server: {online === null ? 'checking…' : online ? 'online' : 'offline'}
        </p>
      </nav>
      <main className="flex-1 space-y-4 overflow-auto p-6">
        {current && page !== 'Settings' && <TransferPanel key={current.id} t={current} />}
        {page === 'Home' && (
          <>
            <Card>
              <p>Send large files directly from this computer to another.</p>
              <p className="text-sm text-zinc-500">
                Connection: {current?.connection ?? 'no active peer'}
              </p>
              <div className="flex gap-3">
                <Button onClick={() => setPage('Send File')}>Send File</Button>
                <Button onClick={() => setPage('Receive File')}>Receive File</Button>
              </div>
            </Card>
            <Activity history={history.slice(0, 5)} />
          </>
        )}
        {page === 'Send File' && <Send />}
        {page === 'Receive File' && <Receive />}
        {page === 'Transfer Activity' && <Activity history={history} />}
        {page === 'Settings' && <SettingsPage onSaved={recheck} />}
      </main>
    </div>
  );
}
