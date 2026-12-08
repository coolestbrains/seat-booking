import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Seat, formatMs } from '../core/models';

type SeatView = Seat & { css: string; title: string; clickable: boolean };

/** 20 x 25 colour-coded seat grid, shared by the user and admin pages. */
@Component({
  selector: 'app-seat-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stage">STAGE</div>
    <div class="seat-map" role="grid" aria-label="Seat map">
      @for (row of rows(); track row.label) {
        <div class="seat-row" role="row">
          <span class="row-label">{{ row.label }}</span>
          @for (seat of row.seats; track seat.id) {
            <button type="button" role="gridcell"
                    class="seat {{ seat.css }}"
                    [class.aisle]="seat.number === 6 || seat.number === 21"
                    [disabled]="!seat.clickable"
                    [title]="seat.title"
                    [attr.aria-label]="seat.title"
                    (click)="seatClick.emit(seat)">
              {{ seat.number }}
            </button>
          }
          <span class="row-label">{{ row.label }}</span>
        </div>
      }
    </div>
    <div class="legend">
      <span><i class="seat available"></i> Available</span>
      <span><i class="seat held"></i> Held</span>
      <span><i class="seat confirmed"></i> Confirmed</span>
      @if (mode() === 'user') {
        <span><i class="seat mine-held"></i> Your hold</span>
        <span><i class="seat mine-confirmed"></i> Your seat</span>
      }
    </div>
  `,
})
export class SeatMapComponent {
  readonly seats = input.required<Seat[]>();
  readonly myUserId = input<number | null>(null);
  readonly now = input<number>(Date.now());
  /** user: only free seats are clickable (when you have none). admin: taken seats are clickable. */
  readonly mode = input<'user' | 'admin'>('user');
  readonly canPick = input(true);
  readonly busySeatId = input<number | null>(null);

  readonly seatClick = output<Seat>();

  readonly rows = computed(() => {
    const me = this.myUserId();
    const now = this.now();
    const admin = this.mode() === 'admin';
    const rows: { label: string; seats: SeatView[] }[] = [];
    for (const s of this.seats()) {
      let row = rows[rows.length - 1];
      if (!row || row.label !== s.row) rows.push((row = { label: s.row, seats: [] }));
      const mine = me !== null && s.userId === me;
      const css = mine ? `mine-${s.status}` : s.status;
      const left = s.expiresAt ? ` · ${formatMs(s.expiresAt - now)} left` : '';
      const who = admin && s.username ? ` by ${s.username}` : mine ? ' by you' : '';
      const title = s.status === 'available' ? `${s.label}: available`
        : `${s.label}: ${s.status}${who}${s.status === 'held' ? left : ''}`;
      const clickable = s.id !== this.busySeatId() && (admin
        ? s.status !== 'available'
        : s.status === 'available' && this.canPick());
      row.seats.push({ ...s, css: css + (s.id === this.busySeatId() ? ' busy' : ''), title, clickable });
    }
    return rows;
  });
}
