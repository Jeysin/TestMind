import { defineConfig } from '@umijs/max';

export default defineConfig({
  antd: {},
  tailwindcss: {},
  layout: {
    title: 'TestMind',
  },
  routes: [
    { path: '/', redirect: '/projects' },
    { path: '/setup', component: '@/pages/setup', layout: false },
    { path: '/login', component: '@/pages/login', layout: false },
    { path: '/share/runs/:token', component: '@/pages/share-runs', layout: false },
    {
      name: '项目',
      path: '/projects',
      component: '@/pages/projects',
      wrappers: ['@/components/AuthGuard'],
    },
    {
      path: '/projects/:projectId',
      component: '@/pages/project-detail',
      wrappers: ['@/components/AuthGuard'],
      hideInMenu: true,
    },
  ],
  proxy: {
    '/api': {
      target: 'http://localhost:3000',
      changeOrigin: true,
    },
  },
  npmClient: 'pnpm',
  title: 'TestMind',
  esbuildMinifyIIFE: true,
});
