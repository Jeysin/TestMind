import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntdApp, theme as antdTheme, ConfigProvider } from 'antd';
import type { ReactNode } from 'react';
import { AppErrorBoundary } from '@/components/AppErrorBoundary';
import { LayoutRight } from '@/components/LayoutRight';
import { ThemeModeProvider, useThemeMode } from '@/theme';
import './global.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
  },
});

function ThemedRoot({ children }: { children: ReactNode }) {
  const { mode } = useThemeMode();
  return (
    <ConfigProvider
      theme={{
        algorithm: mode === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          colorPrimary: '#1677ff',
          borderRadius: 8,
        },
      }}
    >
      <AntdApp>
        <AppErrorBoundary>{children}</AppErrorBoundary>
      </AntdApp>
    </ConfigProvider>
  );
}

export function rootContainer(container: ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeModeProvider>
        <ThemedRoot>{container}</ThemedRoot>
      </ThemeModeProvider>
    </QueryClientProvider>
  );
}

export const layout = () => ({
  title: 'TestMind',
  navTheme: 'light',
  siderWidth: 216,
  fixedHeader: true,
  menuFooterRender: () => <LayoutRight />,
});
