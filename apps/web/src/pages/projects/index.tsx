import {
  ArrowRightOutlined,
  BranchesOutlined,
  CheckCircleOutlined,
  CloudSyncOutlined,
  FolderOpenOutlined,
  LinkOutlined,
  PlusOutlined,
  RocketOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  message,
  Pagination,
  Segmented,
  Skeleton,
} from 'antd';
import { Fragment, useMemo, useState } from 'react';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { t } from '@/i18n';
import { projectsApi } from '@/services/api';
import styles from './projects.module.css';

interface ProjectForm {
  name: string;
  description?: string;
  repoUrl?: string;
}

type FilterKey = 'all' | 'synced' | 'pending' | 'unlinked';

const PAGE_SIZE = 9;

const ROLE_LABELS: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  member: '成员',
  viewer: '查看者',
};

const MARK_TONES = [styles.markBlue, styles.markViolet, styles.markCyan, styles.markIndigo];

const FLOW_STEPS = ['创建项目', '接入 OpenAPI / Git', '生成用例', '运行测试', '查看报告'];

const SKELETON_SLOTS = ['s1', 's2', 's3', 's4', 's5', 's6'];

function markTone(id: string): string {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return MARK_TONES[sum % MARK_TONES.length];
}

function formatUpdated(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<ProjectForm>();
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [page, setPage] = useState(1);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => projectsApi.list({ page: 1, pageSize: 100 }),
  });

  const createMutation = useMutation({
    mutationFn: projectsApi.create,
    onSuccess: (project) => {
      message.success('项目已创建');
      setModalOpen(false);
      form.resetFields();
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      history.push(`/projects/${project.id}`);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const projects = projectsQuery.data?.items ?? [];

  const stats = useMemo(() => {
    const synced = projects.filter((item) => item.syncStatus === 'synced').length;
    const attention = projects.filter((item) =>
      ['pending', 'failed', 'syncing'].includes(item.syncStatus ?? ''),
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
      if (filter === 'pending' && !['pending', 'failed', 'syncing'].includes(status)) return false;
      if (filter === 'unlinked' && status !== 'unlinked') return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.repoUrl.toLowerCase().includes(q)
      );
    });
  }, [projects, filter, keyword]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const openCreateModal = () => setModalOpen(true);

  const renderContent = () => {
    if (projectsQuery.isError) {
      return (
        <Alert
          type="error"
          showIcon
          message="项目列表加载失败"
          description={(projectsQuery.error as Error)?.message}
          action={
            <Button size="small" onClick={() => void projectsQuery.refetch()}>
              重试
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
          <h2 className={styles.emptyTitle}>{t('projects.empty.title')}</h2>
          <p className={styles.emptyDesc}>{t('projects.empty.desc')}</p>
          <ol className={styles.flow}>
            {FLOW_STEPS.map((step, index) => (
              <Fragment key={step}>
                <li className={styles.flowItem}>
                  <span className={styles.flowIndex}>{String(index + 1).padStart(2, '0')}</span>
                  {step}
                </li>
                {index < FLOW_STEPS.length - 1 && (
                  <li aria-hidden="true" className={styles.flowSep} />
                )}
              </Fragment>
            ))}
          </ol>
          <Button type="primary" size="large" icon={<PlusOutlined />} onClick={openCreateModal}>
            {t('projects.empty.create')}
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
              placeholder="搜索项目名称、描述或 Git 仓库"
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
                { label: `全部 ${stats.total}`, value: 'all' },
                { label: `已同步 ${stats.synced}`, value: 'synced' },
                { label: `待处理 ${stats.attention}`, value: 'pending' },
                { label: `未接入 ${stats.unlinked}`, value: 'unlinked' },
              ]}
            />
          </div>
          <span className={styles.count}>
            共 {filtered.length} 个项目{safePage > 1 ? ` · 第 ${safePage} / ${totalPages} 页` : ''}
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className={styles.emptyFiltered}>
            <Empty description="没有符合筛选条件的项目">
              <Button
                onClick={() => {
                  setKeyword('');
                  setFilter('all');
                  setPage(1);
                }}
              >
                重置筛选
              </Button>
            </Empty>
          </div>
        ) : (
          <>
            <div className={styles.grid}>
              {paged.map((project, index) => (
                <a
                  key={project.id}
                  href={`/projects/${project.id}`}
                  className={styles.card}
                  style={{ animationDelay: `${index * 40}ms` }}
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
                          {ROLE_LABELS[project.role ?? ''] ?? '成员'}
                        </span>
                        <span>更新于 {formatUpdated(project.updatedAt)}</span>
                      </span>
                    </span>
                    <ArrowRightOutlined className={styles.cardArrow} />
                  </div>

                  <p className={styles.cardDesc}>
                    {project.description || '暂无项目描述，进入项目可补充项目信息。'}
                  </p>

                  <div className={styles.cardFooter}>
                    <span className={styles.repo} title={project.repoUrl || '未配置仓库'}>
                      {project.repoUrl ? (
                        <>
                          <BranchesOutlined className={styles.repoIcon} />
                          <span>{project.repoUrl}</span>
                        </>
                      ) : (
                        <>
                          <LinkOutlined className={styles.repoIcon} />
                          <span>未配置 Git 仓库</span>
                        </>
                      )}
                    </span>
                    <ProjectSyncTag status={project.syncStatus} sync={project.sync} />
                  </div>
                </a>
              ))}
            </div>

            {filtered.length > PAGE_SIZE && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Pagination
                  current={safePage}
                  pageSize={PAGE_SIZE}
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
    <PageContainer title={false} className="tm-projects-page">
      <div className={styles.page}>
        <section className={styles.hero}>
          <div className={styles.heroContent}>
            <span className={styles.eyebrow}>
              <span className={styles.pulseDot} />
              WORKSPACE · 项目空间
            </span>
            <h1 className={styles.title}>项目管理</h1>
            <p className={styles.subtitle}>管理被测系统、代码同步状态与测试资产</p>
          </div>
          <div className={styles.heroAction}>
            <Button type="primary" size="large" icon={<PlusOutlined />} onClick={openCreateModal}>
              创建项目
            </Button>
          </div>
        </section>

        {projects.length > 0 && (
          <section className={styles.stats} aria-label="项目概览">
            <div className={styles.stat}>
              <span className={`${styles.statIcon} ${styles.statBlue}`}>
                <FolderOpenOutlined />
              </span>
              <span className={styles.statMeta}>
                <span className={styles.statValue}>{stats.total}</span>
                <span className={styles.statLabel}>项目总数</span>
              </span>
            </div>
            <div className={styles.stat}>
              <span className={`${styles.statIcon} ${styles.statViolet}`}>
                <CheckCircleOutlined />
              </span>
              <span className={styles.statMeta}>
                <span className={styles.statValue}>{stats.synced}</span>
                <span className={styles.statLabel}>已同步最新代码</span>
              </span>
            </div>
            <div className={styles.stat}>
              <span className={`${styles.statIcon} ${styles.statAmber}`}>
                <CloudSyncOutlined />
              </span>
              <span className={styles.statMeta}>
                <span className={styles.statValue}>{stats.attention}</span>
                <span className={styles.statLabel}>待处理变更 / 同步异常</span>
              </span>
            </div>
            <div className={styles.stat}>
              <span className={`${styles.statIcon} ${styles.statSlate}`}>
                <LinkOutlined />
              </span>
              <span className={styles.statMeta}>
                <span className={styles.statValue}>{stats.unlinked}</span>
                <span className={styles.statLabel}>未接入 Git 仓库</span>
              </span>
            </div>
          </section>
        )}

        {renderContent()}

        <Modal
          title="创建项目"
          open={modalOpen}
          onCancel={() => setModalOpen(false)}
          onOk={() => form.submit()}
          confirmLoading={createMutation.isPending}
          destroyOnHidden
        >
          <Form<ProjectForm>
            form={form}
            layout="vertical"
            onFinish={(values) => createMutation.mutate(values)}
            requiredMark={false}
          >
            <Form.Item
              label="项目名称"
              name="name"
              rules={[{ required: true, message: '请输入项目名称' }]}
            >
              <Input placeholder="例如：订单系统" maxLength={120} />
            </Form.Item>
            <Form.Item label="描述" name="description">
              <Input.TextArea rows={3} placeholder="可选：项目简介" maxLength={2000} />
            </Form.Item>
            <Form.Item label="Git 仓库地址（可选）" name="repoUrl">
              <Input placeholder="https://github.com/org/repo.git 或本地路径" maxLength={500} />
            </Form.Item>
          </Form>
        </Modal>
      </div>
    </PageContainer>
  );
}
