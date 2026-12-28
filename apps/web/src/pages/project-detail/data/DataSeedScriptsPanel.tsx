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
} from 'antd';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { enumTagMeta } from '@/i18n/enums';
import {
  type DataSeedScriptConfig,
  type DataSeedScriptItem,
  dataSeedScriptsApi,
  dataSourcesApi,
  environmentsApi,
  type SeedExecutionResult,
} from '@/services/api';
import { JSON_TEXT_STYLE, parseJsonText } from '../data-helpers';

interface ScriptFormValues {
  name: string;
  description?: string;
  environmentId?: string | null;
  sourceId: string;
  sql: string;
  teardownSql?: string;
  paramsText?: string;
}

export function DataSeedScriptsPanel({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canAdmin = role === 'owner' || role === 'admin';
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DataSeedScriptItem | null>(null);
  const [executeScript, setExecuteScript] = useState<DataSeedScriptItem | null>(null);
  const [executeEnvId, setExecuteEnvId] = useState<string | undefined>();
  const [executePhase, setExecutePhase] = useState<'setup' | 'teardown'>('setup');
  const [executeResult, setExecuteResult] = useState<SeedExecutionResult | null>(null);
  const [form] = Form.useForm<ScriptFormValues>();

  const scriptsQuery = useQuery({
    queryKey: ['project', projectId, 'data-seed-scripts'],
    queryFn: () => dataSeedScriptsApi.list(projectId),
    enabled: canAdmin,
  });
  const sourcesQuery = useQuery({
    queryKey: ['project', projectId, 'data-sources'],
    queryFn: () => dataSourcesApi.list(projectId),
    enabled: canAdmin,
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
    enabled: canAdmin,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-seed-scripts'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-dashboard'] });
  };

  const saveMutation = useMutation({
    mutationFn: (values: ScriptFormValues) => {
      const params = parseJsonText<Record<string, string>>(
        values.paramsText,
        {},
        t('参数必须是 JSON 对象'),
      );
      const config: DataSeedScriptConfig = {
        sourceId: values.sourceId,
        sql: values.sql,
        ...(values.teardownSql?.trim() ? { teardownSql: values.teardownSql } : {}),
        ...(Object.keys(params).length > 0 ? { params } : {}),
      };
      const body = {
        name: values.name.trim(),
        description: values.description ?? '',
        environmentId: values.environmentId ?? null,
        config,
      };
      return editing
        ? dataSeedScriptsApi.update(projectId, editing.id, body)
        : dataSeedScriptsApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editing ? t('数据准备脚本已更新') : t('数据准备脚本已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (scriptId: string) => dataSeedScriptsApi.remove(projectId, scriptId),
    onSuccess: () => {
      message.success(t('数据准备脚本已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const approveMutation = useMutation({
    mutationFn: (scriptId: string) => dataSeedScriptsApi.approve(projectId, scriptId),
    onSuccess: () => {
      message.success(t('数据准备脚本已批准'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const archiveMutation = useMutation({
    mutationFn: (scriptId: string) => dataSeedScriptsApi.archive(projectId, scriptId),
    onSuccess: () => {
      message.success(t('数据准备脚本已归档'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const executeMutation = useMutation({
    mutationFn: ({
      scriptId,
      environmentId,
      phase,
    }: {
      scriptId: string;
      environmentId: string;
      phase: 'setup' | 'teardown';
    }) => dataSeedScriptsApi.execute(projectId, scriptId, { environmentId, phase }),
    onSuccess: (result, variables) => {
      setExecuteResult(result);
      setExecutePhase(variables.phase);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  if (!canAdmin) {
    return <Alert type="info" showIcon message={t('仅项目所有者或管理员可管理数据准备脚本')} />;
  }

  const scripts = scriptsQuery.data?.items ?? [];
  const sources = sourcesQuery.data?.items ?? [];
  const environments = environmentsQuery.data?.items ?? [];
  const envName = (id: string | null) =>
    id ? (environments.find((env) => env.id === id)?.name ?? id.slice(0, 8)) : t('全部环境');
  const sourceName = (id: string | undefined) =>
    sources.find((item) => item.id === id)?.name ?? id ?? '-';

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ environmentId: undefined, sql: '', teardownSql: '', paramsText: '' });
    setModalOpen(true);
  };

  const openEdit = (record: DataSeedScriptItem) => {
    setEditing(record);
    form.setFieldsValue({
      name: record.name,
      description: record.description,
      environmentId: record.environmentId ?? undefined,
      sourceId: record.config?.sourceId,
      sql: record.config?.sql ?? '',
      teardownSql: record.config?.teardownSql ?? '',
      paramsText: record.config?.params ? JSON.stringify(record.config.params, null, 2) : '',
    });
    setModalOpen(true);
  };

  const openExecute = (record: DataSeedScriptItem) => {
    setExecuteScript(record);
    setExecuteResult(null);
    setExecutePhase('setup');
    setExecuteEnvId(record.environmentId ?? environments[0]?.id);
  };

  const selectedExecuteEnv = environments.find((env) => env.id === executeEnvId);
  const executeEnvPolicy = selectedExecuteEnv?.dataPolicy;

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" onClick={openCreate}>
          {t('新建数据准备脚本')}
        </Button>
        <Button onClick={() => refresh()}>{t('刷新')}</Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t(
            '数据准备脚本用于受限数据库造数 / 清理；执行需环境开启「允许造数」与「允许 Seed 脚本」。',
          )}
        </span>
      </Space>

      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('仅已批准脚本可执行；只读环境或未开启 allowSeedScripts 的环境会拒绝执行。')}
      />

      <Table<DataSeedScriptItem>
        rowKey="id"
        loading={scriptsQuery.isLoading}
        dataSource={scripts}
        pagination={false}
        scroll={{ x: 1300 }}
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
            title: t('版本'),
            dataIndex: 'version',
            width: 70,
            render: (value: number) => <Tag>v{value}</Tag>,
          },
          {
            title: t('环境'),
            dataIndex: 'environmentId',
            width: 140,
            render: (value: string | null) => envName(value),
          },
          {
            title: t('数据源'),
            width: 150,
            render: (_, record) => sourceName(record.config?.sourceId),
          },
          {
            title: t('SQL 摘要'),
            render: (_, record) => (
              <span
                style={{
                  fontFamily: 'monospace',
                  fontSize: 12,
                  display: 'block',
                  maxWidth: 320,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={record.config?.sql}
              >
                {record.config?.sql || record.config?.teardownSql || '-'}
              </span>
            ),
          },
          {
            title: t('操作'),
            width: 300,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button
                  type="link"
                  size="small"
                  disabled={record.status !== 'approved'}
                  onClick={() => openExecute(record)}
                >
                  {t('执行')}
                </Button>
                <Button type="link" size="small" onClick={() => openEdit(record)}>
                  {t('编辑')}
                </Button>
                {record.status === 'draft' && (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => approveMutation.mutate(record.id)}
                  >
                    {t('批准')}
                  </Button>
                )}
                {record.status !== 'archived' && (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => archiveMutation.mutate(record.id)}
                  >
                    {t('归档')}
                  </Button>
                )}
                <Popconfirm
                  title={t('确定删除该数据准备脚本？')}
                  onConfirm={() => deleteMutation.mutate(record.id)}
                >
                  <Button type="link" danger size="small">
                    {t('删除')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? t('编辑数据准备脚本') : t('新建数据准备脚本')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Space size={16} wrap style={{ width: '100%' }}>
            <Form.Item
              label={t('名称')}
              name="name"
              rules={[{ required: true, message: t('请输入名称') }]}
            >
              <Input style={{ width: 300 }} maxLength={200} />
            </Form.Item>
            <Form.Item label={t('适用环境（可选）')} name="environmentId">
              <Select
                allowClear
                style={{ width: 220 }}
                placeholder={t('不限制环境')}
                options={environments.map((env) => ({ value: env.id, label: env.name }))}
              />
            </Form.Item>
          </Space>
          <Form.Item
            label={t('数据源')}
            name="sourceId"
            rules={[{ required: true, message: t('请选择数据源') }]}
          >
            <Select
              style={{ width: 320 }}
              options={sources.map((item) => ({
                value: item.id,
                label: `${item.name} (${item.type})`,
              }))}
            />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>
          <Form.Item
            label={t('造数 SQL（Setup）')}
            name="sql"
            rules={[{ required: true, message: t('请输入造数 SQL') }]}
            extra={t('支持命名参数 {{param}}，仅允许 INSERT / UPDATE / DELETE 等受控写语句')}
          >
            <Input.TextArea rows={6} style={JSON_TEXT_STYLE} />
          </Form.Item>
          <Form.Item label={t('清理 SQL（Teardown，可选）')} name="teardownSql">
            <Input.TextArea rows={5} style={JSON_TEXT_STYLE} />
          </Form.Item>
          <Form.Item label={t('参数映射（JSON 对象）')} name="paramsText">
            <Input.TextArea rows={3} style={JSON_TEXT_STYLE} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('执行数据准备脚本 — {name}', { name: executeScript?.name ?? '' })}
        open={Boolean(executeScript)}
        onCancel={() => setExecuteScript(null)}
        width={640}
        destroyOnHidden
        footer={
          <Space>
            <Button onClick={() => setExecuteScript(null)}>{t('关闭')}</Button>
            <Button
              type="primary"
              loading={executeMutation.isPending}
              disabled={!executeEnvId || !executeScript}
              onClick={() =>
                executeScript &&
                executeEnvId &&
                executeMutation.mutate({
                  scriptId: executeScript.id,
                  environmentId: executeEnvId,
                  phase: executePhase,
                })
              }
            >
              {t('开始执行')}
            </Button>
          </Space>
        }
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message={t('执行前请确认环境已开启「允许造数」与「允许 Seed 脚本」')}
            description={
              executeEnvPolicy ? (
                <Space wrap size={4}>
                  <Tag color={executeEnvPolicy.provisioningMode === 'read_only' ? 'red' : 'green'}>
                    {executeEnvPolicy.provisioningMode === 'read_only'
                      ? t('只读环境')
                      : t('允许造数')}
                  </Tag>
                  <Tag color={executeEnvPolicy.allowSeedScripts ? 'green' : 'orange'}>
                    {executeEnvPolicy.allowSeedScripts
                      ? t('允许 Seed 脚本')
                      : t('未开启 Seed 脚本')}
                  </Tag>
                </Space>
              ) : undefined
            }
          />
          <Space size={16} wrap>
            <div>
              <div style={{ marginBottom: 6 }}>{t('执行环境')}</div>
              <Select
                style={{ width: 280 }}
                value={executeEnvId}
                onChange={setExecuteEnvId}
                placeholder={t('选择环境')}
                options={environments.map((env) => ({
                  value: env.id,
                  label: `${env.name}${env.dataPolicy?.provisioningMode === 'read_only' ? t('（只读）') : ''}`,
                }))}
              />
            </div>
            <div>
              <div style={{ marginBottom: 6 }}>{t('执行阶段')}</div>
              <Select
                style={{ width: 160 }}
                value={executePhase}
                onChange={setExecutePhase}
                options={[
                  { value: 'setup', label: t('Setup（造数）') },
                  { value: 'teardown', label: t('Teardown（清理）') },
                ]}
              />
            </div>
          </Space>
          {executeResult && (
            <Alert
              type={executeResult.status === 'passed' ? 'success' : 'error'}
              showIcon
              message={executeResult.status === 'passed' ? t('执行成功') : t('执行失败')}
              description={
                <Space direction="vertical" size={4}>
                  <Space wrap size={4}>
                    <Tag color="blue">
                      {t('影响 {count} 行', { count: executeResult.affectedRows })}
                    </Tag>
                    <Tag>{t('语句数 {count}', { count: executeResult.statementCount })}</Tag>
                    <Tag>{t('耗时 {ms}ms', { ms: executeResult.durationMs })}</Tag>
                  </Space>
                  {executeResult.error && (
                    <span style={{ color: '#cf1322', wordBreak: 'break-all' }}>
                      {executeResult.error}
                    </span>
                  )}
                </Space>
              }
            />
          )}
        </Space>
      </Modal>
    </div>
  );
}
