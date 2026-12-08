import { Routes } from '@angular/router';
import { adminGuard, authGuard, guestGuard } from './core/guards';
import { LoginComponent } from './pages/login.component';
import { SeatsComponent } from './pages/seats.component';
import { AdminComponent } from './pages/admin.component';

export const routes: Routes = [
  { path: 'login', component: LoginComponent, canActivate: [guestGuard], title: 'Sign in · SeatHold' },
  { path: 'seats', component: SeatsComponent, canActivate: [authGuard], title: 'Seats · SeatHold' },
  { path: 'admin', component: AdminComponent, canActivate: [adminGuard], title: 'Admin · SeatHold' },
  { path: '', pathMatch: 'full', redirectTo: 'seats' },
  { path: '**', redirectTo: 'seats' },
];
