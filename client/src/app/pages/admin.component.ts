import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import { debounceTime, firstValueFrom, interval } from 'rxjs';
import { SeatService } from '../core/seat.service';
import { Booking, Seat, errorMessage, formatMs } from '../core/models';
import { SeatMapComponent } from '../shared/seat-map.component';

interface Overview {
  counts: { available: number; held: number; confirmed: number };
  users: number;
  liveConnections: number;
  holdMs: number;
  booking: Booking;
  seats: Seat[];
  events: { id: number; action: string; at: number; label: string; username: string | null }[];
}

@Component({
  selector: 'app-admin',
  imports: [SeatMapComponent, DatePipe],
  template: `
    <div class="admin-head">
      <h1>Admin dashboard</h1>
      <button class="btn danger" (click)="resetAll()" [disabled]="busy()">Reset all seats</button>
    </div>

    <section class="card booking-control" [class.open]="booking().open">
      <div>
        <h2>
          Booking
          <span class="pill {{ booking().open ? 'available' : 'closed' }}">{{ booking().open ? 'Open' : 'Closed' }}</span>
        </h2>
        <p class="muted small">
          @if (booking().open) {
            Users can hold and confirm seats now.
          } @else {
            Users can see the map but cannot hold or confirm seats until you open booking.
          }
          @if (booking().changedAt) { Last changed {{ booking().changedAt | date: 'medium' }}. }
        </p>
      </div>
      <div class="booking-actions">
        <input type="text" placeholder="Event name (optional)" maxlength="80" aria-label="Event name"
               [value]="eventName()" (input)="onNameInput($any($event.target).value)" [disabled]="busy()" />
        @if (booking().open) {
          <button class="btn ghost" (click)="saveName()" [disabled]="busy() || eventName().trim() === booking().name">Save name</button>
          <button class="btn danger" (click)="setBooking(false)" [disabled]="busy()">Close booking</button>
        } @else {
          <button class="btn primary" (click)="setBooking(true)" [disabled]="busy()">Open booking</button>
        }
      </div>
    </section>

    <div class="stat-cards">
      <div class="card stat available"><b>{{ seatSvc.counts().available }}</b><span>Available</span></div>
      <div class="card stat held"><b>{{ seatSvc.counts().held }}</b><span>Held</span></div>
      <div class="card stat confirmed"><b>{{ seatSvc.counts().confirmed }}</b><span>Confirmed</span></div>
      <div class="card stat"><b>{{ overview()?.users ?? '–' }}</b><span>Registered users</span></div>
      <div class="card stat"><b>{{ overview()?.liveConnections ?? '–' }}</b><span>Live connections</span></div>
      <div class="card stat"><b>{{ holdLabel() }}</b><span>Hold time</span></div>
    </div>

    @if (message()) { <p class="alert info">{{ message() }}</p> }
    @if (error()) { <p class="alert error" role="alert">{{ error() }}</p> }

    <section class="card">
      <p class="muted small">Live map. Hover a seat to see who has it; click a held or confirmed seat to release it.</p>
      <app-seat-map [seats]="seatsWithNames()" mode="admin" [now]="seatSvc.now()" (seatClick)="releaseSeat($event)" />
    </section>

    <div class="admin-grid">
      <section class="card">
        <h2>Active holds ({{ held().length }})</h2>
        @if (held().length) {
          <table>
            <thead><tr><th>Seat</th><th>User</th><th>Expires in</th><th></th></tr></thead>
            <tbody>
              @for (s of held(); track s.id) {
                <tr>
                  <td>{{ s.label }}</td><td>{{ s.username }}</td>
                  <td [class.urgent-text]="left(s) < 60000">{{ fmt(left(s)) }}</td>
                  <td><button class="btn small" (click)="releaseSeat(s)" [disabled]="busy()">Release</button></td>
                </tr>
              }
            </tbody>
          </table>
        } @else { <p class="muted">No seats are on hold.</p> }
      </section>

      <section class="card">
        <h2>Confirmed ({{ confirmed().length }})</h2>
        @if (confirmed().length) {
          <table>
            <thead><tr><th>Seat</th><th>User</th><th>Confirmed</th><th></th></tr></thead>
            <tbody>
              @for (s of confirmed(); track s.id) {
                <tr>
                  <td>{{ s.label }}</td><td>{{ s.username }}</td>
                  <td>{{ s.confirmedAt | date: 'mediumTime' }}</td>
                  <td><button class="btn small" (click)="releaseSeat(s)" [disabled]="busy()">Release</button></td>
                </tr>
              }
            </tbody>
          </table>
        } @else { <p class="muted">No confirmed seats yet.</p> }
      </section>
    </div>

    <section class="card">
      <h2>Recent activity</h2>
      @if (overview()?.events?.length) {
        <ul class="events">
          @for (e of overview()!.events; track e.id) {
            <li>
              <time>{{ e.at | date: 'mediumTime' }}</time>
              <span class="tag {{ e.action }}">{{ e.action }}</span>
              <b>{{ e.label }}</b> <span class="muted">{{ e.username ?? '' }}</span>
            </li>
          }
        </ul>
      } @else { <p class="muted">Nothing yet.</p> }
    </section>
  `,
})
export class AdminComponent implements OnInit {
  private http = inject(HttpClient);
  private destroyRef = inject(DestroyRef);
  readonly seatSvc = inject(SeatService);

  readonly overview = signal<Overview | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  readonly booking = this.seatSvc.booking;
  readonly eventName = signal(this.seatSvc.booking().name);
  private nameTouched = false;

  /** Live seat state from SSE, with usernames from the latest admin overview. */
  readonly seatsWithNames = computed(() => {
    const names = new Map<number, string | null | undefined>();
    for (const s of this.overview()?.seats ?? []) names.set(s.id, s.username);
    return this.seatSvc.seats().map((s) => ({ ...s, username: s.userId ? names.get(s.id) ?? '…' : null }));
  });
  readonly held = computed(() => this.seatsWithNames().filter((s) => s.status === 'held'));
  readonly confirmed = computed(() => this.seatsWithNames().filter((s) => s.status === 'confirmed'));
  readonly holdLabel = computed(() => {
    const s = Math.round(this.seatSvc.holdMs() / 1000);
    return s % 60 === 0 ? `${s / 60} min` : `${s}s`;
  });

  ngOnInit() {
    this.refresh();
    this.seatSvc.changes$.pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refresh());
    interval(5000).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refresh());
  }

  left(s: Seat) { return this.seatSvc.remainingMs(s); }
  fmt(ms: number) { return formatMs(ms); }

  async refresh() {
    try {
      const ov = await firstValueFrom(this.http.get<Overview>('/api/admin/overview'));
      this.overview.set(ov);
      this.seatSvc.booking.set(ov.booking);
      if (!this.nameTouched) this.eventName.set(ov.booking.name);
    } catch (err) {
      this.error.set(errorMessage(err));
    }
  }

  async releaseSeat(seat: Seat & { username?: string | null }) {
    if (!confirm(`Release seat ${seat.label} (${seat.status} by ${seat.username ?? 'unknown'})?`)) return;
    await this.call(`/api/admin/seats/${seat.id}/release`, `Seat ${seat.label} released.`);
  }

  async setBooking(open: boolean) {
    const name = this.eventName().trim();
    const label = name ? `"${name}"` : 'booking';
    const question = open
      ? `Open ${label}? Users will be able to hold and confirm seats straight away.`
      : `Close ${label}? Users will not be able to hold or confirm seats. Existing holds stay but cannot be confirmed, so they expire unless you reopen in time.`;
    if (!confirm(question)) return;
    await this.run(async () => {
      await this.seatSvc.setBooking(open, name);
      this.nameTouched = false;
    }, open ? 'Booking is open. Users can hold and confirm seats.' : 'Booking is closed.');
  }

  onNameInput(value: string) {
    this.nameTouched = true;
    this.eventName.set(value);
  }

  async saveName() {
    await this.run(async () => {
      await this.seatSvc.setBooking(this.booking().open, this.eventName().trim());
      this.nameTouched = false;
    }, 'Event name saved.');
  }

  async resetAll() {
    if (!confirm('Release ALL held and confirmed seats? This cannot be undone.')) return;
    await this.call('/api/admin/reset', 'All seats have been reset.');
  }

  private call(url: string, ok: string) {
    return this.run(() => firstValueFrom(this.http.post(url, {})), ok);
  }

  private async run(action: () => Promise<unknown>, ok: string) {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
      this.message.set(ok);
      setTimeout(() => this.message.set(null), 4000);
      this.refresh();
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
