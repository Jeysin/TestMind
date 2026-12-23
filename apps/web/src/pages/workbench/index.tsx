import {
  ArrowRightOutlined,
  BugOutlined,
  ExperimentOutlined,
  FileDoneOutlined,
  FolderOpenOutlined,
  PlusOutlined,
  RobotOutlined,
  RocketOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Alert, Button, Card, Empty, Skeleton, Space, Tag } from 'antd';
import { type ReactNode, useMemo, useState } from 'react';
import { CreateProjectModal } from '@/components/CreateProjectModal';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { formatDateTime, useI18n } from '@/i18n';
import { dashboardApi, type Project } from '@/services/api';
import { getStoredUser } from '@/services/http';
import styles from './workbench.module.css';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const RUN_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const PROVIDER_LABELS: Record<string, string> = {
  'openai-compatible': 'OpenAI-compatible',
  anthropic: 'Anthropic',
  deepseek: 'OpenAI-compatible',
  qwen: 'OpenAI-compatible',
};

const MARK_TONES = [styles.markBlue, styles.markViolet, styles.markCyan, styles.markIndigo];

const EMPTY_STEPS = ['创建项目', '接入 OpenAPI / Git', '生成用例', '运行测试', '查看报告'];

function markTone(id: string): string {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return MARK_TONES[sum % MARK_TONES.length];
}

function greetingText(t: Translate): string {
  const hour = new Date().getHours();
  if (hour < 6) return t('夜深了');
  if (hour < 12) return t('上午好');
  if (hour < 14) return t('中午好');
  if (hour < 18) return t('下午好');
  return t('晚上好');
}

function StatTile({
  icon,
  tone,
  label,
  value,
  unit,
  hint,
  onClick,
}: {
  icon: ReactNode;
  tone: string;
  label: string;
  value: number | string;
  unit?: string;
  hint: string;
  onClick?: () => void;
}) {
  return (
    <button type="button" className={styles.statCard} onClick={onClick}>
      <span className={styles.statTop}>
        <span className={`${styles.statIcon} ${tone}`}>{icon}</span>
        <span className={styles.statLabel}>{label}</span>
      </span>
      <span className={styles.statValueRow}>
        <span className={styles.statValue}>{value}</span>
        {unit && <span className={styles.statUnit}>{unit}</span>}
      </span>
      <span className={styles.statHint}>{hint}</span>
    </button>
  );
}

export default function WorkbenchPage() {
  const { t } = useI18n();
  const user = getStoredUser();
  const userName = user?.name ?? t('同学');
  const [createOpen, setCreateOpen] = useState(false);

  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: dashboardApi.summary,
  });

  const summary = summaryQuery.data;
  const syncItems = useMemo(() => {
    if (!summary) return [];
    const sync = summary.projects.sync;
    return [
      {
        key: 'synced',
        label: '已同步最新代码',
        value: sync.synced,
        segmentClass: styles.segSynced,
        target: 'synced',
      },
      {
        key: 'unscanned',
        label: '待扫描仓库',
        value: sync.unscanned,
        segmentClass: styles.segPending,
        target: 'pending',
      },
      {
        key: 'pending',
        label: '有变更待同步',
        value: sync.pending,
        segmentClass: styles.segPending,
        target: 'pending',
      },
      {
        key: 'syncing',
        label: '同步中',
        value: sync.syncing,
        segmentClass: styles.segSyncing,
        target: 'pending',
      },
      {
        key: 'failed',
        label: '同步失败',
        value: sync.failed,
        segmentClass: styles.segFailed,
        target: 'pending',
      },
      {
        key: 'unlinked',
        label: '未接入仓库',
        value: sync.unlinked,
        segmentClass: styles.segUnlinked,
        target: 'unlinked',
      },
    ];
  }, [summary]);

  const syncTotal = summary?.projects.total ?? 0;
  const renderRecentProject = (project: Project) => (
    <button
      key={project.id}
      type="button"
      className={styles.row}
      onClick={() => history.push(`/projects/${project.id}`)}
    >
      <span className={`${styles.projectMark} ${markTone(project.id)}`} aria-hidden="true">
        {project.name.trim().slice(0, 1).toUpperCase() || 'P'}
      </span>
      <span className={styles.projectMain}>
        <span className={styles.projectName} title={project.name}>
          {project.name}
        </span>
        <span className={styles.projectMeta}>{project.description || t('暂无项目描述')}</span>
      </span>
      <span className={styles.projectSide}>
        <ProjectSyncTag status={project.syncStatus} sync={project.sync} />
        <span className={styles.projectTime}>
          {t('更新于 {time}', { time: formatDateTime(project.updatedAt) })}
        </span>
      </span>
      <ArrowRightOutlined className={styles.rowArrow} />
    </button>
  );

  const renderBody = () => {
    if (summaryQuery.isError) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('工作台数据加载失败')}
          description={(summaryQuery.error as Error)?.message}
          action={
            <Button size="small" onClick={() => void summaryQuery.refetch()}>
              {t('重试')}
            </Button>
          }
        />
      );
    }

    if (summaryQuery.isLoading || !summary) {
      return (
        <>
          <div className={styles.kpiGrid}>
            {[0, 1, 2, 3, 4].map((slot) => (
              <div key={slot} className={styles.skeletonStat} />
            ))}
          </div>
          <Card>
            <Skeleton active paragraph={{ rows: 6 }} />
          </Card>
        </>
      );
    }

    if (summary.projects.total === 0) {
      return (
        <div className={styles.emptyPanel}>
          <div className={styles.emptyIcon}>
            <RocketOutlined />
          </div>
          <h2 className={styles.emptyTitle}>{t('开始你的第一个测试项目')}</h2>
          <p className={styles.emptyDesc}>
            {t(
              '创建项目并接入 OpenAPI 或 Git 仓库，AI 将自动生成测试计划、用例与性能场景。完成运行后，工作台会汇总展示所有项目的资产、运行与质量数据。',
            )}
          </p>
          <ol className={styles.emptySteps}>
            {EMPTY_STEPS.map((step, index) => (
              <li key={step} className={styles.emptyStep}>
                <span className={styles.emptyStepIndex}>{String(index + 1).padStart(2, '0')}</span>
                {t(step)}
              </li>
            ))}
          </ol>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            {t('创建第一个项目')}
          </Button>
        </div>
      );
    }

    const { assets, runs, defects, generation, models } = summary;
    return (
      <>
        <section className={styles.kpiGrid}>
          <StatTile
            icon={<FolderOpenOutlined />}
            tone={styles.toneBlue}
            label={t('项目总数')}
            value={summary.projects.total}
            unit={t('个')}
            hint={t('同步 {synced} · 待处理 {pending} · 未接入 {unlinked}', {
              synced: summary.projects.sync.synced,
              pending:
                summary.projects.sync.pending +
                summary.projects.sync.syncing +
                summary.projects.sync.failed +
                summary.projects.sync.unscanned,
              unlinked: summary.projects.sync.unlinked,
            })}
            onClick={() => history.push('/projects')}
          />
          <StatTile
            icon={<ExperimentOutlined />}
            tone={styles.toneViolet}
            label={t('测试用例')}
            value={assets.testCases}
            unit={t('条')}
            hint={t('接口 {api} · UI {ui} · 套件 {suites}', {
              api: assets.apiCases,
              ui: assets.uiCases,
              suites: assets.suites,
            })}
            onClick={() => history.push('/test-cases')}
          />
          <StatTile
            icon={<FileDoneOutlined />}
            tone={styles.toneCyan}
            label={t('测试报告')}
            value={runs.total}
            unit={t('份')}
            hint={t('成功 {succeeded} · 失败 {failed} · 进行中 {running}', {
              succeeded: runs.succeeded,
              failed: runs.failed,
              running: runs.running,
            })}
            onClick={() => history.push('/runs')}
          />
          <StatTile
            icon={<BugOutlined />}
            tone={styles.toneRose}
            label={t('未关闭缺陷')}
            value={defects.open}
            unit={t('个')}
            hint={t('高优先级 {openHigh} · 缺陷总数 {total}', {
              openHigh: defects.openHigh,
              total: defects.total,
            })}
            onClick={() => history.push('/defects')}
          />
          <StatTile
            icon={<RobotOutlined />}
            tone={styles.toneGreen}
            label={t('任务列表')}
            value={generation.active}
            unit={t('进行中')}
            hint={t('累计 {total} 个 · 性能场景 {perfScenarios}', {
              total: generation.total,
              perfScenarios: assets.perfScenarios,
            })}
            onClick={() => history.push('/tasks')}
          />
        </section>

        <div className={styles.columns}>
          <div className={styles.mainCol}>
            <Card
              className={styles.listCard}
              title={t('最近项目')}
              extra={
                <Button type="link" size="small" onClick={() => history.push('/projects')}>
                  {t('全部项目')}
                </Button>
              }
            >
              {summary.recentProjects.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t('暂无项目')}
                  style={{ padding: '16px 0' }}
                />
              ) : (
                summary.recentProjects.map(renderRecentProject)
              )}
            </Card>

            <Card
              className={styles.listCard}
              title={t('最近测试报告')}
              extra={
                <Button type="link" size="small" onClick={() => history.push('/runs')}>
                  {t('查看报告')}
                </Button>
              }
            >
              {summary.recentRuns.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t('暂无测试报告')}
                  style={{ padding: '16px 0' }}
                />
              ) : (
                summary.recentRuns.map((run) => {
                  const meta = RUN_STATUS_META[run.status] ?? {
                    label: run.status,
                    color: 'default',
                  };
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className={styles.row}
                      onClick={() => history.push(`/projects/${run.projectId}?tab=runs`)}
                    >
                      <span className={styles.runMain}>
                        <span className={styles.runName}>{run.name}</span>
                        <span className={styles.runMeta}>
                          {t('{projectName} · 创建于 {time}', {
                            projectName: run.projectName,
                            time: formatDateTime(run.createdAt),
                          })}
                        </span>
                      </span>
                      <Tag color={meta.color}>{t(meta.label)}</Tag>
                      <ArrowRightOutlined className={styles.rowArrow} />
                    </button>
                  );
                })
              )}
            </Card>
          </div>

          <div className={styles.sideCol}>
            <Card title={t('代码同步状态')}>
              <div className={styles.syncBar} aria-hidden="true">
                {syncItems
                  .filter((item) => item.value > 0)
                  .map((item) => (
                    <span
                      key={item.key}
                      className={`${styles.syncSegment} ${item.segmentClass}`}
                      style={{ width: `${(item.value / Math.max(1, syncTotal)) * 100}%` }}
                    />
                  ))}
              </div>
              <div className={styles.legend}>
                {syncItems.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={styles.legendRow}
                    onClick={() => history.push(`/projects?status=${item.target}`)}
                  >
                    <span className={`${styles.legendDot} ${item.segmentClass}`} />
                    <span className={styles.legendLabel}>{t(item.label)}</span>
                    <span className={styles.legendCount}>{item.value}</span>
                    <span className={styles.legendPercent}>
                      {syncTotal > 0 ? `${Math.round((item.value / syncTotal) * 100)}%` : '0%'}
                    </span>
                  </button>
                ))}
              </div>
            </Card>

            <Card
              title={t('模型服务')}
              extra={
                <Button
                  type="link"
                  size="small"
                  onClick={() => history.push('/settings?section=models')}
                >
                  {t('模型设置')}
                </Button>
              }
            >
              <div className={styles.modelTop}>
                <span className={styles.modelCount}>{models.enabled}</span>
                <span className={styles.modelCountLabel}>{t('个已启用模型')}</span>
              </div>
              {models.defaultModel ? (
                <div className={styles.modelCurrent}>
                  <span className={styles.modelPulse} />
                  <div>
                    <div className={styles.modelName}>{models.defaultModel.name}</div>
                    <div className={styles.modelSub}>
                      {PROVIDER_LABELS[models.defaultModel.provider] ??
                        models.defaultModel.provider}{' '}
                      / {models.defaultModel.model}
                    </div>
                  </div>
                </div>
              ) : (
                <div className={styles.modelEmpty}>
                  {models.enabled > 0
                    ? t(
                        '尚未设置默认推荐模型，可在模型设置中标记默认模型，方便项目关联时优先选择。',
                      )
                    : t(
                        '尚未配置可用模型。未配置时 AI 生成与自愈会回退到确定性 fixture / 规则层。',
                      )}
                </div>
              )}
            </Card>
          </div>
        </div>
      </>
    );
  };

  return (
    <PageContainer
      title={t('工作台')}
      subTitle={t('{greeting}，{userName} · 汇总所有可访问项目的资产、运行与质量数据', {
        greeting: greetingText(t),
        userName,
      })}
      extra={
        <Space wrap>
          <Button onClick={() => history.push('/projects')}>{t('进入项目管理')}</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            {t('创建项目')}
          </Button>
        </Space>
      }
    >
      <div className={styles.page}>
        {renderBody()}
        <CreateProjectModal open={createOpen} onClose={() => setCreateOpen(false)} />
      </div>
    </PageContainer>
  );
}
