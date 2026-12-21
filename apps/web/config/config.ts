import { defineConfig } from '@umijs/max';

export default defineConfig({
  antd: {},
  tailwindcss: {},
  layout: {
    title: 'TestMind',
  },
  routes: [
    { path: '/', redirect: '/workbench' },
    { path: '/setup', component: '@/pages/setup', layout: false },
    { path: '/login', component: '@/pages/login', layout: false },
    { path: '/share/runs/:token', component: '@/pages/share-runs', layout: false },
    {
      name: '工作台',
      icon: 'dashboard',
      path: '/workbench',
      component: '@/pages/workbench',
      wrappers: ['@/components/AuthGuard'],
    },
    {
      name: '项目管理',
      icon: 'project',
      path: '/projects',
      component: '@/pages/projects',
      wrappers: ['@/components/AuthGuard'],
    },
    {
      name: '成员管理',
      icon: 'team',
      path: '/members',
      component: '@/pages/members',
      wrappers: ['@/components/AuthGuard'],
    },
    {
      name: '设置',
      icon: 'setting',
      path: '/settings',
      component: '@/pages/settings',
      wrappers: ['@/components/AuthGuard'],
    },
    {
      path: '/projects/:projectId',
      component: '@/pages/project-detail',
      wrappers: ['@/components/AuthGuard'],
      hideInMenu: true,
    },
    { path: '*', component: '@/pages/404', layout: false },
  ],
  proxy: {
    '/api': {
      target: 'http://localhost:3000',
      changeOrigin: true,
    },
  },
  npmClient: 'pnpm',
  title: 'TestMind',
  favicons: ['/favicon.svg'],
  esbuildMinifyIIFE: true,
});
