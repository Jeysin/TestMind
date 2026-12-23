import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { App as AntdApp, theme as antdTheme, ConfigProvider, type ThemeConfig } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { Fragment, type ReactNode } from 'react';
import { AppErrorBoundary } from '@/components/AppErrorBoundary';
import { BrandLockup } from '@/components/BrandLogo';
import { LayoutRight } from '@/components/LayoutRight';
import { I18nProvider, t, useI18n } from '@/i18n';
import { type ThemeMode, ThemeModeProvider, useThemeMode } from '@/theme';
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

const fontFamily =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

const sharedComponents: ThemeConfig['components'] = {
  Button: {
    fontWeight: 500,
    paddingInline: 16,
  },
  Table: {
    headerBg: 'transparent',
    headerSplitColor: 'transparent',
    cellPaddingBlock: 14,
    cellPaddingInline: 16,
    cellPaddingBlockSM: 10,
    cellPaddingInlineSM: 12,
  },
  Modal: {
    titleFontSize: 16,
    borderRadiusLG: 20,
  },
  Input: {
    paddingBlock: 7,
    paddingInline: 12,
  },
  Select: {
    optionSelectedBg: 'rgba(47, 98, 255, 0.10)',
  },
  InputNumber: {
    paddingBlock: 7,
    paddingInline: 12,
  },
};

const lightTheme: ThemeConfig = {
  algorithm: antdTheme.defaultAlgorithm,
  token: {
    colorPrimary: '#2f62ff',
    colorInfo: '#2f62ff',
    colorLink: '#2f62ff',
    colorSuccess: '#0fa47a',
    colorWarning: '#e08a0b',
    colorError: '#e5484d',
    borderRadius: 10,
    borderRadiusLG: 16,
    borderRadiusSM: 8,
    controlHeight: 36,
    controlHeightLG: 42,
    controlHeightSM: 28,
    fontFamily,
    fontSize: 14,
    colorBgLayout: '#f3f5fb',
    colorBgContainer: '#ffffff',
    colorBgElevated: '#ffffff',
    colorText: '#0b1226',
    colorTextSecondary: '#4f5b76',
    colorTextTertiary: '#8591aa',
    colorTextQuaternary: '#b4bdd0',
    colorBorder: '#dde3ef',
    colorBorderSecondary: '#e8edf6',
    colorFillAlter: '#f5f7fc',
    colorFillSecondary: 'rgba(15, 30, 70, 0.06)',
    colorFillTertiary: 'rgba(15, 30, 70, 0.04)',
    colorFillQuaternary: 'rgba(15, 30, 70, 0.03)',
    controlOutline: 'rgba(47, 98, 255, 0.16)',
    controlOutlineWidth: 3,
    boxShadowSecondary: '0 18px 48px -16px rgba(15, 30, 70, 0.22)',
    wireframe: false,
  },
  components: {
    ...sharedComponents,
    Table: {
      ...sharedComponents?.Table,
      headerColor: '#6b7790',
      rowHoverBg: 'rgba(47, 98, 255, 0.045)',
      borderColor: '#edf1f8',
      headerBorderRadius: 14,
    },
    Segmented: {
      itemSelectedBg: '#ffffff',
      trackBg: 'rgba(15, 30, 70, 0.05)',
    },
    Descriptions: {
      labelBg: '#f7f9fd',
    },
  },
};

// 暖纸主题：羊皮纸暖色底 + 墨蓝点缀，柔和不刺眼
const paperTheme: ThemeConfig = {
  algorithm: antdTheme.defaultAlgorithm,
  token: {
    colorPrimary: '#2f6d8e',
    colorInfo: '#2f6d8e',
    colorLink: '#2f6d8e',
    colorSuccess: '#3f8a5f',
    colorWarning: '#c2862f',
    colorError: '#c0553f',
    borderRadius: 10,
    borderRadiusLG: 16,
    borderRadiusSM: 8,
    controlHeight: 36,
    controlHeightLG: 42,
    controlHeightSM: 28,
    fontFamily,
    fontSize: 14,
    colorBgLayout: '#f1e8d6',
    colorBgContainer: '#fbf5e8',
    colorBgElevated: '#fffaf0',
    colorText: '#3b3222',
    colorTextSecondary: '#6b5d48',
    colorTextTertiary: '#9a8b72',
    colorTextQuaternary: '#c4b79f',
    colorBorder: '#e2d5bd',
    colorBorderSecondary: '#eae0cc',
    colorFillAlter: '#f5eddc',
    colorFillSecondary: 'rgba(90, 70, 40, 0.08)',
    colorFillTertiary: 'rgba(90, 70, 40, 0.05)',
    colorFillQuaternary: 'rgba(90, 70, 40, 0.03)',
    controlOutline: 'rgba(47, 109, 142, 0.18)',
    controlOutlineWidth: 3,
    boxShadowSecondary: '0 16px 40px -18px rgba(70, 55, 30, 0.28)',
    wireframe: false,
  },
  components: {
    ...sharedComponents,
    Table: {
      ...sharedComponents?.Table,
      headerColor: '#7a6b54',
      rowHoverBg: 'rgba(47, 109, 142, 0.05)',
      borderColor: '#eae0cc',
      headerBorderRadius: 14,
    },
    Select: {
      ...sharedComponents?.Select,
      optionSelectedBg: 'rgba(47, 109, 142, 0.10)',
    },
    Segmented: {
      itemSelectedBg: '#fffaf0',
      trackBg: 'rgba(90, 70, 40, 0.06)',
    },
    Descriptions: {
      labelBg: '#f7f0e0',
    },
  },
};

// 新版深色主题：对齐 Ant Design 官网的深色风格，中性灰阶 + 标准蓝，去除霓虹与渐变
const antdDarkTheme: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    colorPrimary: '#1677ff',
    colorInfo: '#1677ff',
    colorLink: '#3c89e8',
    colorSuccess: '#49aa19',
    colorWarning: '#d89614',
    colorError: '#dc4446',
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    controlHeight: 36,
    controlHeightLG: 42,
    controlHeightSM: 28,
    fontFamily,
    fontSize: 14,
    colorBgLayout: '#0d0d0d',
    colorBgContainer: '#141414',
    colorBgElevated: '#1f1f1f',
    colorText: 'rgba(255, 255, 255, 0.88)',
    colorTextSecondary: 'rgba(255, 255, 255, 0.68)',
    colorTextTertiary: 'rgba(255, 255, 255, 0.48)',
    colorTextQuaternary: 'rgba(255, 255, 255, 0.28)',
    colorBorder: '#424242',
    colorBorderSecondary: '#303030',
    colorFillAlter: 'rgba(255, 255, 255, 0.04)',
    colorFillSecondary: 'rgba(255, 255, 255, 0.08)',
    colorFillTertiary: 'rgba(255, 255, 255, 0.06)',
    colorFillQuaternary: 'rgba(255, 255, 255, 0.04)',
    colorBgMask: 'rgba(0, 0, 0, 0.45)',
    controlOutline: 'rgba(22, 119, 255, 0.2)',
    controlOutlineWidth: 3,
    boxShadowSecondary: '0 6px 16px rgba(0, 0, 0, 0.5)',
    wireframe: false,
  },
  components: {
    ...sharedComponents,
    Table: {
      ...sharedComponents?.Table,
      headerColor: 'rgba(255, 255, 255, 0.65)',
      rowHoverBg: 'rgba(255, 255, 255, 0.04)',
      borderColor: '#303030',
      headerBorderRadius: 14,
    },
    Select: {
      ...sharedComponents?.Select,
      optionSelectedBg: 'rgba(22, 119, 255, 0.16)',
    },
    Segmented: {
      itemSelectedBg: '#1f1f1f',
      trackBg: 'rgba(255, 255, 255, 0.06)',
    },
    Descriptions: {
      labelBg: '#1a1a1a',
    },
  },
};

// 星云深色主题
const classicDarkTheme: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    colorPrimary: '#5b7cff',
    colorInfo: '#5b7cff',
    colorLink: '#7f9bff',
    colorSuccess: '#34d399',
    colorWarning: '#fbbf24',
    colorError: '#f87171',
    borderRadius: 10,
    borderRadiusLG: 16,
    borderRadiusSM: 8,
    controlHeight: 36,
    controlHeightLG: 42,
    controlHeightSM: 28,
    fontFamily,
    fontSize: 14,
    colorBgLayout: '#05070e',
    colorBgContainer: '#0d1324',
    colorBgElevated: '#121a2e',
    colorText: 'rgba(235, 240, 255, 0.93)',
    colorTextSecondary: 'rgba(196, 208, 238, 0.72)',
    colorTextTertiary: 'rgba(152, 168, 208, 0.56)',
    colorTextQuaternary: 'rgba(130, 148, 190, 0.34)',
    colorBorder: 'rgba(129, 150, 220, 0.22)',
    colorBorderSecondary: 'rgba(129, 150, 220, 0.12)',
    colorFillAlter: 'rgba(120, 140, 200, 0.08)',
    colorFillSecondary: 'rgba(120, 140, 200, 0.12)',
    colorFillTertiary: 'rgba(120, 140, 200, 0.08)',
    colorFillQuaternary: 'rgba(120, 140, 200, 0.05)',
    colorBgMask: 'rgba(2, 6, 16, 0.68)',
    controlOutline: 'rgba(91, 124, 255, 0.22)',
    controlOutlineWidth: 3,
    boxShadowSecondary: '0 24px 60px -18px rgba(0, 0, 0, 0.75)',
    wireframe: false,
  },
  components: {
    ...sharedComponents,
    Table: {
      ...sharedComponents?.Table,
      headerColor: 'rgba(186, 200, 236, 0.72)',
      rowHoverBg: 'rgba(91, 124, 255, 0.08)',
      borderColor: 'rgba(129, 150, 220, 0.12)',
      headerBorderRadius: 14,
    },
    Segmented: {
      itemSelectedBg: 'rgba(91, 124, 255, 0.22)',
      trackBg: 'rgba(120, 140, 200, 0.10)',
    },
    Descriptions: {
      labelBg: 'rgba(120, 140, 200, 0.07)',
    },
  },
};

const THEME_CONFIGS: Record<ThemeMode, ThemeConfig> = {
  light: lightTheme,
  paper: paperTheme,
  dark: antdDarkTheme,
  'dark-classic': classicDarkTheme,
};

function ThemedRoot({ children }: { children: ReactNode }) {
  const { mode } = useThemeMode();
  const { locale } = useI18n();
  const themeConfig = THEME_CONFIGS[mode] ?? lightTheme;
  return (
    <ConfigProvider theme={themeConfig} locale={locale === 'en-US' ? enUS : zhCN}>
      <AntdApp>
        <AppErrorBoundary>{children}</AppErrorBoundary>
      </AntdApp>
    </ConfigProvider>
  );
}

/**
 * Forces layout and page subtrees to re-render when the UI language changes so that static
 * layout config strings (e.g. menu names) are also refreshed.
 */
function LocaleKeyed({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  return <Fragment key={locale}>{children}</Fragment>;
}

export function rootContainer(container: ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <ThemeModeProvider>
          <ThemedRoot>
            <LocaleKeyed>{container}</LocaleKeyed>
          </ThemedRoot>
        </ThemeModeProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

interface MenuNode {
  name?: unknown;
  children?: MenuNode[];
  routes?: MenuNode[];
  [key: string]: unknown;
}

function translateMenu(items: MenuNode[]): MenuNode[] {
  return items.map((item) => {
    const translated: MenuNode = { ...item };
    if (typeof item.name === 'string') {
      translated.name = t(item.name);
    }
    if (Array.isArray(item.children)) {
      translated.children = translateMenu(item.children);
    }
    if (Array.isArray(item.routes)) {
      translated.routes = translateMenu(item.routes);
    }
    return translated;
  });
}

export const layout = () => ({
  title: 'TestMind',
  logo: false,
  navTheme: 'dark',
  siderWidth: 236,
  fixedHeader: true,
  fixSiderbar: true,
  menuHeaderRender: (_logo: ReactNode, _title: ReactNode, props: { collapsed?: boolean }) => (
    <BrandLockup collapsed={Boolean(props?.collapsed)} />
  ),
  collapsedButtonRender: () => null,
  menuFooterRender: (props: { collapsed?: boolean; onCollapse?: (collapsed: boolean) => void }) => (
    <LayoutRight
      collapsed={Boolean(props?.collapsed)}
      onToggleCollapse={() => props?.onCollapse?.(!props?.collapsed)}
    />
  ),
  menuDataRender: (menuData: MenuNode[]) => translateMenu(menuData),
  onMenuHeaderClick: () => history.push('/workbench'),
});
