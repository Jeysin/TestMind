import { CheckCircleFilled, MoonOutlined, SunOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { Card, Tabs, Typography } from 'antd';
import type { ReactNode } from 'react';
import { ModelConfigManager } from '@/components/ModelConfigManager';
import { SshKeyManager } from '@/components/SshKeyManager';
import { type ThemeMode, useThemeMode } from '@/theme';
import styles from './settings.module.css';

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
    value: 'dark',
    label: '深色模式',
    desc: '深空控制台，适合长时间专注调试',
    icon: <MoonOutlined />,
  },
];

export default function SettingsPage() {
  const { mode, setMode } = useThemeMode();
  return (
    <PageContainer title="设置" subTitle="个人偏好与实例级共享配置">
      <Card>
        <Tabs
          items={[
            {
              key: 'models',
              label: '模型配置',
              children: <ModelConfigManager />,
            },
            {
              key: 'ssh',
              label: 'SSH 密钥',
              children: <SshKeyManager />,
            },
            {
              key: 'appearance',
              label: '外观',
              children: (
                <div className={styles.appearance}>
                  <Typography.Text strong>界面主题</Typography.Text>
                  <div className={styles.themeGrid}>
                    {THEME_OPTIONS.map((option) => {
                      const active = mode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={active}
                          className={`${styles.themeCard}${active ? ` ${styles.themeCardActive}` : ''}`}
                          onClick={() => setMode(option.value)}
                        >
                          <span
                            className={`${styles.preview} ${
                              option.value === 'dark' ? styles.previewDark : styles.previewLight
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
                              {option.icon}
                              {option.label}
                            </span>
                            <span className={styles.themeDesc}>{option.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <Typography.Text type="secondary">
                    主题偏好保存在当前浏览器中；也可以在页面左下角用户信息旁快速切换。
                  </Typography.Text>
                </div>
              ),
            },
          ]}
        />
      </Card>
    </PageContainer>
  );
}
