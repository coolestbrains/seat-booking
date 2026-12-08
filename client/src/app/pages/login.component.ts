import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../core/auth.service';
import { errorMessage } from '../core/models';

@Component({
  selector: 'app-login',
  imports: [FormsModule],
  template: `
    <section class="auth-card card">
      <h1>{{ mode() === 'login' ? 'Sign in' : 'Create an account' }}</h1>
      <p class="muted">500 seats are open. Hold one, then confirm it within the time limit.</p>

      <div class="tabs">
        <button type="button" [class.active]="mode() === 'login'" (click)="switch('login')">Sign in</button>
        <button type="button" [class.active]="mode() === 'register'" (click)="switch('register')">Register</button>
      </div>

      <form (ngSubmit)="submit()" #f="ngForm">
        <label>Username
          <input name="username" [(ngModel)]="username" required autocomplete="username" autofocus>
        </label>
        <label>Password
          <input name="password" type="password" [(ngModel)]="password" required
                 [attr.autocomplete]="mode() === 'login' ? 'current-password' : 'new-password'">
        </label>
        @if (error()) { <p class="alert error" role="alert">{{ error() }}</p> }
        <button class="btn primary block" type="submit" [disabled]="busy() || !f.valid">
          {{ busy() ? 'Please wait…' : mode() === 'login' ? 'Sign in' : 'Create account' }}
        </button>
      </form>

      @if (mode() === 'login') {
        <div class="demo">
          <p class="muted small">Demo accounts:</p>
          <div class="demo-buttons">
            <button type="button" class="btn" (click)="demo('user', 'user123')" [disabled]="busy()">
              <strong>User</strong><span>user / user123</span>
            </button>
            <button type="button" class="btn" (click)="demo('admin', 'admin123')" [disabled]="busy()">
              <strong>Admin</strong><span>admin / admin123</span>
            </button>
          </div>
        </div>
      }
    </section>
  `,
})
export class LoginComponent {
  private auth = inject(AuthService);
  private router = inject(Router);

  readonly mode = signal<'login' | 'register'>('login');
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  username = '';
  password = '';

  switch(mode: 'login' | 'register') {
    this.mode.set(mode);
    this.error.set(null);
  }

  demo(username: string, password: string) {
    this.mode.set('login');
    this.username = username;
    this.password = password;
    this.submit();
  }

  async submit() {
    this.busy.set(true);
    this.error.set(null);
    try {
      const user = this.mode() === 'login'
        ? await this.auth.login(this.username.trim(), this.password)
        : await this.auth.register(this.username.trim(), this.password);
      this.router.navigateByUrl(this.auth.homeFor(user));
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
