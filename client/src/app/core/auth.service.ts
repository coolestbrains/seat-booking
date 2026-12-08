import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { User } from './models';

const TOKEN_KEY = 'seat-booking.token';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private http = inject(HttpClient);
  private router = inject(Router);

  readonly token = signal<string | null>(localStorage.getItem(TOKEN_KEY));
  readonly user = signal<User | null>(null);
  readonly isAdmin = computed(() => this.user()?.role === 'admin');

  /** Called once at startup: restores the session from localStorage if still valid. */
  async restore(): Promise<void> {
    if (!this.token()) return;
    try {
      const res = await firstValueFrom(this.http.get<{ user: User }>('/api/auth/me'));
      this.user.set(res.user);
    } catch {
      this.clear();
    }
  }

  async login(username: string, password: string): Promise<User> {
    const res = await firstValueFrom(
      this.http.post<{ token: string; user: User }>('/api/auth/login', { username, password }));
    this.setSession(res.token, res.user);
    return res.user;
  }

  async register(username: string, password: string): Promise<User> {
    const res = await firstValueFrom(
      this.http.post<{ token: string; user: User }>('/api/auth/register', { username, password }));
    this.setSession(res.token, res.user);
    return res.user;
  }

  async logout(): Promise<void> {
    try { await firstValueFrom(this.http.post('/api/auth/logout', {})); } catch { /* ignore */ }
    this.clear();
    this.router.navigateByUrl('/login');
  }

  /** Session is gone (e.g. 401): forget it locally. */
  clear(): void {
    localStorage.removeItem(TOKEN_KEY);
    this.token.set(null);
    this.user.set(null);
  }

  homeFor(user: User | null = this.user()): string {
    return user?.role === 'admin' ? '/admin' : '/seats';
  }

  private setSession(token: string, user: User) {
    localStorage.setItem(TOKEN_KEY, token);
    this.token.set(token);
    this.user.set(user);
  }
}
