import { Routes } from '@angular/router';
import { authGuard, rolGuard } from './core/guards';
import { Layout } from './components/layout';

export const routes: Routes = [
  {
    path: 'login',
    title: 'Iniciar sesión',
    loadComponent: () => import('./pages/login').then((m) => m.Login),
  },
  {
    path: 'pagar/:token',
    title: 'Pago con Yape',
    loadComponent: () => import('./pages/pagar').then((m) => m.Pagar),
  },
  {
    path: '',
    component: Layout,
    canActivate: [authGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'inicio' },
      {
        path: 'inicio',
        title: 'Inicio',
        loadComponent: () => import('./pages/inicio').then((m) => m.Inicio),
      },
      {
        path: 'clientes',
        title: 'Clientes',
        loadComponent: () => import('./pages/clientes').then((m) => m.Clientes),
      },
      {
        path: 'clientes/:id',
        title: 'Ficha del cliente',
        loadComponent: () => import('./pages/cliente-ficha').then((m) => m.ClienteFicha),
      },
      {
        path: 'prestamos/nuevo',
        title: 'Nuevo préstamo',
        loadComponent: () => import('./pages/prestamo-nuevo').then((m) => m.PrestamoNuevo),
      },
      {
        path: 'prestamos',
        title: 'Préstamos',
        loadComponent: () => import('./pages/prestamos').then((m) => m.Prestamos),
      },
      {
        path: 'transferencias',
        title: 'Transferencias',
        loadComponent: () => import('./pages/transferencias').then((m) => m.Transferencias),
      },
      {
        path: 'demo',
        title: 'Modo demostración',
        canActivate: [rolGuard('ADMIN')],
        loadComponent: () => import('./pages/demo').then((m) => m.Demo),
      },
    ],
  },
  { path: '**', redirectTo: 'inicio' },
];
