import { Component, computed, inject, signal } from '@angular/core';
import { AuthService } from '../core/auth.service';
import { SeatService } from '../core/seat.service';
import { Seat, errorMessage, formatMs } from '../core/models';
import { SeatMapComponent } from '../shared/seat-map.component';

@Component({
  selector: 'app-seats',
  imports: [SeatMapComponent],
  template: `
    @if (eventName()) {
      <p class="event-title">{{ eventName() }}</p>
    }
    <section class="panel card" [class]="'panel card ' + (mine()?.status ?? (open() ? 'none' : 'closed'))">
      @if (!mine() && !open()) {
        <div>
          <h2>Booking has not opened yet</h2>
          <p class="muted">You can look at the seat map now. Seats can be held and confirmed once the
            organiser opens booking. This page updates by itself when it does.</p>
        </div>
        <div class="stats">
          <span><b>{{ seatSvc.counts().available }}</b> available</span>
          <span><b>{{ seatSvc.counts().confirmed }}</b> confirmed</span>
        </div>
      } @else if (!mine()) {
        <div>
          <h2>Pick your seat</h2>
          <p class="muted">Click any <span class="pill available">green</span> seat to hold it.
            You then have {{ holdMinutes() }} to confirm it.</p>
        </div>
        <div class="stats">
          <span><b>{{ seatSvc.counts().available }}</b> available</span>
          <span><b>{{ seatSvc.counts().held }}</b> held</span>
          <span><b>{{ seatSvc.counts().confirmed }}</b> confirmed</span>
        </div>
      } @else if (mine()!.status === 'held') {
        <div>
          <h2>Seat {{ mine()!.label }} is on hold for you</h2>
          @if (open()) {
            <p class="muted">Confirm before the timer runs out or the seat is released to someone else.</p>
          } @else {
            <p class="muted">Booking has been paused, so you can't confirm right now. If it reopens before
              the timer runs out, you can still confirm.</p>
          }
          <div class="progress" [class.urgent]="remaining() < 60000">
            <div [style.width.%]="progress()"></div>
          </div>
        </div>
        <div class="hold-actions">
          <div class="countdown" [class.urgent]="remaining() < 60000" aria-live="polite">{{ countdown() }}</div>
          <button class="btn primary" (click)="confirm()" [disabled]="busy() || !open()">Confirm seat</button>
          <button class="btn ghost" (click)="release()" [disabled]="busy()">Release</button>
        </div>
      } @else {
        <div>
          <h2>Seat {{ mine()!.label }} is yours</h2>
          <p class="muted">Confirmed {{ confirmedTime() }}. You have your one seat, so no other seat can be held.</p>
        </div>
        <div class="big-tick" aria-hidden="true">✓</div>
      }
    </section>

    @if (seatSvc.expiredNotice()) {
      <p class="alert warn" role="alert">{{ seatSvc.expiredNotice() }}</p>
    }
    @if (error()) {
      <p class="alert error" role="alert">{{ error() }}</p>
    }
    @if (!seatSvc.connected()) {
      <p class="alert info">Connecting to live updates…</p>
    }

    <section class="card">
      <app-seat-map
        [seats]="seatSvc.seats()"
        [myUserId]="auth.user()?.id ?? null"
        [now]="seatSvc.now()"
        [canPick]="open() && !mine() && !busy()"
        [busySeatId]="busySeatId()"
        (seatClick)="hold($event)" />
    </section>
  `,
})
export class SeatsComponent {
  readonly auth = inject(AuthService);
  readonly seatSvc = inject(SeatService);

  readonly busy = signal(false);
  readonly busySeatId = signal<number | null>(null);
  readonly error = signal<string | null>(null);

  readonly mine = this.seatSvc.mySeat;
  readonly open = computed(() => this.seatSvc.booking().open);
  readonly eventName = computed(() => this.seatSvc.booking().name);
  readonly remaining = computed(() => this.seatSvc.remainingMs(this.mine()));
  readonly countdown = computed(() => formatMs(this.remaining()));
  readonly progress = computed(() => (100 * this.remaining()) / this.seatSvc.holdMs());
  readonly holdMinutes = computed(() => {
    const s = Math.round(this.seatSvc.holdMs() / 1000);
    return s % 60 === 0 ? `${s / 60} minute${s === 60 ? '' : 's'}` : `${s} seconds`;
  });
  readonly confirmedTime = computed(() => {
    const t = this.mine()?.confirmedAt;
    return t ? `at ${new Date(t).toLocaleTimeString()}` : '';
  });

  hold(seat: Seat) {
    this.run(seat, () => this.seatSvc.hold(seat));
  }

  confirm() {
    const seat = this.mine();
    if (seat) this.run(seat, () => this.seatSvc.confirm(seat));
  }

  release() {
    const seat = this.mine();
    if (seat) this.run(seat, () => this.seatSvc.release(seat));
  }

  private async run(seat: Seat, action: () => Promise<unknown>) {
    this.busy.set(true);
    this.busySeatId.set(seat.id);
    this.error.set(null);
    try {
      await action();
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.busy.set(false);
      this.busySeatId.set(null);
    }
  }
}
