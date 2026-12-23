import { useEffect, useState } from 'react';
import type { FileMeta } from '@droplink/shared';
import { isValidCode, normalizeCode } from '@droplink/shared';
import { manager, HistoryItem } from '../services/manager';
import type { Settings } from '../types';
import { Button, Card, formatBytes, inputClass } from '../components/ui';

const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  );

export function Activity({ history }: { history: HistoryItem[] }) {
  return (
    <Card>
      <h2 className="font-semibold">Transfer activity</h2>
      {history.length === 0 && <p className="text-sm text-zinc-500">No transfers yet.</p>}
      {history.map((h) => (
        <div key={h.id} className="flex justify-between gap-3 text-sm">
          <span className="truncate">
            {h.role === 'sender' ? '↑' : '↓'} {h.name} ({formatBytes(h.size)})
          </span>
          <span className="shrink-0 text-zinc-500">
            {h.state} · {new Date(h.at).toLocaleString()}
          </span>
        </div>
      ))}
    </Card>
  );
}

export function Send() {
  const [file, setFile] = useState<{ id: string; meta: FileMeta } | null>(null);
  const [hashing, setHashing] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => window.droplink.onHashProgress(setHashing), []);

  const select = async () => {
    setError('');
    setHashing(0);
    try {
      const next = await window.droplink.selectFile();
      if (next) {
        if (file) void window.droplink.closeSource(file.id);
        setFile(next);
      }
    } catch (e) {
      setError(message(e));
    }
    setHashing(null);
  };

  return (
    <Card>
      <h2 className="font-semibold">Send a file</h2>
      <Button variant="plain" onClick={() => void select()} disabled={hashing !== null}>
        Select file
      </Button>
      {hashing !== null && (
        <p className="text-sm">Preparing checksum… {Math.round(hashing * 100)}%</p>
      )}
      {file && (
        <p className="text-sm break-all">
          {file.meta.name} · {formatBytes(file.meta.size)}
        </p>
      )}
      <Button
        disabled={!file || hashing !== null}
        onClick={() => void manager.send(file!).catch((e) => setError(message(e)))}
      >
        Generate sharing code
      </Button>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </Card>
  );
}

export function Receive() {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = normalizeCode(code);

  return (
    <Card>
      <h2 className="font-semibold">Receive a file</h2>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          void manager
            .join(clean)
            .catch((err) => setError(message(err)))
            .finally(() => setBusy(false));
        }}
      >
        <input
          className={`${inputClass} font-mono uppercase`}
          placeholder="Sharing code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Button disabled={busy || !isValidCode(clean)}>Join session</Button>
      </form>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </Card>
  );
}

const FIELDS: [keyof Settings, string, string][] = [
  ['serverUrl', 'Signaling server URL', 'text'],
  ['stunUrl', 'STUN URL', 'text'],
  ['turnUrl', 'TURN URL (optional relay)', 'text'],
  ['turnUsername', 'TURN username', 'text'],
  ['turnCredential', 'TURN password', 'password'],
  ['maxBufferMB', 'Maximum send buffer (MB)', 'number'],
];

export function SettingsPage({ onSaved }: { onSaved: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [status, setStatus] = useState('');
  useEffect(() => void window.droplink.getSettings().then(setS), []);
  if (!s) return null;

  return (
    <Card>
      <h2 className="font-semibold">Settings</h2>
      {FIELDS.map(([key, label, type]) => (
        <label key={key} className="block text-sm">
          {label}
          <input
            className={inputClass}
            type={type}
            value={s[key]}
            onChange={(e) => setS({ ...s, [key]: e.target.value })}
          />
        </label>
      ))}
      <p className="text-sm break-all">Download folder: {s.downloadDir}</p>
      <div className="flex gap-2">
        <Button
          variant="plain"
          onClick={() =>
            void window.droplink
              .chooseDownloadDir()
              .then((downloadDir) => setS({ ...s, downloadDir }))
          }
        >
          Change folder
        </Button>
        <Button
          onClick={() =>
            void window.droplink.saveSettings(s).then(
              () => {
                setStatus('Saved');
                onSaved();
              },
              (e) => setStatus(message(e)),
            )
          }
        >
          Save
        </Button>
      </div>
      <p className="text-sm">{status}</p>
    </Card>
  );
}
