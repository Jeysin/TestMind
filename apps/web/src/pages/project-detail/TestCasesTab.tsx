import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Drawer,
  Dropdown,
  Empty,
  Form,
  Input,
  type MenuProps,
  Modal,
  message,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import { useEffect, useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { EllipsisText } from '@/components/EllipsisText';
import { formatDateTime, useI18n } from '@/i18n';
import {
  CASE_SCENARIO_VALUES,
  CASE_TYPE_VALUES,
  type EnumOption,
  enumColor,
  enumLabel,
  enumOptions,
  enumTagMeta,
} from '@/i18n/enums';
import {
  assetsApi,
  type CaseDiffEntry,
  type CaseRecentResult,
  type CaseVersionSummary,
  suitesApi,
  systemModelApi,
  type TestCase,
  type TestPlan,
  testCasesApi,
  testPlansApi,
  type UiCaseItem,
  type UiHealEventItem,
  type UiLocatorView,
  uiApi,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { CaseEditorModal, type UiPlatformView } from './UiCaseEditorModal';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

const PLATFORM_LABELS: Record<string, string> = {
  web: 'Web',
  electron: 'Electron',
  windows: 'Windows',
};

const HEALTH_META: Record<string, { label: string; color: string }> = {
  healthy: { label: '健康', color: 'green' },
  flaky: { label: 'flaky', color: 'gold' },
  needs_maintenance: { label: '需维护', color: 'red' },
};

const HEAL_STATUS_META: Record<string, { label: string; color: string }> = {
  healed: { label: '已自愈', color: 'green' },
  failed: { label: '自愈失败', color: 'red' },
  blocked: { label: '护栏拦截', color: 'orange' },
};

const STEP_ACTION_LABELS: Record<string, string> = {
  goto: '打开页面',
  click: '点击',
  fill: '输入',
  select: '选择',
  press: '按键',
  check: '勾选',
  uncheck: '取消勾选',
  hover: '悬停',
  waitFor: '等待元素',
  switchWindow: '切换窗口',
  assertWindow: '断言窗口标题',
  assertVisible: '断言可见',
  assertHidden: '断言隐藏',
  assertText: '断言文本',
  assertValue: '断言输入值',
  assertUrl: '断言地址',
  assertEnabled: '断言可用',
};

type Translate = (key: string, vars?: Record<string, unknown>) => string;

function isUiCase(testCase: Pick<TestCase, 'type'>): boolean {
  return testCase.type === 'ui_web' || testCase.type === 'ui_desktop';
}

function scenarioOptionRender(option: { data: unknown }) {
  const data = option.data as EnumOption;
  return (
    <div>
      <div>{data.label}</div>
      {data.description && (
        <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>{data.description}</div>
      )}
    </div>
  );
}

function formatValue(value: unknown): string {
  if (value === undefined) return '-';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function locatorLabel(locator: UiLocatorView | null | undefined, t: Translate): string {
  if (!locator) return t('(无)');
  const strategy = locator.strategy;
  if (strategy === 'role') {
    return `role=${locator.role ?? '?'}[name="${locator.name ?? ''}"]`;
  }
  const value = locator.value ?? locator.name ?? '';
  if (strategy === 'testid') return `testid="${value}"`;
  if (strategy === 'automationId') return `automationId="${value}"`;
  return `${strategy}="${value}"`;
}

function layerLabel(layer: number, t: Translate): string {
  if (layer === 1) return t('L1 候选回退');
  if (layer === 2) return t('L2 可访问性树');
  if (layer === 3) return t('L3 AI 语义');
  return t('护栏 / 非自愈');
}

function layerColor(layer: number): string {
  if (layer === 1) return 'blue';
  if (layer === 2) return 'cyan';
  if (layer === 3) return 'purple';
  return 'orange';
}

function toUiCaseItem(record: TestCase): UiCaseItem {
  return {
    id: record.id,
    projectId: record.projectId,
    type: record.type,
    name: record.name,
    description: record.description,
    method: record.method,
    path: record.path,
    scenario: record.scenario,
    steps: record.steps ?? [],
    platform: record.platform || (record.type === 'ui_desktop' ? 'electron' : 'web'),
    request: (record.request ?? {}) as UiCaseItem['request'],
    status: record.status,
    version: record.version,
    source: record.source,
    confidence: record.confidence,
    tags: record.tags ?? [],
    runCount: record.runCount ?? 0,
    passCount: record.passCount ?? 0,
    lastRunStatus: record.lastRunStatus,
    lastVerifiedAt: record.lastVerifiedAt,
    healCount: record.healCount ?? 0,
    consecutiveHealCount: record.consecutiveHealCount ?? 0,
    uiHealthStatus: record.uiHealthStatus ?? 'healthy',
    lastHealedAt: record.lastHealedAt ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

interface CaseFormValues {
  name: string;
  description?: string;
  method: string;
  path: string;
  scenario: string;
  tags?: string[];
  planIds?: string[];
  requestText: string;
  assertionsText: string;
  variablesText: string;
  scriptsPre?: string;
  scriptsPost?: string;
  extractionsText?: string;
  changeSummary?: string;
}

type CaseDrawerTab = 'basic' | 'request' | 'assertions' | 'scripts' | 'history' | 'runtime';

const METHOD_COLORS: Record<string, string> = {
  GET: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'gold',
  DELETE: 'red',
};

const JSON_TEXT_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  lineHeight: 1.6,
};

export function TestCasesTab({
  projectId,
  role,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  onNavigateTab?: (key: string) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [typeFilter, setTypeFilter] = useState<string | undefined>();
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [scenarioFilter, setScenarioFilter] = useState<string | undefined>();
  const [qFilter, setQFilter] = useState<string | undefined>();
  const [tagInput, setTagInput] = useState('');
  const [tagFilter, setTagFilter] = useState<string | undefined>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerCase, setDrawerCase] = useState<TestCase | null>(null);
  const [drawerTab, setDrawerTab] = useState<CaseDrawerTab>('basic');
  const [uiEditorOpen, setUiEditorOpen] = useState(false);
  const [uiEditing, setUiEditing] = useState<UiCaseItem | null>(null);
  const [planCase, setPlanCase] = useState<TestCase | null>(null);
  const [planValues, setPlanValues] = useState<string[]>([]);
  const [suiteCase, setSuiteCase] = useState<TestCase | null>(null);
  const [suiteSelection, setSuiteSelection] = useState<string[]>([]);
  const [diffFrom, setDiffFrom] = useState<number | undefined>();
  const [diffTo, setDiffTo] = useState<number | undefined>();
  const [exporting, setExporting] = useState<'json' | 'yaml' | null>(null);
  const [apiGenEndpointRefs, setApiGenEndpointRefs] = useState<string[]>([]);
  const [apiGenEndpointSearch, setApiGenEndpointSearch] = useState('');
  const [form] = Form.useForm<CaseFormValues>();

  const casesQuery = useQuery({
    queryKey: [
      'project',
      projectId,
      'test-cases',
      typeFilter,
      statusFilter,
      scenarioFilter,
      qFilter,
      tagFilter,
    ],
    queryFn: () =>
      testCasesApi.list(projectId, {
        pageSize: 100,
        ...(typeFilter ? { type: typeFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(scenarioFilter ? { scenario: scenarioFilter } : {}),
        ...(qFilter ? { q: qFilter } : {}),
        ...(tagFilter ? { tag: tagFilter } : {}),
      }),
  });
  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const plansQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans'],
    queryFn: () => testPlansApi.list(projectId),
  });
  const suitesQuery = useQuery({
    queryKey: ['project', projectId, 'suites'],
    queryFn: () => suitesApi.list(projectId),
    enabled: Boolean(suiteCase),
  });
  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);
  const hasModel = Boolean(modelQuery.data?.model);

  useEffect(() => {
    if (!suiteCase || !suitesQuery.data) return;
    setSuiteSelection(
      suitesQuery.data.items
        .filter((suite) => (suite.caseIds ?? []).includes(suiteCase.id))
        .map((suite) => suite.id),
    );
  }, [suiteCase, suitesQuery.data]);

  const detailQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', drawerCase?.id, 'detail'],
    queryFn: () => testCasesApi.get(projectId, drawerCase?.id as string),
    enabled: Boolean(drawerCase),
  });

  const versions = detailQuery.data?.versions ?? [];
  const activeTo = diffTo ?? versions[0]?.version;
  const activeFrom =
    diffFrom ??
    (versions.length > 1 ? versions[versions.length - 1].version : versions[0]?.version);

  const diffQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', drawerCase?.id, 'diff', activeFrom, activeTo],
    queryFn: () =>
      testCasesApi.diff(
        projectId,
        drawerCase?.id as string,
        activeFrom as number,
        activeTo as number,
      ),
    enabled: Boolean(drawerCase && activeFrom && activeTo && activeFrom !== activeTo),
  });

  const healEventsQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', drawerCase?.id, 'heal-events'],
    queryFn: () => uiApi.listHealEvents(projectId, { caseId: drawerCase?.id, limit: 50 }),
    enabled: Boolean(drawerCase && isUiCase(drawerCase) && drawerTab === 'runtime'),
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
    queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
    queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
  }

  const saveMutation = useMutation({
    mutationFn: (values: CaseFormValues) => {
      let request: Record<string, unknown>;
      let assertions: Array<Record<string, unknown>>;
      let variables: Array<Record<string, unknown>>;
      let extractions: Array<Record<string, unknown>> = [];
      try {
        request = JSON.parse(values.requestText || '{}') as Record<string, unknown>;
        assertions = JSON.parse(values.assertionsText || '[]') as Array<Record<string, unknown>>;
        variables = JSON.parse(values.variablesText || '[]') as Array<Record<string, unknown>>;
        extractions = JSON.parse(values.extractionsText || '[]') as Array<Record<string, unknown>>;
      } catch {
        throw new Error(t('请求、断言、变量与提取规则必须是合法 JSON'));
      }
      const base = {
        name: values.name,
        description: values.description ?? '',
        method: values.method,
        path: values.path,
        scenario: values.scenario,
        tags: values.tags ?? [],
        planIds: values.planIds ?? [],
        request,
        assertions,
        variables,
        scripts: {
          ...(values.scriptsPre ? { pre: values.scriptsPre } : {}),
          ...(values.scriptsPost ? { post: values.scriptsPost } : {}),
        },
        extractions,
      };
      if (!drawerCase) {
        return testCasesApi.create(projectId, base);
      }
      return testCasesApi.update(projectId, drawerCase.id, {
        ...base,
        ...(values.changeSummary ? { changeSummary: values.changeSummary } : {}),
      });
    },
    onSuccess: (saved) => {
      message.success(
        drawerCase
          ? t('用例已保存（当前版本 v{version}）', { version: saved.version })
          : t('接口用例已创建'),
      );
      closeCaseDrawer();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({
      caseId,
      action,
    }: {
      caseId: string;
      action: 'approve' | 'reject' | 'archive' | 'restore';
    }) => {
      if (action === 'approve') return testCasesApi.approve(projectId, caseId);
      if (action === 'reject') return testCasesApi.reject(projectId, caseId);
      if (action === 'archive') return testCasesApi.archive(projectId, caseId);
      return testCasesApi.restore(projectId, caseId);
    },
    onSuccess: (_data, variables) => {
      message.success(t('用例状态已更新'));
      const nextStatus: TestCase['status'] =
        variables.action === 'approve'
          ? 'approved'
          : variables.action === 'reject'
            ? 'rejected'
            : variables.action === 'archive'
              ? 'archived'
              : 'draft';
      setDrawerCase((prev) =>
        prev && prev.id === variables.caseId ? { ...prev, status: nextStatus } : prev,
      );
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const bulkApproveMutation = useMutation({
    mutationFn: () => testCasesApi.bulkApprove(projectId),
    onSuccess: (result) => {
      message.success(t('已采纳 {count} 条草稿用例', { count: result.approved }));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (caseId: string) => testCasesApi.remove(projectId, caseId),
    onSuccess: () => {
      message.success(t('用例已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: ({ caseId, version }: { caseId: string; version: number }) =>
      testCasesApi.rollback(projectId, caseId, version),
    onSuccess: (updated) => {
      message.success(t('已回滚，生成新版本 v{version}', { version: updated.version }));
      setDiffFrom(undefined);
      setDiffTo(undefined);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const planMutation = useMutation({
    mutationFn: () => {
      if (!planCase) throw new Error('No case selected');
      return testCasesApi.update(projectId, planCase.id, { planIds: planValues });
    },
    onSuccess: () => {
      message.success(t('关联计划已更新'));
      setPlanCase(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const suiteMutation = useMutation({
    mutationFn: async () => {
      if (!suiteCase) return 0;
      const allSuites = suitesQuery.data?.items ?? [];
      let updated = 0;
      for (const suite of allSuites) {
        const currentIds = suite.caseIds ?? [];
        const hasCase = currentIds.includes(suiteCase.id);
        const shouldHave = suiteSelection.includes(suite.id);
        if (hasCase === shouldHave) continue;
        const nextIds = shouldHave
          ? [...currentIds, suiteCase.id]
          : currentIds.filter((id) => id !== suiteCase.id);
        await suitesApi.update(projectId, suite.id, { caseIds: nextIds });
        updated += 1;
      }
      return updated;
    },
    onSuccess: (updated) => {
      message.success(
        updated > 0
          ? t('已更新 {count} 个套件的用例归属', { count: updated })
          : t('套件归属未变化'),
      );
      setSuiteCase(null);
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'suites'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  function closeCaseDrawer() {
    setDrawerOpen(false);
    setDrawerCase(null);
  }

  const openCreateCase = () => {
    setDrawerCase(null);
    setDrawerTab('basic');
    setDiffFrom(undefined);
    setDiffTo(undefined);
    form.resetFields();
    form.setFieldsValue({
      name: '',
      description: '',
      method: 'GET',
      path: '/',
      scenario: 'positive',
      tags: [],
      planIds: [],
      requestText: JSON.stringify({ pathParams: {}, query: {}, headers: {}, auth: true }, null, 2),
      assertionsText: JSON.stringify([{ type: 'status', expected: 200 }], null, 2),
      variablesText: '[]',
      scriptsPre: '',
      scriptsPost: '',
      extractionsText: '[]',
      changeSummary: '',
    });
    setDrawerOpen(true);
  };

  const openCaseDrawer = (testCase: TestCase, tab: CaseDrawerTab = 'basic') => {
    if (isUiCase(testCase) && tab === 'basic') {
      setUiEditing(toUiCaseItem(testCase));
      setUiEditorOpen(true);
      return;
    }
    setDrawerCase(testCase);
    setDrawerTab(tab);
    setDiffFrom(undefined);
    setDiffTo(undefined);
    form.setFieldsValue({
      name: testCase.name,
      description: testCase.description,
      method: testCase.method,
      path: testCase.path,
      scenario: testCase.scenario,
      tags: testCase.tags ?? [],
      planIds: testCase.planIds ?? (testCase.planId ? [testCase.planId] : []),
      requestText: JSON.stringify(testCase.request ?? {}, null, 2),
      assertionsText: JSON.stringify(testCase.assertions ?? [], null, 2),
      variablesText: JSON.stringify(testCase.variables ?? [], null, 2),
      scriptsPre: testCase.scripts?.pre ?? '',
      scriptsPost: testCase.scripts?.post ?? '',
      extractionsText: JSON.stringify(testCase.extractions ?? [], null, 2),
      changeSummary: '',
    });
    setDrawerOpen(true);
  };

  const openPlanModal = (testCase: TestCase) => {
    setPlanCase(testCase);
    setPlanValues(testCase.planIds ?? (testCase.planId ? [testCase.planId] : []));
  };

  const openSuiteModal = (testCase: TestCase) => {
    setSuiteCase(testCase);
    setSuiteSelection([]);
  };

  const handleExport = async (format: 'json' | 'yaml') => {
    setExporting(format);
    try {
      const filename = await assetsApi.export(projectId, {
        format,
        includeVersions: true,
        ...(typeFilter ? { type: typeFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(tagFilter ? { tag: tagFilter } : {}),
      });
      message.success(t('已导出 {filename}', { filename }));
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setExporting(null);
    }
  };

  const moreMenuItems = (record: TestCase): MenuProps['items'] => [
    {
      key: 'plan',
      label: t('关联计划'),
      disabled: !canEdit,
      onClick: () => openPlanModal(record),
    },
    {
      key: 'suite',
      label: t('加入套件'),
      disabled: !canEdit,
      onClick: () => openSuiteModal(record),
    },
    {
      key: 'results',
      label: t('查看运行结果'),
      onClick: () => openCaseDrawer(record, 'runtime'),
    },
    { type: 'divider' },
    record.status === 'archived'
      ? {
          key: 'restore',
          label: t('恢复'),
          disabled: !canEdit,
          onClick: () => statusMutation.mutate({ caseId: record.id, action: 'restore' }),
        }
      : {
          key: 'archive',
          label: t('归档'),
          disabled: !canEdit,
          onClick: () => statusMutation.mutate({ caseId: record.id, action: 'archive' }),
        },
  ];

  const cases = casesQuery.data?.items ?? [];
  const plans: TestPlan[] = plansQuery.data?.items ?? [];
  const planNameById = new Map(plans.map((plan) => [plan.id, plan.name]));
  const suites = suitesQuery.data?.items ?? [];
  const recentResults = detailQuery.data?.recentResults ?? [];
  const modelEndpoints = modelQuery.data?.model?.endpoints ?? [];
  const endpointRefOf = (endpoint: { method: string; path: string }) =>
    `${endpoint.method} ${endpoint.path}`;
  const endpointSearchText = apiGenEndpointSearch.trim().toLowerCase();
  const filteredModelEndpoints = endpointSearchText
    ? modelEndpoints.filter((endpoint) => {
        const ref = endpointRefOf(endpoint).toLowerCase();
        const summary = (endpoint.summary ?? '').toLowerCase();
        return ref.includes(endpointSearchText) || summary.includes(endpointSearchText);
      })
    : modelEndpoints;

  const toggleEndpointRef = (ref: string, checked: boolean) => {
    setApiGenEndpointRefs((prev) =>
      checked ? (prev.includes(ref) ? prev : [...prev, ref]) : prev.filter((item) => item !== ref),
    );
  };

  const selectAllFilteredEndpoints = () => {
    setApiGenEndpointRefs((prev) => {
      const merged = new Set(prev);
      for (const endpoint of filteredModelEndpoints) merged.add(endpointRefOf(endpoint));
      return [...merged];
    });
  };

  const planStatusLabel = (status: string): string => enumLabel('planStatus', status, t);
  const caseTypeOptions = enumOptions('caseType', t, { values: CASE_TYPE_VALUES });
  const caseStatusOptions = enumOptions('caseStatus', t);
  const scenarioFilterOptions = enumOptions('scenario', t, {
    values: CASE_SCENARIO_VALUES,
    includeUnknown: [scenarioFilter, ...cases.map((item) => item.scenario)],
  });
  const caseScenarioOptions = enumOptions('scenario', t, {
    values: CASE_SCENARIO_VALUES,
    includeUnknown: drawerCase ? [drawerCase.scenario] : [],
  });

  const openUiEditorFromDrawer = () => {
    if (!drawerCase) return;
    const target = drawerCase;
    closeCaseDrawer();
    setUiEditing(toUiCaseItem(target));
    setUiEditorOpen(true);
  };

  const renderUiCaseBasic = () => {
    if (!drawerCase) return null;
    const planIds = drawerCase.planIds ?? (drawerCase.planId ? [drawerCase.planId] : []);
    return (
      <div>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('UI 自动化用例使用结构化编辑器维护步骤与定位器，可点击下方按钮进入编辑。')}
        />
        <Space wrap style={{ marginBottom: 12 }}>
          <Button type="primary" disabled={!canEdit} onClick={openUiEditorFromDrawer}>
            {t('编辑 UI 用例')}
          </Button>
        </Space>
        <Descriptions size="small" bordered column={2}>
          <Descriptions.Item label={t('用例名称')} span={2}>
            {drawerCase.name}
          </Descriptions.Item>
          <Descriptions.Item label={t('场景类型')}>
            <Tag color={enumColor('scenario', drawerCase.scenario)}>
              {enumLabel('scenario', drawerCase.scenario, t)}
            </Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('平台')}>
            {PLATFORM_LABELS[drawerCase.platform ?? ''] ?? drawerCase.platform ?? '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('入口 / 路径')} span={2}>
            {drawerCase.path || '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('描述')} span={2}>
            {drawerCase.description || '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('标签')} span={2}>
            {(drawerCase.tags ?? []).length > 0
              ? (drawerCase.tags ?? []).map((tag) => (
                  <Tag key={tag} color="geekblue">
                    {tag}
                  </Tag>
                ))
              : '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('步骤数')}>
            {t('{count} 步', { count: drawerCase.steps?.length ?? 0 })}
          </Descriptions.Item>
          <Descriptions.Item label={t('关联计划')}>
            {planIds.length > 0
              ? planIds.map((planId) => (
                  <Tag key={planId} color="geekblue">
                    {planNameById.get(planId) ?? t('已关联计划')}
                  </Tag>
                ))
              : '-'}
          </Descriptions.Item>
        </Descriptions>
      </div>
    );
  };

  const renderCaseHistory = () => {
    if (!drawerCase) return null;
    if (detailQuery.isLoading) {
      return (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      );
    }
    return (
      <div>
        <Descriptions size="small" bordered column={3} style={{ marginBottom: 12 }}>
          <Descriptions.Item label={t('当前版本')}>
            v{detailQuery.data?.version ?? drawerCase.version ?? 1}
          </Descriptions.Item>
          <Descriptions.Item label={t('累计执行')}>
            {t('{count} 次', { count: detailQuery.data?.runCount ?? 0 })}
          </Descriptions.Item>
          <Descriptions.Item label={t('稳定性')}>
            {Math.round((detailQuery.data?.stabilityScore ?? 0) * 100)}%
          </Descriptions.Item>
        </Descriptions>

        <Table<CaseVersionSummary>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={versions}
          style={{ marginBottom: 16 }}
          columns={[
            {
              title: t('版本'),
              dataIndex: 'version',
              width: 70,
              render: (value: number) => <Tag>v{value}</Tag>,
            },
            { title: t('变更说明'), dataIndex: 'changeSummary' },
            {
              title: t('时间'),
              dataIndex: 'createdAt',
              width: 180,
              render: (value: string) => formatDateTime(value),
            },
            {
              title: t('操作'),
              width: 150,
              render: (_, record) =>
                canEdit && record.version !== detailQuery.data?.version ? (
                  <Popconfirm
                    title={t('确定回滚到 v{version}？将生成一个新版本', {
                      version: record.version,
                    })}
                    onConfirm={() =>
                      rollbackMutation.mutate({ caseId: drawerCase.id, version: record.version })
                    }
                  >
                    <Button type="link" size="small">
                      {t('回滚到此版本')}
                    </Button>
                  </Popconfirm>
                ) : null,
            },
          ]}
        />

        <Space style={{ marginBottom: 8 }} wrap>
          <span>{t('版本对比：')}</span>
          <Select
            style={{ width: 100 }}
            value={activeFrom}
            onChange={setDiffFrom}
            options={versions.map((item) => ({
              value: item.version,
              label: `v${item.version}`,
            }))}
          />
          <span>→</span>
          <Select
            style={{ width: 100 }}
            value={activeTo}
            onChange={setDiffTo}
            options={versions.map((item) => ({
              value: item.version,
              label: `v${item.version}`,
            }))}
          />
        </Space>
        <Table<CaseDiffEntry>
          rowKey={(record) => `${record.path}-${record.kind}`}
          size="small"
          pagination={false}
          loading={diffQuery.isLoading}
          dataSource={activeFrom === activeTo ? [] : (diffQuery.data?.changes ?? [])}
          scroll={{ x: 760 }}
          columns={[
            { title: t('字段路径'), dataIndex: 'path', width: 220 },
            {
              title: t('变更'),
              dataIndex: 'kind',
              width: 90,
              render: (value: string) => {
                const meta = enumTagMeta('diffKind', value, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
            {
              title: t('变更前'),
              dataIndex: 'before',
              render: (value: unknown) => (
                <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
              ),
            },
            {
              title: t('变更后'),
              dataIndex: 'after',
              render: (value: unknown) => (
                <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
              ),
            },
          ]}
        />
      </div>
    );
  };

  const renderCaseRuntime = () => {
    if (!drawerCase) return null;
    return (
      <div>
        {isUiCase(drawerCase) && (
          <Space wrap style={{ marginBottom: 12 }}>
            <Tag color={enumColor('caseType', drawerCase.type)}>
              {enumLabel('caseType', drawerCase.type, t)}
            </Tag>
            {drawerCase.platform && (
              <Tag>{PLATFORM_LABELS[drawerCase.platform] ?? drawerCase.platform}</Tag>
            )}
            <Tag color={HEALTH_META[drawerCase.uiHealthStatus ?? 'healthy']?.color}>
              {t(
                HEALTH_META[drawerCase.uiHealthStatus ?? 'healthy']?.label ??
                  drawerCase.uiHealthStatus ??
                  '',
              )}
            </Tag>
            <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
              {t('累计自愈 {total} 次 · 连续自愈 {consecutive} 次', {
                total: drawerCase.healCount ?? 0,
                consecutive: drawerCase.consecutiveHealCount ?? 0,
              })}
            </span>
            {onNavigateTab && (
              <Button
                type="link"
                size="small"
                onClick={() => {
                  closeCaseDrawer();
                  onNavigateTab('ui');
                }}
              >
                {t('前往 UI 自动化查看自愈建议与指标')}
              </Button>
            )}
          </Space>
        )}
        <Table<CaseRecentResult>
          rowKey="id"
          size="small"
          pagination={false}
          loading={detailQuery.isLoading}
          dataSource={recentResults}
          title={() => t('最近执行记录')}
          locale={{ emptyText: t('暂无执行记录') }}
          columns={[
            {
              title: t('状态'),
              dataIndex: 'status',
              width: 100,
              render: (value: string, record) => {
                const meta = enumTagMeta('resultStatus', value, t);
                return (
                  <Space size={4}>
                    <Tag color={meta.color}>{meta.label}</Tag>
                    {record.healed && <Tag color="cyan">{t('自愈')}</Tag>}
                  </Space>
                );
              },
            },
            { title: t('运行'), dataIndex: 'runName', ellipsis: true },
            {
              title: t('耗时'),
              dataIndex: 'durationMs',
              width: 90,
              render: (value: number) => `${value}ms`,
            },
            {
              title: t('时间'),
              dataIndex: 'executedAt',
              width: 180,
              render: (value: string) => formatDateTime(value),
            },
            {
              title: t('失败原因'),
              dataIndex: 'error',
              render: (value: string | null, record) => {
                if (value) return value;
                const failed = (record.assertionResults ?? []).filter(
                  (item) => (item as { passed?: boolean }).passed === false,
                ) as Array<{ message?: string }>;
                return failed.map((item) => item.message ?? t('断言失败')).join('; ') || '-';
              },
            },
          ]}
        />
        {isUiCase(drawerCase) && (
          <Table<UiHealEventItem>
            rowKey="id"
            size="small"
            pagination={false}
            loading={healEventsQuery.isLoading}
            dataSource={healEventsQuery.data?.items ?? []}
            title={() => t('自愈记录')}
            locale={{ emptyText: t('暂无自愈记录') }}
            style={{ marginTop: 16 }}
            scroll={{ x: 900 }}
            columns={[
              {
                title: t('时间'),
                dataIndex: 'createdAt',
                width: 170,
                render: (value: string) => formatDateTime(value),
              },
              {
                title: t('步骤'),
                width: 160,
                render: (_, record) =>
                  t('步骤 {index} · {action}', {
                    index: record.stepIndex + 1,
                    action: t(STEP_ACTION_LABELS[record.stepAction] ?? record.stepAction),
                  }),
              },
              {
                title: t('层级'),
                dataIndex: 'layer',
                width: 130,
                render: (value: number) => (
                  <Tag color={layerColor(value)}>{layerLabel(value, t)}</Tag>
                ),
              },
              {
                title: t('状态'),
                dataIndex: 'status',
                width: 100,
                render: (value: string) => (
                  <Tag color={HEAL_STATUS_META[value]?.color}>
                    {t(HEAL_STATUS_META[value]?.label ?? value)}
                  </Tag>
                ),
              },
              {
                title: t('定位器变更'),
                render: (_, record) => (
                  <div style={{ fontSize: 12 }}>
                    {record.newLocator ? (
                      <>
                        <code style={{ color: 'var(--tm-text-tertiary)' }}>
                          {locatorLabel(record.oldLocator, t)}
                        </code>
                        <br />→{' '}
                        <code style={{ color: '#1677ff' }}>
                          {locatorLabel(record.newLocator, t)}
                        </code>
                      </>
                    ) : (
                      <span>{record.reason}</span>
                    )}
                  </div>
                ),
              },
              {
                title: t('置信度'),
                dataIndex: 'confidence',
                width: 80,
                render: (value: number) => value.toFixed(2),
              },
            ]}
          />
        )}
      </div>
    );
  };

  return (
    <div>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input.Search
          allowClear
          placeholder={t('搜索名称 / 描述 / 路径')}
          style={{ width: 220 }}
          onSearch={(value) => setQFilter(value.trim() || undefined)}
        />
        <Segmented
          value={typeFilter ?? 'all'}
          onChange={(value) => {
            const next = String(value);
            setTypeFilter(next === 'all' ? undefined : next);
            setScenarioFilter(undefined);
          }}
          options={[
            { value: 'all', label: t('全部') },
            ...caseTypeOptions.map((item) => ({ value: item.value, label: item.label })),
          ]}
        />
        <Select
          allowClear
          placeholder={t('状态')}
          style={{ width: 130 }}
          value={statusFilter}
          onChange={setStatusFilter}
          options={caseStatusOptions.map((item) => ({ value: item.value, label: item.label }))}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder={t('场景类型')}
          style={{ width: 170 }}
          value={scenarioFilter}
          onChange={setScenarioFilter}
          options={scenarioFilterOptions}
        />
        <Input
          allowClear
          placeholder={t('标签筛选（回车确认）')}
          style={{ width: 190 }}
          value={tagInput}
          onChange={(event) => {
            setTagInput(event.target.value);
            if (!event.target.value) setTagFilter(undefined);
          }}
          onPressEnter={() => setTagFilter(tagInput.trim() || undefined)}
        />
      </Space>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" disabled={!canEdit} onClick={openCreateCase}>
          {t('新建接口用例')}
        </Button>
        <Button
          disabled={!canEdit}
          onClick={() => {
            setUiEditing(null);
            setUiEditorOpen(true);
          }}
        >
          {t('新建 UI 用例')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成接口用例')}
          title={t('AI 生成接口用例')}
          description={t(
            'AI 将基于所选接口与当前系统模型生成可执行接口用例；请先选择目标接口，并可补充关注重点、场景或风格要求。',
          )}
          disabled={!canEdit || !hasModel || modelEndpoints.length === 0 || hasActiveTask}
          loading={createTask.isPending}
          okDisabled={apiGenEndpointRefs.length === 0}
          onOpenChange={(open) => {
            if (open) {
              setApiGenEndpointRefs([]);
              setApiGenEndpointSearch('');
            }
          }}
          extra={
            <div style={{ marginBottom: 16 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 6,
                }}
              >
                <span style={{ fontWeight: 600 }}>{t('选择要生成用例的接口')}</span>
                <Space size={4}>
                  <Button size="small" type="link" onClick={selectAllFilteredEndpoints}>
                    {t('全选')}
                  </Button>
                  <Button size="small" type="link" onClick={() => setApiGenEndpointRefs([])}>
                    {t('清空')}
                  </Button>
                  <span
                    style={{
                      fontSize: 12,
                      color: 'var(--tm-text-tertiary)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {t('已选 {selected} / {total} 个接口', {
                      selected: apiGenEndpointRefs.length,
                      total: modelEndpoints.length,
                    })}
                  </span>
                </Space>
              </div>
              <Input
                allowClear
                placeholder={t('搜索接口方法、路径或说明')}
                value={apiGenEndpointSearch}
                onChange={(event) => setApiGenEndpointSearch(event.target.value)}
                style={{ marginBottom: 8 }}
              />
              <div
                style={{
                  maxHeight: 260,
                  overflowY: 'auto',
                  border: '1px solid var(--tm-border)',
                  borderRadius: 10,
                  padding: '2px 10px',
                  background: 'var(--tm-surface-subtle)',
                }}
              >
                {filteredModelEndpoints.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t('没有匹配的接口')}
                    style={{ margin: '12px 0' }}
                  />
                ) : (
                  filteredModelEndpoints.map((endpoint, index) => {
                    const ref = endpointRefOf(endpoint);
                    const inputId = `api-gen-endpoint-${index}`;
                    return (
                      <label
                        key={ref}
                        htmlFor={inputId}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '7px 2px',
                          cursor: 'pointer',
                          borderBottom: '1px solid var(--tm-border-subtle)',
                        }}
                      >
                        <Checkbox
                          id={inputId}
                          checked={apiGenEndpointRefs.includes(ref)}
                          onChange={(event) => toggleEndpointRef(ref, event.target.checked)}
                        />
                        <Tag
                          color={METHOD_COLORS[endpoint.method] ?? 'default'}
                          style={{ marginInlineEnd: 0, flexShrink: 0 }}
                        >
                          {endpoint.method}
                        </Tag>
                        <span
                          title={endpoint.path}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                            fontSize: 12.5,
                          }}
                        >
                          {endpoint.path}
                        </span>
                        {endpoint.summary && (
                          <span
                            title={endpoint.summary}
                            style={{
                              maxWidth: 180,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: 12,
                              color: 'var(--tm-text-tertiary)',
                              flexShrink: 0,
                            }}
                          >
                            {endpoint.summary}
                          </span>
                        )}
                      </label>
                    );
                  })
                )}
              </div>
              <div
                style={{
                  marginTop: 6,
                  fontSize: 12,
                  color: 'var(--tm-text-secondary)',
                }}
              >
                {t('仅针对所选接口生成用例；未选择的接口不会调用 AI 生成。')}
              </div>
            </div>
          }
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'api_cases',
              endpointRefs: apiGenEndpointRefs,
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        <Button
          disabled={!canEdit}
          loading={bulkApproveMutation.isPending}
          onClick={() => bulkApproveMutation.mutate()}
        >
          {t('一键采纳全部草稿')}
        </Button>
        <Button loading={exporting === 'json'} onClick={() => void handleExport('json')}>
          {t('导出 JSON')}
        </Button>
        <Button loading={exporting === 'yaml'} onClick={() => void handleExport('yaml')}>
          {t('导出 YAML')}
        </Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('共 {total} 条', { total: cases.length })}
        </span>
      </Space>

      <AiGenerationProgress projectId={projectId} tasks={tasks} type="api_cases" />

      <Table<TestCase>
        rowKey="id"
        loading={casesQuery.isLoading}
        dataSource={cases}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1520 }}
        columns={[
          {
            title: t('类型'),
            dataIndex: 'type',
            width: 88,
            render: (value: string, record) => {
              const meta = enumTagMeta('caseType', value, t);
              return (
                <div>
                  <Tag color={meta.color}>{meta.label}</Tag>
                  {isUiCase(record) && record.platform && (
                    <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                      {PLATFORM_LABELS[record.platform] ?? record.platform}
                    </div>
                  )}
                </div>
              );
            },
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 84,
            render: (value: string) => {
              const meta = enumTagMeta('caseStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('场景类型'),
            dataIndex: 'scenario',
            width: 100,
            render: (value: string) => (
              <Tag color={enumColor('scenario', value)}>{enumLabel('scenario', value, t)}</Tag>
            ),
          },
          {
            title: t('接口 / 流程'),
            width: 240,
            render: (_, record) => {
              const targetPath = record.path || '/';
              return isUiCase(record) ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  <Tag color="purple" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                    UI
                  </Tag>
                  <EllipsisText title={targetPath} style={{ flex: 1, minWidth: 0 }}>
                    {targetPath}
                  </EllipsisText>
                  <Tag style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                    {t('{count} 步', { count: record.steps?.length ?? 0 })}
                  </Tag>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  <Tag color="blue" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                    {record.method}
                  </Tag>
                  <EllipsisText title={targetPath} style={{ flex: 1, minWidth: 0 }}>
                    {targetPath}
                  </EllipsisText>
                </div>
              );
            },
          },
          {
            title: t('用例'),
            width: 280,
            render: (_, record) => {
              const rationale = (record.validationReport as { rationale?: string } | undefined)
                ?.rationale;
              return (
                <div style={{ minWidth: 0 }}>
                  <Tooltip
                    title={
                      rationale || record.description ? (
                        <div>
                          <div>{record.name}</div>
                          <div style={{ marginTop: 4, opacity: 0.85 }}>
                            {rationale ?? record.description}
                          </div>
                        </div>
                      ) : (
                        record.name
                      )
                    }
                  >
                    <span
                      style={{
                        display: 'block',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {record.name}
                    </span>
                  </Tooltip>
                  <div style={{ marginTop: 4 }}>
                    {(record.tags ?? []).map((tag) => (
                      <Tag
                        key={tag}
                        color="geekblue"
                        style={{ marginBottom: 2, cursor: 'pointer' }}
                        onClick={() => {
                          setTagInput(tag);
                          setTagFilter(tag);
                        }}
                      >
                        {tag}
                      </Tag>
                    ))}
                  </div>
                </div>
              );
            },
          },
          {
            title: t('计划'),
            dataIndex: 'planIds',
            width: 170,
            render: (_: unknown, record) => {
              const planIds = record.planIds ?? (record.planId ? [record.planId] : []);
              if (planIds.length === 0) {
                return <span style={{ color: 'var(--tm-text-tertiary)' }}>-</span>;
              }
              const planNames = planIds.map(
                (planId) => planNameById.get(planId) ?? t('已关联计划'),
              );
              return (
                <Tooltip
                  title={
                    <div>
                      {planIds.map((planId) => (
                        <div key={planId}>{planNameById.get(planId) ?? t('已关联计划')}</div>
                      ))}
                    </div>
                  }
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      minWidth: 0,
                      maxWidth: '100%',
                    }}
                  >
                    <Tag
                      color="geekblue"
                      style={{
                        marginInlineEnd: 0,
                        minWidth: 0,
                        flexShrink: 1,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {planNames[0]}
                    </Tag>
                    {planIds.length > 1 && (
                      <Tag style={{ marginInlineEnd: 0, flexShrink: 0 }}>+{planIds.length - 1}</Tag>
                    )}
                  </div>
                </Tooltip>
              );
            },
          },
          {
            title: t('版本'),
            dataIndex: 'version',
            width: 60,
            render: (value: number) => <Tag>v{value ?? 1}</Tag>,
          },
          {
            title: t('质量信号'),
            width: 260,
            render: (_, record) => {
              const confidence = Math.round((record.confidence ?? 0) * 100);
              const strength = record.assertionStrength ?? 0;
              const strengthColor = strength >= 3 ? 'green' : strength >= 2 ? 'blue' : 'default';
              return (
                <div style={{ fontSize: 12, lineHeight: '20px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
                    {record.lastRunStatus ? (
                      (() => {
                        const meta = enumTagMeta('resultStatus', record.lastRunStatus, t);
                        return <Tag color={meta.color}>{meta.label}</Tag>;
                      })()
                    ) : (
                      <Tag>{t('未运行')}</Tag>
                    )}
                    {isUiCase(record) && (
                      <Tag color={HEALTH_META[record.uiHealthStatus ?? 'healthy']?.color}>
                        {t(
                          HEALTH_META[record.uiHealthStatus ?? 'healthy']?.label ??
                            record.uiHealthStatus ??
                            '',
                        )}
                      </Tag>
                    )}
                    <span>
                      {t('执行 {runs} 次 · 通过 {passed} 次', {
                        runs: record.runCount ?? 0,
                        passed: record.passCount ?? 0,
                      })}
                    </span>
                  </div>
                  <div>
                    {isUiCase(record)
                      ? t('自愈 {heals} 次 · 连续 {consecutive} 次', {
                          heals: record.healCount ?? 0,
                          consecutive: record.consecutiveHealCount ?? 0,
                        })
                      : t('稳定 {stability}% · 平均 {avg}ms', {
                          stability: Math.round((record.stabilityScore ?? 0) * 100),
                          avg: Math.round(record.avgDurationMs ?? 0),
                        })}
                    <span style={{ color: 'var(--tm-text-tertiary)' }}>
                      {' · '}
                      {t('置信 {percent}%', { percent: confidence })}
                    </span>
                    <Tag
                      color={strengthColor}
                      style={{ marginInlineStart: 4, paddingInline: 6, lineHeight: '18px' }}
                    >
                      {t('断言 {strength}/4', { strength })}
                    </Tag>
                  </div>
                  <div style={{ color: 'var(--tm-text-tertiary)' }}>
                    {t('最后验证：{time}', { time: formatDateTime(record.lastVerifiedAt) })}
                  </div>
                </div>
              );
            },
          },
          {
            title: t('操作'),
            width: 260,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap={false} style={{ whiteSpace: 'nowrap' }}>
                {record.status === 'draft' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'approve' })}
                  >
                    {t('采纳')}
                  </Button>
                )}
                {record.status !== 'rejected' && record.status !== 'archived' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'reject' })}
                  >
                    {t('拒绝')}
                  </Button>
                )}
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openCaseDrawer(record)}
                >
                  {t('编辑')}
                </Button>
                <Button type="link" size="small" onClick={() => openCaseDrawer(record, 'history')}>
                  {t('版本')}
                </Button>
                <Dropdown trigger={['click']} menu={{ items: moreMenuItems(record) }}>
                  <Button type="link" size="small">
                    {t('更多')}
                  </Button>
                </Dropdown>
                {(role === 'owner' || role === 'admin') && (
                  <Popconfirm
                    title={t('确定删除该用例？')}
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small">
                      {t('删除')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Drawer
        open={drawerOpen}
        onClose={closeCaseDrawer}
        width={940}
        destroyOnHidden
        title={
          drawerCase ? (
            <Space wrap size={8}>
              <EllipsisText title={drawerCase.name} style={{ maxWidth: 360 }}>
                {drawerCase.name}
              </EllipsisText>
              {(() => {
                const meta = enumTagMeta('caseType', drawerCase.type, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              })()}
              {(() => {
                const meta = enumTagMeta('caseStatus', drawerCase.status, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              })()}
              <Tag>v{drawerCase.version ?? 1}</Tag>
            </Space>
          ) : (
            t('新建接口用例')
          )
        }
        extra={
          drawerCase ? (
            <Space wrap size={8}>
              {drawerCase.status === 'draft' && (
                <Button
                  size="small"
                  type="primary"
                  disabled={!canEdit}
                  onClick={() =>
                    statusMutation.mutate({ caseId: drawerCase.id, action: 'approve' })
                  }
                >
                  {t('采纳')}
                </Button>
              )}
              {drawerCase.status !== 'rejected' && drawerCase.status !== 'archived' && (
                <Button
                  size="small"
                  disabled={!canEdit}
                  onClick={() => statusMutation.mutate({ caseId: drawerCase.id, action: 'reject' })}
                >
                  {t('拒绝')}
                </Button>
              )}
              {drawerCase.status === 'archived' ? (
                <Button
                  size="small"
                  disabled={!canEdit}
                  onClick={() =>
                    statusMutation.mutate({ caseId: drawerCase.id, action: 'restore' })
                  }
                >
                  {t('恢复')}
                </Button>
              ) : (
                <Button
                  size="small"
                  disabled={!canEdit}
                  onClick={() =>
                    statusMutation.mutate({ caseId: drawerCase.id, action: 'archive' })
                  }
                >
                  {t('归档')}
                </Button>
              )}
            </Space>
          ) : null
        }
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={closeCaseDrawer}>{drawerCase ? t('关闭') : t('取消')}</Button>
            {(!drawerCase || !isUiCase(drawerCase)) && (
              <Button
                type="primary"
                loading={saveMutation.isPending}
                disabled={!canEdit}
                onClick={() => form.submit()}
              >
                {drawerCase ? t('保存修改') : t('创建用例')}
              </Button>
            )}
          </div>
        }
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Tabs
            activeKey={drawerTab}
            onChange={(key) => setDrawerTab(key as CaseDrawerTab)}
            items={[
              drawerCase && isUiCase(drawerCase)
                ? {
                    key: 'basic',
                    label: t('基本信息'),
                    children: renderUiCaseBasic(),
                  }
                : {
                    key: 'basic',
                    label: t('基本信息'),
                    forceRender: true,
                    children: (
                      <div>
                        {drawerCase && (
                          <Space wrap size={6} style={{ marginBottom: 12 }}>
                            <Tag>
                              {t('置信度 {percent}%', {
                                percent: Math.round((drawerCase.confidence ?? 0) * 100),
                              })}
                            </Tag>
                            <Tag
                              color={
                                (drawerCase.assertionStrength ?? 0) >= 3
                                  ? 'green'
                                  : (drawerCase.assertionStrength ?? 0) >= 2
                                    ? 'blue'
                                    : 'default'
                              }
                            >
                              {t('断言强度 {strength}/4', {
                                strength: drawerCase.assertionStrength ?? 0,
                              })}
                            </Tag>
                            <Tag>{t('来源：{source}', { source: drawerCase.source ?? '-' })}</Tag>
                          </Space>
                        )}
                        <Form.Item
                          label={t('用例名称')}
                          name="name"
                          rules={[{ required: true, message: t('请输入名称') }]}
                        >
                          <Input maxLength={300} />
                        </Form.Item>
                        <Form.Item label={t('描述')} name="description">
                          <Input.TextArea rows={3} />
                        </Form.Item>
                        <Space size={16} wrap style={{ width: '100%' }}>
                          <Form.Item label={t('方法')} name="method" rules={[{ required: true }]}>
                            <Select
                              style={{ width: 120 }}
                              options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map(
                                (value) => ({
                                  value,
                                  label: value,
                                }),
                              )}
                            />
                          </Form.Item>
                          <Form.Item
                            label={t('路径')}
                            name="path"
                            rules={[{ required: true, message: t('请输入路径') }]}
                          >
                            <Input style={{ width: 500, maxWidth: '100%' }} />
                          </Form.Item>
                          <Form.Item
                            label={t('场景类型')}
                            name="scenario"
                            rules={[{ required: true }]}
                          >
                            <Select
                              style={{ width: 180 }}
                              showSearch
                              optionFilterProp="label"
                              popupMatchSelectWidth={300}
                              options={caseScenarioOptions}
                              optionRender={scenarioOptionRender}
                            />
                          </Form.Item>
                        </Space>
                        <Form.Item label={t('标签')} name="tags">
                          <Select
                            mode="tags"
                            placeholder={t('输入标签后回车，如 smoke / regression')}
                          />
                        </Form.Item>
                        <Form.Item label={t('关联测试计划（可选，可多选）')} name="planIds">
                          <Select
                            mode="multiple"
                            allowClear
                            loading={plansQuery.isLoading}
                            placeholder={t('选择测试计划')}
                            options={plans.map((plan) => ({
                              value: plan.id,
                              label: t('{name}（{status}）', {
                                name: plan.name,
                                status: planStatusLabel(plan.status),
                              }),
                            }))}
                          />
                        </Form.Item>
                        {drawerCase && (
                          <Form.Item label={t('变更说明')} name="changeSummary">
                            <Input
                              maxLength={500}
                              placeholder={t('可选：描述本次修改原因，将记录在版本历史中')}
                            />
                          </Form.Item>
                        )}
                      </div>
                    ),
                  },
              ...(!drawerCase || !isUiCase(drawerCase)
                ? [
                    {
                      key: 'request',
                      label: t('请求配置'),
                      forceRender: true,
                      children: (
                        <div>
                          <Alert
                            type="info"
                            showIcon
                            style={{ marginBottom: 12 }}
                            message={t(
                              '请求体为 JSON 对象，支持 {{变量}} 与 {{secret:KEY}} 占位符。',
                            )}
                          />
                          <Form.Item
                            label={t('请求（JSON，支持 {{变量}} 与 {{secret:KEY}}）')}
                            name="requestText"
                          >
                            <Input.TextArea rows={18} style={JSON_TEXT_STYLE} />
                          </Form.Item>
                        </div>
                      ),
                    },
                    {
                      key: 'assertions',
                      label: t('断言与提取'),
                      forceRender: true,
                      children: (
                        <div>
                          <Form.Item label={t('断言（JSON 数组）')} name="assertionsText">
                            <Input.TextArea rows={10} style={JSON_TEXT_STYLE} />
                          </Form.Item>
                          <Form.Item label={t('变量（JSON 数组）')} name="variablesText">
                            <Input.TextArea rows={5} style={JSON_TEXT_STYLE} />
                          </Form.Item>
                          <Form.Item
                            label={t('变量提取（JSON 数组，如 [{"name":"id","path":"$.id"}]）')}
                            name="extractionsText"
                          >
                            <Input.TextArea rows={5} style={JSON_TEXT_STYLE} />
                          </Form.Item>
                        </div>
                      ),
                    },
                    {
                      key: 'scripts',
                      label: t('脚本'),
                      forceRender: true,
                      children: (
                        <div>
                          <Form.Item label={t('前置脚本（受限沙箱）')} name="scriptsPre">
                            <Input.TextArea
                              rows={9}
                              style={JSON_TEXT_STYLE}
                              placeholder="setVariable('key', 'value');"
                            />
                          </Form.Item>
                          <Form.Item label={t('后置脚本（受限沙箱）')} name="scriptsPost">
                            <Input.TextArea
                              rows={9}
                              style={JSON_TEXT_STYLE}
                              placeholder="setVariable('id', response.body.id);"
                            />
                          </Form.Item>
                        </div>
                      ),
                    },
                  ]
                : []),
              ...(drawerCase
                ? [
                    {
                      key: 'history',
                      label: t('版本历史'),
                      children: renderCaseHistory(),
                    },
                    {
                      key: 'runtime',
                      label: t('运行与自愈'),
                      children: renderCaseRuntime(),
                    },
                  ]
                : []),
            ]}
          />
        </Form>
      </Drawer>

      <CaseEditorModal
        projectId={projectId}
        open={uiEditorOpen}
        onClose={() => {
          setUiEditorOpen(false);
          setUiEditing(null);
        }}
        caseItem={uiEditing}
        platform={(uiEditing?.platform as UiPlatformView) || 'web'}
      />

      <Modal
        title={t('关联计划 — {name}', { name: planCase?.name ?? '' })}
        open={Boolean(planCase)}
        onCancel={() => setPlanCase(null)}
        onOk={() => planMutation.mutate()}
        confirmLoading={planMutation.isPending}
        destroyOnHidden
      >
        <Select
          mode="multiple"
          allowClear
          style={{ width: '100%' }}
          placeholder={t('选择测试计划（可多选，不选则取消关联）')}
          value={planValues}
          onChange={(value) => setPlanValues(value)}
          loading={plansQuery.isLoading}
          options={plans.map((plan) => ({
            value: plan.id,
            label: t('{name}（{status}）', {
              name: plan.name,
              status: planStatusLabel(plan.status),
            }),
          }))}
        />
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          {t('同一用例可同时服务于多个测试计划；接口用例与 UI 用例均可关联计划。')}
        </div>
      </Modal>

      <Modal
        title={t('加入套件 — {name}', { name: suiteCase?.name ?? '' })}
        open={Boolean(suiteCase)}
        onCancel={() => setSuiteCase(null)}
        onOk={() => suiteMutation.mutate()}
        confirmLoading={suiteMutation.isPending}
        okButtonProps={{ disabled: suites.length === 0 }}
        destroyOnHidden
      >
        {suitesQuery.isLoading ? (
          <div>{t('加载中...')}</div>
        ) : suites.length === 0 ? (
          <Alert
            type="info"
            showIcon
            message={t('暂无测试套件')}
            description={t('请先到「测试套件」标签页创建套件，再回来将用例加入套件。')}
          />
        ) : (
          <>
            <div style={{ marginBottom: 8, color: 'var(--tm-text-secondary)' }}>
              {t('选择要加入的测试套件（已勾选的套件包含该用例）：')}
            </div>
            <Select
              mode="multiple"
              allowClear
              style={{ width: '100%' }}
              placeholder={t('选择测试套件')}
              value={suiteSelection}
              onChange={setSuiteSelection}
              options={suites.map((suite) => ({
                value: suite.id,
                label: t('{name}（{count} 条用例）', {
                  name: suite.name,
                  count: suite.caseIds?.length ?? 0,
                }),
              }))}
            />
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
              {t('取消勾选会将该用例从对应套件移除；套件支持混合编排接口用例与 UI 用例。')}
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
