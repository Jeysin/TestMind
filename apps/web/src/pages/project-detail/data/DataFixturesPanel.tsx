import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Upload,
} from 'antd';
import { useEffect, useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { formatDateTime, useI18n } from '@/i18n';
import { enumOptions, enumTagMeta } from '@/i18n/enums';
import {
  type DataFixtureItem,
  dataFixturesApi,
  environmentsApi,
  type FixtureRunOutcome,
  type FixtureTestRunResult,
  type FixtureVersionItem,
} from '@/services/api';
import { AiGenerateButton } from '../AiGenerateButton';
import { FIXTURE_CONFIG_EXAMPLE, JSON_TEXT_STYLE, parseJsonText } from '../data-helpers';
import { FixtureRunEvidence } from '../FixtureEvidence';
import { useCreateGenerationTask, useGenerationTasks } from '../use-generation';

interface FixtureFormValues {
  name: string;
  description?: string;
  configText: string;
}

export function DataFixturesPanel({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [sourceFilter, setSourceFilter] = useState<string | undefined>();
  const [qFilter, setQFilter] = useState<string | undefined>();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DataFixtureItem | null>(null);
  const [testRunFixture, setTestRunFixture] = useState<DataFixtureItem | null>(null);
  const [testRunEnvId, setTestRunEnvId] = useState<string | undefined>();
  const [testRunResult, setTestRunResult] = useState<FixtureTestRunResult | null>(null);
  const [versionsFixture, setVersionsFixture] = useState<DataFixtureItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [genEnvId, setGenEnvId] = useState<string | undefined>();
  const [form] = Form.useForm<FixtureFormValues>();

  const fixturesQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures', statusFilter, sourceFilter, qFilter],
    queryFn: () =>
      dataFixturesApi.list(projectId, {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(sourceFilter ? { source: sourceFilter } : {}),
        ...(qFilter ? { q: qFilter } : {}),
      }),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const environments = environmentsQuery.data?.items ?? [];
  useEffect(() => {
    if (!genEnvId && environments.length > 0) setGenEnvId(environments[0].id);
  }, [genEnvId, environments]);
  useEffect(() => {
    if (testRunFixture && !testRunEnvId && environments.length > 0) {
      setTestRunEnvId(environments[0].id);
    }
  }, [testRunFixture, testRunEnvId, environments]);

  const versionsQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures', versionsFixture?.id, 'versions'],
    queryFn: () => dataFixturesApi.versions(projectId, versionsFixture?.id as string),
    enabled: Boolean(versionsFixture),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-fixtures'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-dashboard'] });
  };

  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);

  const saveMutation = useMutation({
    mutationFn: (values: FixtureFormValues) => {
      const config = parseJsonText<unknown>(
        values.configText,
        {},
        t('夹具配置必须是合法 JSON 对象'),
      );
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error(t('夹具配置必须是 JSON 对象，包含 setupSteps / teardownSteps'));
      }
      const body = {
        name: values.name.trim(),
        description: values.description ?? '',
        config,
      };
      return editing
        ? dataFixturesApi.update(projectId, editing.id, body)
        : dataFixturesApi.create(projectId, { ...body, source: 'human' });
    },
    onSuccess: () => {
      message.success(editing ? t('数据夹具已更新') : t('数据夹具已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const approveMutation = useMutation({
    mutationFn: (fixtureId: string) => dataFixturesApi.approve(projectId, fixtureId),
    onSuccess: () => {
      message.success(t('数据夹具已批准'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const archiveMutation = useMutation({
    mutationFn: (fixtureId: string) => dataFixturesApi.archive(projectId, fixtureId),
    onSuccess: () => {
      message.success(t('数据夹具已归档'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (fixtureId: string) => dataFixturesApi.remove(projectId, fixtureId),
    onSuccess: () => {
      message.success(t('数据夹具已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const testRunMutation = useMutation({
    mutationFn: ({ fixtureId, environmentId }: { fixtureId: string; environmentId: string }) =>
      dataFixturesApi.testRun(projectId, fixtureId, environmentId),
    onSuccess: (result) => setTestRunResult(result),
    onError: (error: Error) => message.error(error.message),
  });

  const importMutation = useMutation({
    mutationFn: (text: string) => {
      const parsed = parseJsonText<Record<string, unknown>>(text, {}, t('导入内容必须是合法 JSON'));
      if (parsed.format !== 'testmind-data-fixture') {
        throw new Error(t('不支持的夹具模板格式，需包含 "format": "testmind-data-fixture"'));
      }
      return dataFixturesApi.import(projectId, {
        format: 'testmind-data-fixture',
        ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
        ...(typeof parsed.description === 'string' ? { description: parsed.description } : {}),
        ...(typeof parsed.rationale === 'string' ? { rationale: parsed.rationale } : {}),
        config: parsed.config,
      });
    },
    onSuccess: () => {
      message.success(t('数据夹具已导入'));
      setImportOpen(false);
      setImportText('');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      name: '',
      description: '',
      configText: JSON.stringify({ setupSteps: [], teardownSteps: [] }, null, 2),
    });
    setModalOpen(true);
  };

  const openEdit = (record: DataFixtureItem) => {
    setEditing(record);
    form.setFieldsValue({
      name: record.name,
      description: record.description,
      configText: JSON.stringify(record.config ?? {}, null, 2),
    });
    setModalOpen(true);
  };

  const openTestRun = (record: DataFixtureItem) => {
    setTestRunFixture(record);
    setTestRunResult(null);
    setTestRunEnvId(environments[0]?.id);
  };

  const handleExport = async (record: DataFixtureItem) => {
    try {
      const payload = await dataFixturesApi.export(projectId, record.id);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${record.name}.fixture.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      message.success(t('夹具已导出'));
    } catch (error) {
      message.error((error as Error).message);
    }
  };

  const fixtures = fixturesQuery.data?.items ?? [];
  const outcomeRecord = (fixture: DataFixtureItem, outcome: FixtureRunOutcome) => ({
    id: `${fixture.id}-${outcome.phase}`,
    phase: outcome.phase,
    status: outcome.status,
    steps: outcome.steps,
    durationMs: outcome.durationMs,
    error: outcome.error,
    scope: outcome.scope,
    fixtureSnapshot: { name: fixture.name, version: fixture.version },
    executedAt: new Date().toISOString(),
  });

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          {t('新建夹具')}
        </Button>
        <Button disabled={!canEdit} onClick={() => setImportOpen(true)}>
          {t('导入夹具')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成前置造数夹具')}
          title={t('AI 生成前置造数夹具')}
          description={t(
            'AI 将结合测试用例的数据需求生成前置造数 / 清理步骤草图；生成后为草稿，需批准后才可绑定到用例或运行。',
          )}
          disabled={!canEdit || hasActiveTask}
          loading={createTask.isPending}
          onOpenChange={(open) => {
            if (open && !genEnvId && environments[0]) setGenEnvId(environments[0].id);
          }}
          extra={
            <div style={{ marginBottom: 12 }}>
              <div style={{ marginBottom: 6, fontWeight: 600 }}>{t('目标环境（可选）')}</div>
              <Select
                allowClear
                style={{ width: '100%' }}
                value={genEnvId}
                onChange={setGenEnvId}
                placeholder={t('选择环境（只读环境会跳过造数生成）')}
                options={environments.map((env) => ({
                  value: env.id,
                  label: `${env.name}${env.dataPolicy?.provisioningMode === 'read_only' ? t('（只读）') : ''}`,
                }))}
              />
            </div>
          }
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'data_fixtures',
              ...(genEnvId ? { environmentId: genEnvId } : {}),
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        <Select
          allowClear
          placeholder={t('状态')}
          style={{ width: 130 }}
          value={statusFilter}
          onChange={setStatusFilter}
          options={enumOptions('fixtureStatus', t)}
        />
        <Select
          allowClear
          placeholder={t('来源')}
          style={{ width: 130 }}
          value={sourceFilter}
          onChange={setSourceFilter}
          options={[
            { value: 'human', label: t('人工') },
            { value: 'ai', label: t('AI 生成') },
          ]}
        />
        <Input.Search
          allowClear
          placeholder={t('搜索夹具名称')}
          style={{ width: 220 }}
          onSearch={(value) => setQFilter(value.trim() || undefined)}
        />
        <Button onClick={() => refresh()}>{t('刷新')}</Button>
        {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
      </Space>

      <AiGenerationProgress projectId={projectId} tasks={tasks} type="data_fixtures" />

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={t(
          '仅「已批准」的夹具可绑定到用例、套件、计划或运行；试运行支持草稿与已批准夹具。',
        )}
      />

      <Table<DataFixtureItem>
        rowKey="id"
        loading={fixturesQuery.isLoading}
        dataSource={fixtures}
        pagination={false}
        scroll={{ x: 1400 }}
        columns={[
          {
            title: t('名称'),
            width: 220,
            render: (_, record) => (
              <div>
                <div style={{ fontWeight: 500 }}>{record.name}</div>
                {record.description && (
                  <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {record.description}
                  </div>
                )}
              </div>
            ),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => {
              const meta = enumTagMeta('fixtureStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('来源'),
            dataIndex: 'source',
            width: 90,
            render: (value: string) =>
              value === 'ai' ? <Tag color="purple">{t('AI 生成')}</Tag> : <Tag>{t('人工')}</Tag>,
          },
          {
            title: t('版本'),
            dataIndex: 'version',
            width: 80,
            render: (value: number) => <Tag>v{value}</Tag>,
          },
          {
            title: t('提供变量'),
            dataIndex: 'provides',
            width: 220,
            render: (value: string[]) =>
              (value ?? []).length === 0 ? (
                '-'
              ) : (
                <Space wrap size={4}>
                  {value.map((item) => (
                    <Tag key={item} color="geekblue">
                      {item}
                    </Tag>
                  ))}
                </Space>
              ),
          },
          {
            title: t('引用'),
            dataIndex: 'referenceCount',
            width: 70,
            render: (value: number | undefined) => value ?? 0,
          },
          {
            title: t('更新时间'),
            dataIndex: 'updatedAt',
            width: 170,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('操作'),
            width: 330,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit || record.status === 'archived'}
                  onClick={() => openTestRun(record)}
                >
                  {t('试运行')}
                </Button>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  {t('编辑')}
                </Button>
                <Button type="link" size="small" onClick={() => setVersionsFixture(record)}>
                  {t('版本')}
                </Button>
                <Button type="link" size="small" onClick={() => void handleExport(record)}>
                  {t('导出')}
                </Button>
                {canEdit && record.status === 'draft' && (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => approveMutation.mutate(record.id)}
                  >
                    {t('批准')}
                  </Button>
                )}
                {canEdit && record.status !== 'archived' && (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => archiveMutation.mutate(record.id)}
                  >
                    {t('归档')}
                  </Button>
                )}
                {canEdit && (
                  <Popconfirm
                    title={t('确定删除该数据夹具？被引用时无法删除')}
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

      <Modal
        title={editing ? t('编辑数据夹具') : t('新建数据夹具')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={860}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label={t('名称')}
            name="name"
            rules={[{ required: true, message: t('请输入夹具名称') }]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t('步骤模板提示')}
            description={
              <div style={{ fontSize: 12, lineHeight: 1.7 }}>
                <div>
                  {t(
                    'setupSteps / teardownSteps 为步骤数组；http 步骤支持 method / path / request / assertions / extractions；db_seed 步骤通过 seedScriptId 引用已批准的数据准备脚本（仅允许在开启 allowSeedScripts 的环境执行）。',
                  )}
                </div>
                <Button
                  size="small"
                  style={{ marginTop: 8 }}
                  onClick={() =>
                    form.setFieldValue(
                      'configText',
                      JSON.stringify(FIXTURE_CONFIG_EXAMPLE, null, 2),
                    )
                  }
                >
                  {t('填入示例配置')}
                </Button>
              </div>
            }
          />
          <Form.Item
            label={t('夹具配置（JSON）')}
            name="configText"
            rules={[{ required: true, message: t('请输入夹具配置') }]}
          >
            <Input.TextArea rows={18} style={JSON_TEXT_STYLE} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('试运行数据夹具 — {name}', { name: testRunFixture?.name ?? '' })}
        open={Boolean(testRunFixture)}
        onCancel={() => setTestRunFixture(null)}
        width={920}
        destroyOnHidden
        footer={
          <Space>
            <Button onClick={() => setTestRunFixture(null)}>{t('关闭')}</Button>
            <Button
              type="primary"
              loading={testRunMutation.isPending}
              disabled={!testRunEnvId}
              onClick={() =>
                testRunFixture &&
                testRunEnvId &&
                testRunMutation.mutate({
                  fixtureId: testRunFixture.id,
                  environmentId: testRunEnvId,
                })
              }
            >
              {t('开始试运行')}
            </Button>
          </Space>
        }
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <div>
            <div style={{ marginBottom: 6 }}>{t('选择环境')}</div>
            <Select
              style={{ width: 360 }}
              value={testRunEnvId}
              onChange={setTestRunEnvId}
              placeholder={t('选择环境')}
              options={environments.map((env) => ({
                value: env.id,
                label: `${env.name} · ${env.baseUrl || t('未配置 baseUrl')}${env.dataPolicy?.provisioningMode === 'read_only' ? t('（只读，禁止试运行）') : ''}`,
              }))}
            />
          </div>
          {testRunResult && testRunFixture && (
            <div>
              {(['setup', 'teardown'] as const).map((phase) => {
                const outcome = testRunResult[phase];
                if (!outcome) return null;
                return (
                  <div key={phase} style={{ marginBottom: 12 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>
                      {phase === 'setup' ? t('Setup 阶段') : t('Teardown 阶段')}
                    </div>
                    {Object.keys(outcome.extracted ?? {}).length > 0 && (
                      <Space wrap size={4} style={{ marginBottom: 6 }}>
                        <span style={{ fontSize: 12 }}>{t('提取变量：')}</span>
                        {Object.entries(outcome.extracted).map(([key, value]) => (
                          <Tag key={key} color="geekblue">
                            {key}={String(value)}
                          </Tag>
                        ))}
                      </Space>
                    )}
                    <FixtureRunEvidence run={outcomeRecord(testRunFixture, outcome)} />
                  </div>
                );
              })}
            </div>
          )}
        </Space>
      </Modal>

      <Modal
        title={t('版本历史 — {name}', { name: versionsFixture?.name ?? '' })}
        open={Boolean(versionsFixture)}
        onCancel={() => setVersionsFixture(null)}
        footer={<Button onClick={() => setVersionsFixture(null)}>{t('关闭')}</Button>}
        width={820}
        destroyOnHidden
      >
        <Table<FixtureVersionItem>
          rowKey="id"
          size="small"
          loading={versionsQuery.isLoading}
          dataSource={versionsQuery.data?.items ?? []}
          pagination={false}
          expandable={{
            expandedRowRender: (record) => (
              <pre style={{ ...JSON_TEXT_STYLE, margin: 0, maxHeight: 240, overflow: 'auto' }}>
                {JSON.stringify(record.snapshot, null, 2)}
              </pre>
            ),
          }}
          columns={[
            {
              title: t('版本'),
              dataIndex: 'version',
              width: 80,
              render: (value: number) => <Tag>v{value}</Tag>,
            },
            { title: t('变更说明'), dataIndex: 'changeSummary' },
            {
              title: t('时间'),
              dataIndex: 'createdAt',
              width: 170,
              render: (value: string) => formatDateTime(value),
            },
          ]}
        />
      </Modal>

      <Modal
        title={t('导入数据夹具')}
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onOk={() => importMutation.mutate(importText)}
        confirmLoading={importMutation.isPending}
        okButtonProps={{ disabled: !importText.trim() }}
        width={720}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('粘贴导出的夹具 JSON（format 必须为 testmind-data-fixture）')}
        />
        <div style={{ marginBottom: 6 }}>{t('夹具 JSON')}</div>
        <Input.TextArea
          rows={12}
          style={JSON_TEXT_STYLE}
          value={importText}
          onChange={(event) => setImportText(event.target.value)}
        />
        <Upload
          accept=".json,application/json"
          showUploadList={false}
          beforeUpload={(file) => {
            void file.text().then((text) => setImportText(text));
            return false;
          }}
        >
          <Button size="small">{t('从 JSON 文件读取')}</Button>
        </Upload>
      </Modal>
    </div>
  );
}
