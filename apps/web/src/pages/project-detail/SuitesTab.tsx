import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Drawer,
  Form,
  Input,
  message,
  Popconfirm,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
} from 'antd';
import { useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { EllipsisText } from '@/components/EllipsisText';
import { useI18n } from '@/i18n';
import { enumLabel, enumOptions, enumTagMeta } from '@/i18n/enums';
import {
  dataFixturesApi,
  dataSetsApi,
  environmentsApi,
  listAllTestCases,
  suitesApi,
  type TestSuite,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { PreflightResultView, usePreflightQuery } from './RunPreflight';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

interface SuiteFormValues {
  name: string;
  description?: string;
  type: string;
  caseIds?: string[];
  fixtureIds?: string[];
  defaultDataSetId?: string;
}

interface RunFormValues {
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
  name?: string;
}

export function SuitesTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [editing, setEditing] = useState<TestSuite | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [runningSuite, setRunningSuite] = useState<TestSuite | null>(null);
  const [form] = Form.useForm<SuiteFormValues>();
  const [runForm] = Form.useForm<RunFormValues>();

  const suitesQuery = useQuery({
    queryKey: ['project', projectId, 'suites'],
    queryFn: () => suitesApi.list(projectId),
  });
  const casesQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', 'all'],
    queryFn: () => listAllTestCases(projectId),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const dataSetsQuery = useQuery({
    queryKey: ['project', projectId, 'data-sets'],
    queryFn: () => dataSetsApi.list(projectId),
  });
  const fixturesQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures', 'approved'],
    queryFn: () => dataFixturesApi.list(projectId, { status: 'approved' }),
  });
  const runEnvId = Form.useWatch('environmentId', runForm);
  const runDataSetId = Form.useWatch('dataSetId', runForm);
  const runFixtureIds = Form.useWatch('fixtureIds', runForm);
  const preflightQuery = usePreflightQuery(
    projectId,
    {
      ...(runningSuite ? { suiteId: runningSuite.id } : {}),
      ...(runEnvId ? { environmentId: runEnvId } : {}),
      ...(runDataSetId ? { dataSetId: runDataSetId } : {}),
      ...(runFixtureIds ? { fixtureIds: runFixtureIds } : {}),
    },
    Boolean(runningSuite && runEnvId && (runningSuite.caseIds?.length ?? 0) > 0),
  );

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'suites'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);

  const saveMutation = useMutation({
    mutationFn: (values: SuiteFormValues) => {
      const body = {
        name: values.name,
        description: values.description ?? '',
        type: values.type,
        caseIds: values.caseIds ?? [],
        fixtureIds: values.fixtureIds ?? [],
        defaultDataSetId: values.defaultDataSetId ?? null,
      };
      return editing
        ? suitesApi.update(projectId, editing.id, body)
        : suitesApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editing ? t('套件已更新') : t('套件已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (suiteId: string) => suitesApi.remove(projectId, suiteId),
    onSuccess: () => {
      message.success(t('套件已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const runMutation = useMutation({
    mutationFn: ({ suiteId, values }: { suiteId: string; values: RunFormValues }) =>
      suitesApi.run(projectId, suiteId, {
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
        ...(values.dataSetId ? { dataSetId: values.dataSetId } : {}),
        ...(values.fixtureIds ? { fixtureIds: values.fixtureIds } : {}),
        ...(values.name ? { name: values.name } : {}),
      }),
    onSuccess: (run) => {
      message.success(
        t('已创建运行「{name}」，可在「运行报告」查看进度与结果', { name: run.name }),
      );
      setRunningSuite(null);
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const cases = casesQuery.data ?? [];
  const caseMap = new Map(cases.map((item) => [item.id, item]));
  const environments = environmentsQuery.data?.items ?? [];
  const dataSets = dataSetsQuery.data?.items ?? [];
  const approvedFixtures = fixturesQuery.data?.items ?? [];
  const dataSetNameById = new Map(dataSets.map((item) => [item.id, item.name]));

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({
      name: '',
      description: '',
      type: 'custom',
      caseIds: [],
      fixtureIds: [],
      defaultDataSetId: undefined,
    });
    setModalOpen(true);
  };

  const openEdit = (suite: TestSuite) => {
    setEditing(suite);
    form.setFieldsValue({
      name: suite.name,
      description: suite.description,
      type: suite.type,
      caseIds: suite.caseIds,
      fixtureIds: suite.fixtureIds ?? [],
      defaultDataSetId: suite.defaultDataSetId ?? undefined,
    });
    setModalOpen(true);
  };

  const openRun = (suite: TestSuite) => {
    setRunningSuite(suite);
    runForm.setFieldsValue({
      environmentId: environments[0]?.id,
      dataSetId: suite.defaultDataSetId ?? undefined,
      fixtureIds: suite.fixtureIds ?? [],
      name: '',
    });
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          {t('新建套件')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成测试套件')}
          title={t('AI 生成测试套件')}
          description={t(
            'AI 将根据现有测试用例自动编排冒烟、回归或业务场景套件；你可以补充套件划分偏好。',
          )}
          disabled={!canEdit || hasActiveTask || cases.length === 0}
          loading={createTask.isPending}
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'test_suites',
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('套件用于组织冒烟 / 回归 / 自定义用例集合并一键运行')}
        </span>
        {cases.length === 0 && <Tag>{t('请先在「测试用例」中创建或生成用例')}</Tag>}
        {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
      </Space>

      <AiGenerationProgress projectId={projectId} tasks={tasks} type="test_suites" />

      <Table<TestSuite>
        rowKey="id"
        loading={suitesQuery.isLoading}
        dataSource={suitesQuery.data?.items ?? []}
        pagination={false}
        scroll={{ x: 1230 }}
        columns={[
          { title: t('套件名称'), dataIndex: 'name', width: 240, ellipsis: true },
          {
            title: t('类型'),
            dataIndex: 'type',
            width: 100,
            render: (value: string) => {
              const meta = enumTagMeta('suiteType', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          { title: t('描述'), dataIndex: 'description', width: 280, ellipsis: true },
          {
            title: t('用例数'),
            width: 90,
            render: (_, record) => record.caseIds?.length ?? 0,
          },
          {
            title: t('数据配置'),
            width: 190,
            render: (_, record) => {
              const fixtures = record.fixtureIds ?? [];
              const dataSetName = record.defaultDataSetId
                ? dataSetNameById.get(record.defaultDataSetId)
                : undefined;
              if (fixtures.length === 0 && !dataSetName) {
                return <span style={{ color: 'var(--tm-text-tertiary)' }}>-</span>;
              }
              return (
                <Space wrap size={4}>
                  {dataSetName && (
                    <Tag color="geekblue">{t('默认数据集：{name}', { name: dataSetName })}</Tag>
                  )}
                  {fixtures.length > 0 && (
                    <Tag color="purple">{t('夹具 {count}', { count: fixtures.length })}</Tag>
                  )}
                </Space>
              );
            },
          },
          {
            title: t('用例预览'),
            width: 320,
            render: (_, record) => {
              const names = (record.caseIds ?? [])
                .map((id) => caseMap.get(id))
                .filter(Boolean)
                .slice(0, 3)
                .map((item) => {
                  const typeLabel = enumLabel('caseType', item?.type ?? '', t);
                  return `[${typeLabel}] ${item?.name ?? `${item?.method} ${item?.path}`}`;
                });
              if (names.length === 0)
                return <span style={{ color: 'var(--tm-text-tertiary)' }}>{t('暂无用例')}</span>;
              const preview = `${names.join(t('；'))}${
                (record.caseIds?.length ?? 0) > 3
                  ? t(' 等 {count} 条', { count: record.caseIds.length })
                  : ''
              }`;
              return (
                <EllipsisText title={preview} style={{ fontSize: 12 }}>
                  {preview}
                </EllipsisText>
              );
            },
          },
          {
            title: t('操作'),
            width: 200,
            render: (_, record) => (
              <Space size={0}>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit || (record.caseIds?.length ?? 0) === 0}
                  onClick={() => openRun(record)}
                >
                  {t('运行')}
                </Button>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  {t('编辑')}
                </Button>
                {canEdit && (
                  <Popconfirm
                    title={t('确定删除该套件？')}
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
        title={editing ? t('编辑套件') : t('新建套件')}
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        width={800}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setModalOpen(false)}>{t('取消')}</Button>
            <Button
              type="primary"
              loading={saveMutation.isPending}
              disabled={!canEdit}
              onClick={() => form.submit()}
            >
              {t('保存')}
            </Button>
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
            items={[
              {
                key: 'basic',
                label: t('基本信息'),
                forceRender: true,
                children: (
                  <div>
                    <Form.Item
                      label={t('套件名称')}
                      name="name"
                      rules={[{ required: true, message: t('请输入套件名称') }]}
                    >
                      <Input maxLength={200} placeholder={t('例如：核心链路冒烟')} />
                    </Form.Item>
                    <Form.Item label={t('描述')} name="description">
                      <Input.TextArea rows={3} />
                    </Form.Item>
                    <Form.Item label={t('类型')} name="type" rules={[{ required: true }]}>
                      <Select style={{ width: 200 }} options={enumOptions('suiteType', t)} />
                    </Form.Item>
                  </div>
                ),
              },
              {
                key: 'cases',
                label: t('用例编排'),
                forceRender: true,
                children: (
                  <Form.Item label={t('包含用例')} name="caseIds">
                    <Select
                      mode="multiple"
                      allowClear
                      showSearch
                      optionFilterProp="label"
                      style={{ width: '100%' }}
                      placeholder={t('选择要加入套件的测试用例（接口 / UI）')}
                      loading={casesQuery.isLoading}
                      options={cases.map((item) => ({
                        value: item.id,
                        label: `${
                          item.type === 'api' ? item.method : enumLabel('caseType', item.type, t)
                        } · ${item.name} [${enumLabel('scenario', item.scenario, t)}] v${item.version}`,
                      }))}
                    />
                  </Form.Item>
                ),
              },
              {
                key: 'data',
                label: t('数据配置'),
                forceRender: true,
                children: (
                  <div>
                    <Form.Item label={t('前置造数夹具（可选，仅已批准夹具）')} name="fixtureIds">
                      <Select
                        mode="multiple"
                        allowClear
                        showSearch
                        optionFilterProp="label"
                        style={{ width: '100%' }}
                        placeholder={t('选择套件运行时自动执行 Setup / Teardown 的夹具')}
                        loading={fixturesQuery.isLoading}
                        options={approvedFixtures.map((fixture) => ({
                          value: fixture.id,
                          label:
                            (fixture.provides ?? []).length > 0
                              ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
                              : fixture.name,
                        }))}
                      />
                    </Form.Item>
                    <Form.Item label={t('默认数据集（可选）')} name="defaultDataSetId">
                      <Select
                        allowClear
                        style={{ width: '100%' }}
                        placeholder={t('套件运行时默认使用的数据集')}
                        options={dataSets.map((item) => ({
                          value: item.id,
                          label: t('{name}（{count} 行）', {
                            name: item.name,
                            count: item.rows.length,
                          }),
                        }))}
                      />
                    </Form.Item>
                    <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                      {t('运行套件时仍可覆盖默认数据集与夹具；未就绪用例会被标记为阻塞。')}
                    </div>
                  </div>
                ),
              },
            ]}
          />
        </Form>
      </Drawer>

      <Drawer
        title={t('运行套件 — {name}', { name: runningSuite?.name ?? '' })}
        open={Boolean(runningSuite)}
        onClose={() => setRunningSuite(null)}
        width={620}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setRunningSuite(null)}>{t('取消')}</Button>
            <Button
              type="primary"
              loading={runMutation.isPending}
              disabled={!canEdit}
              onClick={() => runForm.submit()}
            >
              {t('开始运行')}
            </Button>
          </div>
        }
      >
        <Form
          form={runForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) =>
            runningSuite && runMutation.mutate({ suiteId: runningSuite.id, values })
          }
        >
          <Form.Item label={t('运行名称')} name="name">
            <Input maxLength={200} placeholder={t('可选，默认使用套件名称')} />
          </Form.Item>
          <Form.Item
            label={t('环境')}
            name="environmentId"
            rules={[{ required: true, message: t('请选择运行环境') }]}
          >
            <Select
              loading={environmentsQuery.isLoading}
              placeholder={t('选择环境（需配置 baseUrl）')}
              options={environments.map((item) => ({
                value: item.id,
                label: `${item.name} · ${item.baseUrl || t('未配置 baseUrl')}`,
              }))}
            />
          </Form.Item>
          <Form.Item label={t('数据集（可选）')} name="dataSetId">
            <Select
              allowClear
              placeholder={t('选择数据集后每条用例按数据行迭代执行')}
              options={dataSets.map((item) => ({
                value: item.id,
                label: t('{name}（{count} 行）', { name: item.name, count: item.rows.length }),
              }))}
            />
          </Form.Item>
          <Form.Item label={t('前置造数夹具（可选，仅已批准夹具）')} name="fixtureIds">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('追加本次运行执行的夹具（默认继承套件配置）')}
              loading={fixturesQuery.isLoading}
              options={approvedFixtures.map((fixture) => ({
                value: fixture.id,
                label:
                  (fixture.provides ?? []).length > 0
                    ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
                    : fixture.name,
              }))}
            />
          </Form.Item>
          <PreflightResultView
            result={preflightQuery.data}
            loading={preflightQuery.isLoading}
            error={preflightQuery.error as Error | null}
          />
        </Form>
      </Drawer>
    </div>
  );
}
