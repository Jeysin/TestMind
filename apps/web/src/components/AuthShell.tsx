import {
  ApartmentOutlined,
  MoonOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SunOutlined,
} from '@ant-design/icons';
import { Tooltip } from 'antd';
import type { ReactNode } from 'react';
import { useThemeMode } from '@/theme';
import styles from '../pages/auth.module.css';
import { BrandLockup } from './BrandLogo';

const FEATURES = [
  {
    icon: <RobotOutlined />,
    title: 'AI 生成测试资产',
    desc: '从接口模型自动产出测试计划、接口用例与性能场景',
  },
  {
    icon: <ApartmentOutlined />,
    title: '全链路统一执行',
    desc: 'API · 性能 · Web UI · 桌面 UI 一站式编排与运行',
  },
  {
    icon: <SafetyCertificateOutlined />,
    title: '变更感知与自愈',
    desc: '代码与接口变更驱动用例同步，失败证据完整可回溯',
  },
];

export function AuthShell({ children }: { children: ReactNode }) {
  const { mode, toggle } = useThemeMode();

  return (
    <div className={styles.shell}>
      <aside className={styles.stage}>
        <div className={styles.stageGrid} aria-hidden="true" />
        <div className={styles.orbA} aria-hidden="true" />
        <div className={styles.orbB} aria-hidden="true" />
        <div className={styles.ring} aria-hidden="true" />

        <div className={styles.stageInner}>
          <BrandLockup />

          <div className={styles.heroCopy}>
            <span className={styles.eyebrow}>
              <span className={styles.pulseDot} />
              AI-NATIVE TEST ASSET PLATFORM
            </span>
            <h1 className={styles.headline}>
              让测试资产
              <br />
              <span className={styles.headlineAccent}>随代码一起进化</span>
            </h1>
            <p className={styles.lead}>
              接入 OpenAPI 与 Git 仓库，沉淀可演进的接口模型；AI
              生成测试计划、用例与性能场景，一次编排、全链路执行、结果回流自愈。
            </p>

            <ul className={styles.features}>
              {FEATURES.map((feature) => (
                <li key={feature.title} className={styles.feature}>
                  <span className={styles.featureIcon}>{feature.icon}</span>
                  <span className={styles.featureText}>
                    <span className={styles.featureTitle}>{feature.title}</span>
                    <span className={styles.featureDesc}>{feature.desc}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className={styles.stageFoot}>
            <div className={styles.pipeline}>
              <span className={styles.pipelineStep}>OpenAPI</span>
              <i className={styles.pipelineLink} />
              <span className={styles.pipelineStep}>AI Generate</span>
              <i className={styles.pipelineLink} />
              <span className={styles.pipelineStep}>Run</span>
              <i className={styles.pipelineLink} />
              <span className={styles.pipelineStep}>Self-heal</span>
            </div>
            <span className={styles.version}>TM / 0.1</span>
          </div>
        </div>
      </aside>

      <main className={styles.panel}>
        <div className={styles.panelTop}>
          <Tooltip title={mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'}>
            <button
              type="button"
              className={styles.themeBtn}
              aria-label="切换主题"
              onClick={toggle}
            >
              {mode === 'dark' ? <SunOutlined /> : <MoonOutlined />}
            </button>
          </Tooltip>
        </div>
        <div className={styles.panelBody}>
          <div className={styles.formCard}>{children}</div>
          <div className={styles.panelFoot}>TestMind · 开源 AI 原生测试资产平台</div>
        </div>
      </main>
    </div>
  );
}
