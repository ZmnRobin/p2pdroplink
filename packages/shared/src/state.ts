export type TransferState =
  | 'idle'
  | 'waiting_for_receiver'
  | 'receiver_connected'
  | 'awaiting_approval'
  | 'connecting'
  | 'transferring'
  | 'paused'
  | 'reconnecting'
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'failed'
  | 'cancelled';

export const FINAL_STATES: TransferState[] = ['completed', 'rejected', 'failed', 'cancelled'];

const NEXT: Record<TransferState, TransferState[]> = {
  idle: ['waiting_for_receiver', 'receiver_connected'],
  waiting_for_receiver: ['receiver_connected', 'awaiting_approval'],
  receiver_connected: ['awaiting_approval', 'waiting_for_receiver', 'connecting'],
  awaiting_approval: ['connecting', 'rejected', 'waiting_for_receiver'],
  connecting: ['transferring', 'paused', 'reconnecting', 'verifying'],
  transferring: ['paused', 'reconnecting', 'verifying', 'completed'],
  paused: ['transferring', 'reconnecting', 'verifying'],
  reconnecting: ['connecting', 'receiver_connected', 'awaiting_approval', 'waiting_for_receiver'],
  verifying: ['completed', 'reconnecting'],
  completed: [],
  rejected: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: TransferState, to: TransferState): boolean {
  if (FINAL_STATES.includes(from)) return false;
  return to === 'failed' || to === 'cancelled' || NEXT[from].includes(to);
}
