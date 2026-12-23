import { useState } from 'react';
import { FINAL_STATES, progress } from '@droplink/shared';
import { manager } from '../services/manager';
import type { Snapshot } from '../services/session';
import { Button, Card, formatBytes, formatTime } from './ui';

export function TransferPanel({ t }: { t: Snapshot }) {
  const [folder, setFolder] = useState('');
  const session = manager.get(t.id);
  const done = FINAL_STATES.includes(t.state);
  const moving = ['connecting', 'transferring', 'paused', 'reconnecting', 'verifying'].includes(
    t.state,
  );
  const p = progress(t.bytes, t.meta.size, t.speed);

  return (
    <Card>
      <div className="flex justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate font-semibold">{t.meta.name}</p>
          <p className="text-sm text-zinc-500">
            {formatBytes(t.meta.size)} · You are the {t.role}
          </p>
        </div>
        <div className="text-right text-sm">
          <p data-testid="state" className="font-medium">
            {t.state.replace(/_/g, ' ')}
          </p>
          {t.connection && (
            <p
              data-testid="connection"
              className={t.connection === 'Relay' ? 'text-amber-500' : 'text-emerald-500'}
            >
              {t.connection} connection
            </p>
          )}
        </div>
      </div>

      {t.role === 'sender' && !done && !moving && (
        <div className="flex items-center gap-3">
          <span data-testid="code" className="font-mono text-3xl tracking-widest select-all">
            {t.code}
          </span>
          <Button variant="plain" onClick={() => void navigator.clipboard.writeText(t.code)}>
            Copy code
          </Button>
        </div>
      )}
      {t.state === 'waiting_for_receiver' && <p>Waiting for the receiver…</p>}
      {t.role === 'sender' && t.state === 'awaiting_approval' && (
        <div className="flex items-center gap-3">
          <p>The receiver is requesting this file.</p>
          <Button onClick={() => void session.approve()}>Approve</Button>
          <Button variant="plain" onClick={() => void session.reject()}>
            Reject
          </Button>
        </div>
      )}
      {t.role === 'receiver' && t.state === 'receiver_connected' && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="plain"
            onClick={() => void window.droplink.chooseDirectory().then(setFolder)}
          >
            Choose folder
          </Button>
          <span className="text-sm text-zinc-500">{folder || 'Default download folder'}</span>
          <Button onClick={() => void session.request()}>Download</Button>
        </div>
      )}
      {t.role === 'receiver' && t.state === 'awaiting_approval' && (
        <p>Waiting for the sender to approve…</p>
      )}

      {(moving || done) && (
        <>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div className="h-full bg-indigo-500" style={{ width: `${p.percent}%` }} />
          </div>
          <p className="text-sm text-zinc-500">
            {p.percent.toFixed(1)}% · {formatBytes(t.bytes)} done · {formatBytes(p.remaining)} left
            · {formatBytes(t.speed)}/s · ETA {formatTime(p.etaSeconds)}
          </p>
        </>
      )}

      {t.notice && <p className="text-sm text-amber-500">{t.notice}</p>}
      {t.error && <p className="text-sm text-red-500">{t.error}</p>}
      {t.savedTo && <p className="text-sm break-all">Saved to {t.savedTo}</p>}

      <div className="flex gap-2">
        {(t.state === 'transferring' || t.state === 'paused') && (
          <Button variant="plain" onClick={() => session.setPaused(!t.pausedByMe)}>
            {t.pausedByMe ? 'Resume' : 'Pause'}
          </Button>
        )}
        {done ? (
          <Button variant="plain" onClick={() => manager.dismiss(t.id)}>
            Close
          </Button>
        ) : (
          <Button variant="plain" onClick={() => void session.cancel()}>
            Cancel
          </Button>
        )}
      </div>
    </Card>
  );
}
