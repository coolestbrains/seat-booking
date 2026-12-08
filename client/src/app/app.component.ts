import { Component, effect, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from './core/auth.service';
import { SeatService } from './core/seat.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <header class="topbar">
      <a class="brand" [routerLink]="auth.user() ? auth.homeFor() : '/login'">🎟️ SeatHold</a>
      @if (auth.user(); as user) {
        <nav>
          <a routerLink="/seats" routerLinkActive="active">Seats</a>
          @if (auth.isAdmin()) { <a routerLink="/admin" routerLinkActive="active">Admin</a> }
        </nav>
        <div class="who">
          <span class="live" [class.on]="seats.connected()" [title]="seats.connected() ? 'Live updates connected' : 'Reconnecting…'"></span>
          <span>{{ user.username }}</span>
          <span class="role">{{ user.role }}</span>
          <button class="btn small ghost" (click)="auth.logout()">Sign out</button>
        </div>
      }
    </header>
    <main><router-outlet /></main>
  `,
})
export class AppComponent {
  readonly auth = inject(AuthService);
  readonly seats = inject(SeatService);

  constructor() {
    // Keep the live connection open only while signed in.
    effect(() => (this.auth.user() ? this.seats.connect() : this.seats.disconnect()));
  }
}
