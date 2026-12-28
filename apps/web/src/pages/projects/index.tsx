import {
  BranchesOutlined,
  DeleteOutlined,
  EyeOutlined,
  LinkOutlined,
  MoreOutlined,
  PlusOutlined,
  RocketOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { history, useLocation } from '@umijs/max';
import { Alert, Button, Dropdown, Empty, Input, Pagination, Segmented, Skeleton } from 'antd';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { CreateProjectModal } from '@/components/CreateProjectModal';
import { DeleteProjectModal } from '@/components/DeleteProjectModal';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { formatDateTime, useI18n } from '@/i18n';
import { type Project, projectsApi } from '@/services/api';
import styles from './projects.module.css';

type FilterKey = 'all' | 'synced' | 'pending' | 'unlinked';

const CARD_MIN_WIDTH = 255;
const GRID_GAP = 14;
const CARD_HEIGHT = 156;
const PAGE_BOTTOM_RESERVE = 80;
const MIN_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 60;

function computePageSize(width: number, height: number, top: number): number {
  const cols = Math.max(1, Math.floor((width + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP)));
  const rows = Math.max(
    2,
    Math.floor((height - top - PAGE_BOTTOM_RESERVE + GRID_GAP) / (CARD_HEIGHT + GRID_GAP)),
  );
  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, cols * rows));
}

function estimatePageSize(): number {
  if (typeof window === 'undefined') return 20;
  const siderWidth = window.innerWidth >= 992 ? 236 : 0;
  const width = Math.max(320, window.innerWidth - siderWidth - 56);
  return computePageSize(width, window.innerHeight, 140);
}

const ROLE_LABELS: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  member: '成员',
  viewer: '查看者',
};

const MARK_TONES = [styles.markBlue, styles.markViolet, styles.markCyan, styles.markIndigo];

const FLOW_STEPS = ['创建项目', '接入 OpenAPI / Git', '生成用例', '运行测试', '查看报告'];

const SKELETON_SLOTS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'];

function markTone(id: string): string {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return MARK_TONES[sum % MARK_TONES.length];
}

function shortRepoUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
}

function resolveInitialFilter(search: string): FilterKey {
  const value = new URLSearchParams(search).get('status');
  return value === 'synced' || value === 'pending' || value === 'unlinked' ? value : 'all';
}

export default function ProjectsPage() {
  const { t } = useI18n();
  const location = useLocation();
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<FilterKey>(() => resolveInitialFilter(location.search));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(estimatePageSize);
  const gridRef = useRef<HTMLDivElement>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => projectsApi.list({ page: 1, pageSize: 100 }),
  });

  const projects = projectsQuery.data?.items ?? [];

  const stats = useMemo(() => {
    const synced = projects.filter((item) => item.syncStatus === 'synced').length;
    const attention = projects.filter((item) =>
      ['pending', 'failed', 'syncing', 'unscanned'].includes(item.syncStatus ?? ''),
    ).length;
    const unlinked = projects.filter(
      (item) => !item.syncStatus || item.syncStatus === 'unlinked',
    ).length;
    return { total: projects.length, synced, attention, unlinked };
  }, [projects]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return projects.filter((item) => {
      const status = item.syncStatus ?? 'unlinked';
      if (filter === 'synced' && status !== 'synced') return false;
      if (filter === 'pending' && !['pending', 'failed', 'syncing', 'unscanned'].includes(status))
        return false;
      if (filter === 'unlinked' && status !== 'unlinked') return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.repoUrl.toLowerCase().includes(q)
      );
    });
  }, [projects, filter, keyword]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const hasGrid = !projectsQuery.isLoading && !projectsQuery.isError && filtered.length > 0;

  useEffect(() => {
    if (!hasGrid) return;
    const recompute = () => {
      const grid = gridRef.current;
      if (!grid) return;
      const top = grid.getBoundingClientRect().top + window.scrollY;
      const next = computePageSize(grid.clientWidth, window.innerHeight, top);
      setPageSize((prev) => (prev === next ? prev : next));
    };
    recompute();
    const observer = new ResizeObserver(recompute);
    if (gridRef.current) observer.observe(gridRef.current);
    window.addEventListener('resize', recompute);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', recompute);
    };
  }, [hasGrid]);

  const renderContent = () => {
    if (projectsQuery.isError) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('项目列表加载失败')}
          description={(projectsQuery.error as Error)?.message}
          action={
            <Button size="small" onClick={() => void projectsQuery.refetch()}>
              {t('重试')}
            </Button>
          }
        />
      );
    }

    if (projectsQuery.isLoading) {
      return (
        <div className={styles.grid}>
          {SKELETON_SLOTS.map((slot) => (
            <div key={slot} className={styles.skeletonCard}>
              <Skeleton active avatar paragraph={{ rows: 2 }} title={{ width: '55%' }} />
            </div>
          ))}
        </div>
      );
    }

    if (projects.length === 0) {
      return (
        <div className={styles.emptyPanel}>
          <div className={styles.emptyIcon}>
            <RocketOutlined />
          </div>
          <h2 className={styles.emptyTitle}>{t('还没有项目')}</h2>
          <p className={styles.emptyDesc}>
            {t(
              '按以下步骤开始你的第一次测试：创建项目 → 接入 OpenAPI / Git → 生成用例 → 运行并查看报告',
            )}
          </p>
          <ol className={styles.flow}>
            {FLOW_STEPS.map((step, index) => (
              <Fragment key={step}>
                <li className={styles.flowItem}>
                  <span className={styles.flowIndex}>{String(index + 1).padStart(2, '0')}</span>
                  {t(step)}
                </li>
                {index < FLOW_STEPS.length - 1 && (
                  <li aria-hidden="true" className={styles.flowSep} />
                )}
              </Fragment>
            ))}
          </ol>
          <Button
            type="primary"
            size="large"
            icon={<PlusOutlined />}
            onClick={() => setCreateOpen(true)}
          >
            {t('创建第一个项目')}
          </Button>
        </div>
      );
    }

    return (
      <>
        <div className={styles.toolbar}>
          <div className={styles.toolbarLeft}>
            <Input
              className={styles.search}
              allowClear
              prefix={<SearchOutlined />}
              placeholder={t('搜索项目名称、描述或 Git 仓库')}
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setPage(1);
              }}
            />
            <Segmented
              value={filter}
              onChange={(value) => {
                setFilter(value as FilterKey);
                setPage(1);
              }}
              options={[
                {
                  value: 'all',
                  label: (
                    <span className={styles.segLabel}>
                      <i className={`${styles.segDot} ${styles.segDotAll}`} />
                      {t('全部 {count}', { count: stats.total })}
                    </span>
                  ),
                },
                {
                  value: 'synced',
                  label: (
                    <span className={styles.segLabel}>
                      <i className={`${styles.segDot} ${styles.segDotSynced}`} />
                      {t('已同步 {count}', { count: stats.synced })}
                    </span>
                  ),
                },
                {
                  value: 'pending',
                  label: (
                    <span className={styles.segLabel}>
                      <i className={`${styles.segDot} ${styles.segDotPending}`} />
                      {t('待处理 {count}', { count: stats.attention })}
                    </span>
                  ),
                },
                {
                  value: 'unlinked',
                  label: (
                    <span className={styles.segLabel}>
                      <i className={`${styles.segDot} ${styles.segDotUnlinked}`} />
                      {t('未接入 {count}', { count: stats.unlinked })}
                    </span>
                  ),
                },
              ]}
            />
          </div>
          <span className={styles.count}>
            {t('共 {count} 个项目', { count: filtered.length })}
            {safePage > 1
              ? t(' · 第 {page} / {totalPages} 页', { page: safePage, totalPages })
              : ''}
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className={styles.emptyFiltered}>
            <Empty description={t('没有符合筛选条件的项目')}>
              <Button
                onClick={() => {
                  setKeyword('');
                  setFilter('all');
                  setPage(1);
                }}
              >
                {t('重置筛选')}
              </Button>
            </Empty>
          </div>
        ) : (
          <>
            <div className={styles.grid} ref={gridRef}>
              {paged.map((project, index) => (
                <div key={project.id} className={styles.cardShell}>
                  <a
                    href={`/projects/${project.id}`}
                    className={`${styles.card} ${styles.cardWithMenu}`}
                    data-project-card
                    style={{ animationDelay: `${Math.min(index, 11) * 25}ms` }}
                    onClick={(event) => {
                      event.preventDefault();
                      history.push(`/projects/${project.id}`);
                    }}
                  >
                    <div className={styles.cardTop}>
                      <span className={`${styles.mark} ${markTone(project.id)}`} aria-hidden="true">
                        {project.name.trim().slice(0, 1).toUpperCase() || 'P'}
                      </span>
                      <span className={styles.cardHeading}>
                        <span className={styles.cardName} title={project.name}>
                          {project.name}
                        </span>
                        <span className={styles.cardMeta}>
                          <span className={styles.roleChip}>
                            {t(ROLE_LABELS[project.role ?? ''] ?? '成员')}
                          </span>
                          <span>
                            {t('更新于 {time}', { time: formatDateTime(project.updatedAt) })}
                          </span>
                        </span>
                      </span>
                    </div>

                    <p className={styles.cardDesc}>
                      {project.description || t('暂无项目描述，进入项目可补充项目信息。')}
                    </p>

                    <div className={styles.cardFooter}>
                      <span className={styles.repo} title={project.repoUrl || t('未配置仓库')}>
                        {project.repoUrl ? (
                          <>
                            <BranchesOutlined className={styles.repoIcon} />
                            <span>{shortRepoUrl(project.repoUrl)}</span>
                          </>
                        ) : (
                          <>
                            <LinkOutlined className={styles.repoIcon} />
                            <span>{t('未配置 Git 仓库')}</span>
                          </>
                        )}
                      </span>
                      <ProjectSyncTag status={project.syncStatus} sync={project.sync} />
                    </div>
                  </a>
                  <Dropdown
                    trigger={['click']}
                    placement="bottomRight"
                    menu={{
                      items: [
                        {
                          key: 'detail',
                          icon: <EyeOutlined />,
                          label: t('查看详情'),
                        },
                        ...(project.role === 'owner'
                          ? [
                              {
                                key: 'delete',
                                icon: <DeleteOutlined />,
                                label: t('删除项目'),
                                danger: true,
                              },
                            ]
                          : []),
                      ],
                      onClick: ({ key }) => {
                        if (key === 'detail') {
                          history.push(`/projects/${project.id}`);
                        } else if (key === 'delete') {
                          setDeleteTarget(project);
                        }
                      },
                    }}
                  >
                    <Button
                      type="text"
                      size="small"
                      className={styles.cardMore}
                      icon={<MoreOutlined />}
                      aria-label={t('更多操作')}
                    />
                  </Dropdown>
                </div>
              ))}
            </div>

            {filtered.length > pageSize && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Pagination
                  current={safePage}
                  pageSize={pageSize}
                  total={filtered.length}
                  showSizeChanger={false}
                  onChange={(nextPage) => setPage(nextPage)}
                />
              </div>
            )}
          </>
        )}
      </>
    );
  };

  return (
    <PageContainer title={false}>
      <div className={styles.page}>
        <div className={styles.pageHead}>
          <div className={styles.pageHeadTitle}>
            <h1 className={styles.title}>{t('项目管理')}</h1>
            <span className={styles.subtitle}>{t('管理被测系统、代码同步状态与测试资产')}</span>
          </div>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            {t('创建项目')}
          </Button>
        </div>

        {renderContent()}

        <CreateProjectModal open={createOpen} onClose={() => setCreateOpen(false)} />
        <DeleteProjectModal
          open={Boolean(deleteTarget)}
          project={deleteTarget}
          onClose={() => setDeleteTarget(null)}
        />
      </div>
    </PageContainer>
  );
}
