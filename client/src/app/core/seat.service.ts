import { Injectable, NgZone, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Subject, firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { Booking, Seat, SeatActionResponse } from './models';

/**
 * Live seat state for the whole app. A Server-Sent Events stream sends a full
 * snapshot on connect, then small deltas whenever any seat changes.
 */
@Injectable({ providedIn: 'root' })
export class SeatService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private zone = inject(NgZone);

  private source: EventSource | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private clockOffset = 0; // serverNow - Date.now()

  readonly seats = signal<Seat[]>([]);
  readonly holdMs = signal(5 * 60 * 1000);
  readonly connected = signal(false);
  /** Whether the admin has opened the booking event. */
  readonly booking = signal<Booking>({ open: false, name: '', changedAt: null });
  /** Server-synchronised clock, refreshed 4x per second for countdowns. */
  readonly now = signal(Date.now());
  /** Fires whenever seats change (used by the admin page to refresh details). */
  readonly changes$ = new Subject<Seat[]>();
  /** Set when the current user's hold expires. */
  readonly expiredNotice = signal<string | null>(null);

  readonly mySeat = computed(() => {
    const me = this.auth.user();
    return me ? this.seats().find((s) => s.userId === me.id) ?? null : null;
  });

  readonly counts = computed(() => {
    const c = { available: 0, held: 0, confirmed: 0 };
    for (const s of this.seats()) c[s.status]++;
    return c;
  });

  connect(): void {
    if (this.source) return;
    const token = this.auth.token();
    if (!token) return;

    // Load over plain HTTP too, and keep polling while the live stream is down,
    // so the map still works if something buffers the event stream.
    this.loadSnapshot();
    let tick = 0;
    this.ticker = setInterval(() => {
      this.now.set(Date.now() + this.clockOffset);
      if (++tick % 12 === 0 && !this.connected()) this.loadSnapshot();
    }, 250);
    const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    this.source = es;

    es.addEventListener('open', () => this.zone.run(() => this.connected.set(true)));
    es.addEventListener('error', () => this.zone.run(() => {
      this.connected.set(false);
      // A CLOSED stream means the server refused it (e.g. session expired).
      if (es.readyState === EventSource.CLOSED) {
        this.disconnect();
        this.auth.restore(); // drops the session if it is invalid; the next action redirects to login
        setTimeout(() => this.auth.user() && this.connect(), 3000);
      }
    }));
    es.addEventListener('snapshot', (e) => this.zone.run(() => {
      const data = JSON.parse((e as MessageEvent).data);
      this.syncClock(data.serverNow);
      this.holdMs.set(data.holdMs);
      if (data.booking) this.booking.set(data.booking);
      this.detectExpiry(data.seats);
      this.seats.set(data.seats);
      this.changes$.next(data.seats);
    }));
    es.addEventListener('booking', (e) => this.zone.run(() => {
      const data = JSON.parse((e as MessageEvent).data);
      this.syncClock(data.serverNow);
      this.booking.set(data.booking);
    }));
    es.addEventListener('seats', (e) => this.zone.run(() => {
      const data = JSON.parse((e as MessageEvent).data);
      this.syncClock(data.serverNow);
      this.apply(data.seats);
    }));
  }

  disconnect(): void {
    this.source?.close();
    this.source = null;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.connected.set(false);
  }

  hold(seat: Seat) {
    return this.act(`/api/seats/${seat.id}/hold`);
  }

  confirm(seat: Seat) {
    return this.act(`/api/seats/${seat.id}/confirm`);
  }

  release(seat: Seat) {
    return this.act(`/api/seats/${seat.id}/release`);
  }

  /** Admin only: open or close the booking event. */
  async setBooking(open: boolean, name?: string): Promise<Booking> {
    const res = await firstValueFrom(
      this.http.post<{ booking: Booking }>('/api/admin/booking', name === undefined ? { open } : { open, name }));
    this.booking.set(res.booking);
    return res.booking;
  }

  remainingMs(seat: Seat | null): number {
    return seat?.expiresAt ? Math.max(0, seat.expiresAt - this.now()) : 0;
  }

  private async act(url: string): Promise<Seat | null> {
    this.expiredNotice.set(null);
    const res = await firstValueFrom(this.http.post<SeatActionResponse>(url, {}));
    this.syncClock(res.serverNow);
    if (res.mySeat) this.apply([res.mySeat]); // don't wait for the SSE echo
    return res.mySeat;
  }

  private loadSnapshot(): void {
    this.http.get<{ seats: Seat[]; holdMs: number; booking: Booking; serverNow: number }>('/api/seats').subscribe({
      next: (data) => {
        this.syncClock(data.serverNow);
        this.holdMs.set(data.holdMs);
        this.booking.set(data.booking);
        this.detectExpiry(data.seats);
        this.seats.set(data.seats);
        this.changes$.next(data.seats);
      },
      error: () => { /* the interceptor handles 401; otherwise retry on the next poll */ },
    });
  }

  private apply(changed: Seat[]): void {
    if (!changed.length) return;
    this.detectExpiry(changed);
    const next = this.seats().slice();
    for (const s of changed) next[s.id - 1] = s;
    this.seats.set(next);
    this.changes$.next(changed);
  }

  private detectExpiry(incoming: Seat[]): void {
    const mine = this.mySeat();
    if (!mine || mine.status !== 'held') return;
    const update = incoming.find((s) => s.id === mine.id);
    if (update && update.userId !== mine.userId && this.remainingMs(mine) <= 1500) {
      this.expiredNotice.set(`Your hold on seat ${mine.label} expired before you confirmed it. The seat has been released.`);
    }
  }

  private syncClock(serverNow: number): void {
    if (serverNow) {
      this.clockOffset = serverNow - Date.now();
      this.now.set(serverNow);
    }
  }
}
