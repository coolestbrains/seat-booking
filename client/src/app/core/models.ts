export type Role = 'admin' | 'user';
export type SeatStatus = 'available' | 'held' | 'confirmed';

export interface User {
  id: number;
  username: string;
  role: Role;
}

export interface Seat {
  id: number;
  label: string;
  row: string;
  number: number;
  status: SeatStatus;
  userId: number | null;
  expiresAt: number | null;
  confirmedAt: number | null;
  username?: string | null; // admin only
}

/** The booking event. Users can hold and confirm seats only while it is open. */
export interface Booking {
  open: boolean;
  name: string;
  changedAt: number | null;
}

export interface SeatActionResponse {
  mySeat: Seat | null;
  serverNow: number;
}

/** Pulls the server's readable message out of an HttpErrorResponse. */
export function errorMessage(err: any, fallback = 'Something went wrong. Please try again.'): string {
  if (err?.status === 0) return 'Cannot reach the server. Is it running?';
  return err?.error?.error ?? fallback;
}

export function formatMs(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
