import {
  ApiOutlined,
  BgColorsOutlined,
  CheckCircleFilled,
  GlobalOutlined,
  KeyOutlined,
  MoonOutlined,
  ReadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SunOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { history, useLocation } from '@umijs/max';
import { Button, Input } from 'antd';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ModelConfigManager } from '@/components/ModelConfigManager';
import { NetworkProxyManager } from '@/components/NetworkProxyManager';
import { SshKeyManager } from '@/components/SshKeyManager';
import { type ThemeMode, useThemeMode } from '@/theme';
import styles from './settings.module.css';

type SettingsSectionKey = 'appearance' | 'ssh' | 'models' | 'network';
type SettingsGroupKey = 'personal' | 'instance';

interface SettingsSection {
  key: SettingsSectionKey;
  label: string;
  description: string;
  meta: string;
  group: SettingsGroupKey;
  icon: ReactNode;
  keywords: string;
}

const SETTINGS_GROUPS: Array<{ key: SettingsGroupKey; label: string }> = [
  { key: 'personal', label: '个人设置' },
  { key: 'instance', label: '实例配置' },
];

const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    key: 'appearance',
    label: '外观',
    description: '选择界面主题与显示偏好，切换后立即生效。',
    meta: '浏览器本地',
    group: 'personal',
    icon: <BgColorsOutlined />,
    keywords: '主题 深色 浅色 外观 配色 theme dark light',
  },
  {
    key: 'ssh',
    label: 'SSH 密钥',
    description: '管理当前账号专属的 Git SSH 密钥对，用于拉取私有仓库代码。',
    meta: '个人专属',
    group: 'personal',
    icon: <KeyOutlined />,
    keywords: 'git ssh key 公钥 私钥 密钥 deploy keys 仓库',
  },
  {
    key: 'models',
    label: '模型配置',
    description: '配置实例共享的 AI 模型服务（BYOK），供项目按需关联使用。',
    meta: '实例级共享',
    group: 'instance',
    icon: <ApiOutlined />,
    keywords: 'ai 模型 provider api key openai anthropic deepseek qwen 大模型 byok',
  },
  {
    key: 'network',
    label: '网络代理',
    description: '配置实例级 HTTP / SOCKS5 代理，用于访问内网或受限网络中的 Git 仓库。',
    meta: '实例级共享',
    group: 'instance',
    icon: <GlobalOutlined />,
    keywords: '网络 代理 proxy http https socks5 git 内网 vpn 仓库 隧道',
  },
];

const DEFAULT_SECTION: SettingsSectionKey = 'appearance';

const THEME_OPTIONS: Array<{
  value: ThemeMode;
  label: string;
  desc: string;
  icon: ReactNode;
}> = [
  {
    value: 'light',
    label: '浅色模式',
    desc: '明亮清爽，适合白天与文档阅读',
    icon: <SunOutlined />,
  },
  {
    value: 'paper',
    label: '暖纸',
    desc: '羊皮纸暖色底，柔和不刺眼，适合长时间阅读',
    icon: <ReadOutlined />,
  },
  {
    value: 'dark',
    label: '深色模式',
    desc: '简约中性，标准蓝配色，久看不累',
    icon: <MoonOutlined />,
  },
  {
    value: 'dark-classic',
    label: '星云深色',
    desc: '深空底色搭配蓝紫光影，层次更丰富',
    icon: <BgColorsOutlined />,
  },
];

function resolveSectionKey(search: string): SettingsSectionKey {
  const raw = new URLSearchParams(search).get('section');
  return SETTINGS_SECTIONS.find((item) => item.key === raw)?.key ?? DEFAULT_SECTION;
}

function AppearanceSection({
  mode,
  onModeChange,
}: {
  mode: ThemeMode;
  onModeChange: (mode: ThemeMode) => void;
}) {
  return (
    <div className={styles.appearance}>
      <section className={styles.groupCard}>
        <div className={styles.groupHead}>
          <div>
            <h3>界面主题</h3>
            <p>选择适合当前环境的配色方案，主题会立即应用到整个控制台。</p>
          </div>
          <span className={styles.currentChip}>
            <CheckCircleFilled />
            当前：{THEME_OPTIONS.find((option) => option.value === mode)?.label ?? '浅色模式'}
          </span>
        </div>
        <div className={styles.themeGrid}>
          {THEME_OPTIONS.map((option) => {
            const active = mode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                className={`${styles.themeCard}${active ? ` ${styles.themeCardActive}` : ''}`}
                onClick={() => onModeChange(option.value)}
              >
                <span
                  className={`${styles.preview} ${
                    option.value === 'light'
                      ? styles.previewLight
                      : option.value === 'paper'
                        ? styles.previewPaper
                        : option.value === 'dark'
                          ? styles.previewDark
                          : styles.previewDarkClassic
                  }`}
                >
                  <span className={styles.previewSide} />
                  <span className={styles.previewMain}>
                    <span className={styles.previewBar} />
                    <span className={styles.previewRow}>
                      <i />
                      <i />
                    </span>
                    <span className={styles.previewRow}>
                      <i />
                      <i />
                    </span>
                  </span>
                  {active && <CheckCircleFilled className={styles.check} />}
                </span>
                <span className={styles.themeMeta}>
                  <span className={styles.themeName}>
                    <span className={styles.themeIcon}>{option.icon}</span>
                    {option.label}
                  </span>
                  <span className={styles.themeDesc}>{option.desc}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <p className={styles.hintRow}>
        主题偏好保存在当前浏览器中；页面左下角可快速切换浅色与深色模式，暖纸与星云深色可在此处选择。
      </p>
    </div>
  );
}

export default function SettingsPage() {
  const { mode, setMode } = useThemeMode();
  const location = useLocation();
  const [activeKey, setActiveKey] = useState<SettingsSectionKey>(() =>
    resolveSectionKey(location.search),
  );
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    setActiveKey(resolveSectionKey(location.search));
  }, [location.search]);

  const filteredSections = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return SETTINGS_SECTIONS;
    return SETTINGS_SECTIONS.filter((section) =>
      `${section.label} ${section.description} ${section.keywords}`.toLowerCase().includes(query),
    );
  }, [keyword]);

  const activeSection = SETTINGS_SECTIONS.find((item) => item.key === activeKey);

  const selectSection = (key: SettingsSectionKey) => {
    setActiveKey(key);
    setKeyword('');
    const search = `?section=${key}`;
    if (location.search !== search) {
      history.replace({ pathname: location.pathname, search });
    }
  };

  const renderSectionBody = (key: SettingsSectionKey) => {
    if (key === 'models') return <ModelConfigManager />;
    if (key === 'network') return <NetworkProxyManager />;
    if (key === 'ssh') return <SshKeyManager />;
    return <AppearanceSection mode={mode} onModeChange={setMode} />;
  };

  return (
    <PageContainer title="设置" subTitle="管理个人偏好与实例级共享配置">
      <div className={styles.shell}>
        <aside className={styles.sidebar}>
          <div className={styles.sidebarInner}>
            <div className={styles.searchWrap}>
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索设置项"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                aria-label="搜索设置项"
              />
            </div>

            <nav className={styles.nav} aria-label="设置分类">
              {SETTINGS_GROUPS.map((group) => {
                const items = filteredSections.filter((section) => section.group === group.key);
                if (items.length === 0) return null;
                return (
                  <div key={group.key} className={styles.navGroup}>
                    <div className={styles.navGroupLabel}>{group.label}</div>
                    <div className={styles.navItems}>
                      {items.map((section) => {
                        const active = section.key === activeKey;
                        return (
                          <button
                            key={section.key}
                            type="button"
                            aria-current={active ? 'page' : undefined}
                            className={`${styles.navItem}${active ? ` ${styles.navItemActive}` : ''}`}
                            onClick={() => selectSection(section.key)}
                          >
                            <span className={styles.navIcon}>{section.icon}</span>
                            <span className={styles.navLabel}>{section.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {filteredSections.length === 0 && (
                <div className={styles.navEmpty}>
                  <SearchOutlined />
                  <span>未找到「{keyword.trim()}」相关设置</span>
                  <Button type="link" size="small" onClick={() => setKeyword('')}>
                    清空搜索
                  </Button>
                </div>
              )}
            </nav>

            <div className={styles.sidebarFooter}>
              <SafetyCertificateOutlined />
              <span>密钥与凭证均加密存储，仅在授权范围内使用</span>
            </div>
          </div>
        </aside>

        {activeSection && (
          <section className={styles.panel}>
            <header className={styles.panelHeader}>
              <span className={styles.panelIcon}>{activeSection.icon}</span>
              <div className={styles.panelHeading}>
                <div className={styles.panelTitleRow}>
                  <h2>{activeSection.label}</h2>
                  <span className={styles.panelMeta}>{activeSection.meta}</span>
                </div>
                <p>{activeSection.description}</p>
              </div>
            </header>
            <div key={activeSection.key} className={styles.panelBody}>
              {renderSectionBody(activeSection.key)}
            </div>
          </section>
        )}
      </div>
    </PageContainer>
  );
}
