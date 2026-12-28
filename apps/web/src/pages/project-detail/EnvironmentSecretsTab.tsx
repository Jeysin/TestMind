import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { useI18n } from '@/i18n';
import {
  doublesApi,
  type Environment,
  type EnvironmentKind,
  environmentsApi,
  type IsolationLevel,
  type SecretItem,
  secretsApi,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

interface EnvFormValues {
  name: string;
  baseUrl?: string;
  variablesText?: string;
  provisioningMode?: 'allow' | 'read_only';
  allowSeedScripts?: boolean;
  cleanupDelaySeconds?: number;
  kind?: EnvironmentKind;
  isolation?: IsolationLevel;
  doubles?: string[];
  blueprintText?: string;
}

const BLUEPRINT_PLACEHOLDER = `{
  "sut": {
    "image": "node:22-alpine",
    "command": ["node", "server.js"],
    "port": 3000,
    "healthPath": "/health",
    "env": {
      "DATABASE_URL": "\${infra.postgres.url}",
      "REDIS_URL": "\${infra.redis.url}"
    }
  },
  "infra": ["postgres", "redis"]
}`;

export function EnvironmentSecretsTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const canAdmin = role === 'owner' || role === 'admin';

  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [editingEnv, setEditingEnv] = useState<Environment | null>(null);
  const [aiGenOpen, setAiGenOpen] = useState(false);
  const [envForm] = Form.useForm<EnvFormValues>();
  const envKind = Form.useWatch('kind', envForm);
  const refreshedEnvTaskRef = useRef<string | null>(null);

  const [secretModalOpen, setSecretModalOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<SecretItem | null>(null);
  const [secretForm] = Form.useForm<{
    key: string;
    value?: string;
    description?: string;
    environmentId?: string | null;
  }>();

  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const secretsQuery = useQuery({
    queryKey: ['project', projectId, 'secrets'],
    queryFn: () => secretsApi.list(projectId),
  });
  const doublesQuery = useQuery({
    queryKey: ['project', projectId, 'doubles'],
    queryFn: () => doublesApi.list(projectId),
  });
  const doubles = doublesQuery.data?.items ?? [];

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'environments'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'secrets'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation-preflight'] });
  };

  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);

  // Fast tasks may finish between polls (active state never observed), so refresh on any
  // newly succeeded managed_environment task as well.
  useEffect(() => {
    const latestSucceeded = tasks.find(
      (task) => task.type === 'managed_environment' && task.status === 'succeeded',
    );
    if (!latestSucceeded || latestSucceeded.id === refreshedEnvTaskRef.current) return;
    refreshedEnvTaskRef.current = latestSucceeded.id;
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'environments'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation-preflight'] });
  }, [tasks, projectId, queryClient]);

  const envMutation = useMutation({
    mutationFn: async (values: EnvFormValues) => {
      let variables: Record<string, string> = {};
      if (values.variablesText?.trim()) {
        try {
          variables = JSON.parse(values.variablesText) as Record<string, string>;
        } catch {
          throw new Error(t('环境变量必须是合法 JSON 对象，例如 {"base":"value"}'));
        }
      }
      let blueprint: Record<string, unknown> | undefined;
      if (values.blueprintText?.trim()) {
        try {
          blueprint = JSON.parse(values.blueprintText) as Record<string, unknown>;
        } catch {
          throw new Error(t('环境蓝图必须是合法 JSON 对象'));
        }
      }
      const body = {
        name: values.name,
        baseUrl: values.baseUrl ?? '',
        variables,
        kind: values.kind ?? 'attached',
        isolation: values.kind === 'managed' ? (values.isolation ?? 'ephemeral') : 'shared',
        doubles: values.doubles ?? [],
        ...(blueprint ? { blueprint } : {}),
        dataPolicy: {
          provisioningMode: values.provisioningMode ?? 'allow',
          allowSeedScripts: values.allowSeedScripts === true,
          ...(values.cleanupDelaySeconds !== undefined && values.cleanupDelaySeconds !== null
            ? { cleanupDelaySeconds: values.cleanupDelaySeconds }
            : {}),
        },
      };
      return editingEnv
        ? environmentsApi.update(projectId, editingEnv.id, body)
        : environmentsApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editingEnv ? t('环境已更新') : t('环境已创建'));
      setEnvModalOpen(false);
      setEditingEnv(null);
      envForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const envDeleteMutation = useMutation({
    mutationFn: (id: string) => environmentsApi.remove(projectId, id),
    onSuccess: () => {
      message.success(t('环境已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const secretMutation = useMutation({
    mutationFn: async (values: {
      key: string;
      value?: string;
      description?: string;
      environmentId?: string | null;
    }) => {
      if (editingSecret) {
        return secretsApi.update(projectId, editingSecret.id, {
          ...(values.value ? { value: values.value } : {}),
          description: values.description ?? '',
          environmentId: values.environmentId ?? null,
        });
      }
      return secretsApi.create(projectId, {
        key: values.key,
        value: values.value ?? '',
        description: values.description ?? '',
        environmentId: values.environmentId ?? null,
      });
    },
    onSuccess: () => {
      message.success(editingSecret ? t('密钥已更新') : t('密钥已创建'));
      setSecretModalOpen(false);
      setEditingSecret(null);
      secretForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const secretDeleteMutation = useMutation({
    mutationFn: (id: string) => secretsApi.remove(projectId, id),
    onSuccess: () => {
      message.success(t('密钥已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const environments = environmentsQuery.data?.items ?? [];
  const environmentName = (id: string | null) =>
    environments.find((env) => env.id === id)?.name ?? t('全部环境');

  return (
    <div>
      <Space wrap style={{ marginBottom: 16 }}>
        <Button
          type="primary"
          disabled={!canEdit}
          onClick={() => {
            setEditingEnv(null);
            envForm.resetFields();
            envForm.setFieldsValue({
              provisioningMode: 'allow',
              allowSeedScripts: false,
              cleanupDelaySeconds: undefined,
              kind: 'attached',
              isolation: 'shared',
              doubles: [],
              blueprintText: '',
            });
            setEnvModalOpen(true);
          }}
        >
          {t('新建环境')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成托管环境')}
          title={t('AI 生成托管环境')}
          description={t(
            'AI 将结合项目接口模型、源码上下文与依赖替身，自动生成可直接运行的托管环境配置（被测镜像、启动命令、端口、健康检查、环境变量、基础服务与数据策略），并直接创建环境；生成后仍可编辑调整。',
          )}
          placeholder={t(
            '例如：使用镜像 registry.example.com/order-service:test，端口 3000，连接 PostgreSQL 与 Redis，采用封闭网络；留空则由 AI 自动推断',
          )}
          disabled={!canEdit || hasActiveTask}
          loading={createTask.isPending}
          open={aiGenOpen}
          onOpenChange={setAiGenOpen}
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'managed_environment',
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
        <Tag>{t('环境变量以 JSON 存储，非敏感配置；敏感信息请放入密钥')}</Tag>
      </Space>
      <AiGenerationProgress projectId={projectId} tasks={tasks} type="managed_environment" />

      <Table<Environment>
        rowKey="id"
        loading={environmentsQuery.isLoading}
        dataSource={environments}
        pagination={false}
        columns={[
          { title: t('环境名称'), dataIndex: 'name' },
          { title: 'Base URL', dataIndex: 'baseUrl', render: (value: string) => value || '-' },
          {
            title: t('隔离形态'),
            width: 220,
            render: (_, record) => (
              <Space wrap size={4}>
                <Tag color={record.kind === 'managed' ? 'purple' : 'blue'}>
                  {record.kind === 'managed' ? t('托管式') : t('接入式')}
                </Tag>
                <Tag>
                  {record.isolation === 'hermetic'
                    ? t('封闭')
                    : record.isolation === 'ephemeral'
                      ? t('一次性')
                      : t('共享')}
                </Tag>
                {(record.doubles ?? []).length > 0 && (
                  <Tag color="cyan">
                    {t('{count} 个替身', { count: (record.doubles ?? []).length })}
                  </Tag>
                )}
              </Space>
            ),
          },
          {
            title: t('变量数'),
            dataIndex: 'variables',
            width: 100,
            render: (value: Record<string, string>) => Object.keys(value ?? {}).length,
          },
          {
            title: t('数据策略'),
            width: 240,
            render: (_, record) => {
              const policy = record.dataPolicy;
              const readOnly = policy?.provisioningMode === 'read_only';
              return (
                <Space wrap size={4}>
                  <Tag color={readOnly ? 'orange' : 'green'}>
                    {readOnly ? t('只读') : t('允许造数')}
                  </Tag>
                  {policy?.allowSeedScripts && <Tag color="blue">{t('允许 Seed 脚本')}</Tag>}
                  {policy?.cleanupDelaySeconds !== undefined && (
                    <Tag>{t('清理延迟 {seconds}s', { seconds: policy.cleanupDelaySeconds })}</Tag>
                  )}
                </Space>
              );
            },
          },
          {
            title: t('操作'),
            width: 180,
            render: (_, record) => (
              <Space>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => {
                    setEditingEnv(record);
                    envForm.setFieldsValue({
                      name: record.name,
                      baseUrl: record.baseUrl,
                      variablesText: JSON.stringify(record.variables ?? {}, null, 2),
                      provisioningMode: record.dataPolicy?.provisioningMode ?? 'allow',
                      allowSeedScripts: record.dataPolicy?.allowSeedScripts ?? false,
                      cleanupDelaySeconds: record.dataPolicy?.cleanupDelaySeconds,
                      kind: record.kind ?? 'attached',
                      isolation: record.isolation ?? 'shared',
                      doubles: record.doubles ?? [],
                      blueprintText:
                        record.blueprint && Object.keys(record.blueprint).length > 0
                          ? JSON.stringify(record.blueprint, null, 2)
                          : '',
                    });
                    setEnvModalOpen(true);
                  }}
                >
                  {t('编辑')}
                </Button>
                <Popconfirm
                  title={t('确定删除该环境？')}
                  onConfirm={() => envDeleteMutation.mutate(record.id)}
                  disabled={!canAdmin}
                >
                  <Button type="link" danger size="small" disabled={!canAdmin}>
                    {t('删除')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Space style={{ marginTop: 24, marginBottom: 16 }}>
        <Button
          type="primary"
          disabled={!canAdmin}
          onClick={() => {
            setEditingSecret(null);
            secretForm.resetFields();
            setSecretModalOpen(true);
          }}
        >
          {t('新建密钥')}
        </Button>
        <Tag>{t('密钥加密存储，界面仅显示脱敏信息')}</Tag>
      </Space>

      <Table<SecretItem>
        rowKey="id"
        loading={secretsQuery.isLoading}
        dataSource={secretsQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: 'Key', dataIndex: 'key' },
          { title: t('值'), dataIndex: 'valueMasked', width: 120 },
          {
            title: t('环境'),
            dataIndex: 'environmentId',
            width: 160,
            render: (value: string | null) => environmentName(value),
          },
          {
            title: t('描述'),
            dataIndex: 'description',
            render: (value: string) => value || '-',
          },
          {
            title: t('操作'),
            width: 180,
            render: (_, record) => (
              <Space>
                <Button
                  type="link"
                  size="small"
                  disabled={!canAdmin}
                  onClick={() => {
                    setEditingSecret(record);
                    secretForm.setFieldsValue({
                      key: record.key,
                      description: record.description,
                      environmentId: record.environmentId,
                    });
                    setSecretModalOpen(true);
                  }}
                >
                  {t('编辑')}
                </Button>
                <Popconfirm
                  title={t('确定删除该密钥？')}
                  onConfirm={() => secretDeleteMutation.mutate(record.id)}
                  disabled={!canAdmin}
                >
                  <Button type="link" danger size="small" disabled={!canAdmin}>
                    {t('删除')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editingEnv ? t('编辑环境') : t('新建环境')}
        open={envModalOpen}
        onCancel={() => setEnvModalOpen(false)}
        onOk={() => envForm.submit()}
        confirmLoading={envMutation.isPending}
        width={680}
        destroyOnHidden
      >
        <Form
          form={envForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => envMutation.mutate(values)}
        >
          <Form.Item
            label={t('环境名称')}
            name="name"
            rules={[{ required: true, message: t('请输入环境名称') }]}
          >
            <Input placeholder={t('例如：dev / staging / prod')} maxLength={80} />
          </Form.Item>
          <Form.Item label="Base URL" name="baseUrl">
            <Input placeholder="https://api.example.com" maxLength={500} />
          </Form.Item>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>{t('隔离与依赖替身')}</div>
          <Form.Item
            label={t('环境形态')}
            name="kind"
            tooltip={t(
              '接入式：TestMind 只调用已有 baseUrl；托管式：每次运行由 TestMind 拉起被测系统与一次性依赖容器',
            )}
          >
            <Select
              onChange={(value: EnvironmentKind) => {
                if (value === 'attached') envForm.setFieldValue('isolation', 'shared');
                else if ((envForm.getFieldValue('isolation') ?? 'shared') === 'shared') {
                  envForm.setFieldValue('isolation', 'ephemeral');
                }
              }}
              options={[
                { value: 'attached', label: t('接入式（attached）') },
                { value: 'managed', label: t('托管式（managed）') },
              ]}
            />
          </Form.Item>
          <Form.Item
            label={t('隔离等级')}
            name="isolation"
            tooltip={t(
              '共享：使用现有环境；一次性：每次运行独立容器/网络；封闭：一次性 + 无外网，出站只允许替身网关',
            )}
          >
            <Select
              options={[
                { value: 'shared', label: t('共享（shared，接入式默认）') },
                { value: 'ephemeral', label: t('一次性（ephemeral，托管式默认）') },
                { value: 'hermetic', label: t('封闭（hermetic）') },
              ]}
            />
          </Form.Item>
          <Form.Item label={t('关联依赖替身（不选则使用项目全部已批准替身）')} name="doubles">
            <Select
              mode="multiple"
              allowClear
              placeholder={t('选择该环境启用的依赖替身')}
              options={doubles.map((item) => ({
                value: item.id,
                label: `${item.name}（${item.status === 'approved' ? t('已批准') : item.status === 'draft' ? t('草稿') : t('已归档')}）`,
              }))}
            />
          </Form.Item>
          {envKind === 'managed' && !editingEnv && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message={t('无需手写 JSON：让 AI 自动生成完整托管环境配置')}
              description={t(
                'AI 会读取项目接口模型、源码与依赖，自动生成镜像、启动命令、端口、健康检查、基础设施与环境变量，并直接创建环境。',
              )}
              action={
                <Button
                  size="small"
                  type="primary"
                  disabled={!canEdit || hasActiveTask}
                  onClick={() => {
                    setEnvModalOpen(false);
                    setEditingEnv(null);
                    envForm.resetFields();
                    setAiGenOpen(true);
                  }}
                >
                  {t('AI 一键生成')}
                </Button>
              }
            />
          )}
          <Form.Item
            label={t('托管环境蓝图 JSON（仅托管式需要）')}
            name="blueprintText"
            tooltip={t(
              '声明被测系统镜像、启动命令、端口、健康检查与环境变量；infra 可选 postgres / redis / minio，用 ${infra.postgres.url} 等占位符引用',
            )}
          >
            <Input.TextArea
              rows={8}
              placeholder={BLUEPRINT_PLACEHOLDER}
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            />
          </Form.Item>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>{t('数据策略')}</div>
          <Form.Item
            label={t('环境变量（JSON 对象）')}
            name="variablesText"
            tooltip={t('例如：{"tenant":"demo"}')}
          >
            <Input.TextArea rows={4} placeholder='{"key":"value"}' />
          </Form.Item>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>{t('数据策略')}</div>
          <Form.Item
            label={t('数据准备模式')}
            name="provisioningMode"
            extra={t('只读模式（read_only）下禁止执行前置造数夹具与数据准备脚本')}
          >
            <Select
              options={[
                { value: 'allow', label: t('允许造数（allow）') },
                { value: 'read_only', label: t('只读（read_only）') },
              ]}
            />
          </Form.Item>
          <Form.Item name="allowSeedScripts" valuePropName="checked">
            <Checkbox>{t('允许执行数据准备脚本（Seed）')}</Checkbox>
          </Form.Item>
          <Form.Item
            label={t('清理延迟（秒，可选）')}
            name="cleanupDelaySeconds"
            tooltip={t('用例/运行结束后延迟执行 Teardown 清理的时间')}
          >
            <InputNumber style={{ width: 180 }} min={0} max={86400} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingSecret ? t('编辑密钥') : t('新建密钥')}
        open={secretModalOpen}
        onCancel={() => setSecretModalOpen(false)}
        onOk={() => secretForm.submit()}
        confirmLoading={secretMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={secretForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => secretMutation.mutate(values)}
        >
          <Form.Item label="Key" name="key" rules={[{ required: true, message: t('请输入 Key') }]}>
            <Input
              placeholder={t('例如：API_TOKEN')}
              disabled={Boolean(editingSecret)}
              maxLength={120}
            />
          </Form.Item>
          <Form.Item
            label={editingSecret ? t('新值（留空则不修改）') : t('值')}
            name="value"
            rules={editingSecret ? [] : [{ required: true, message: t('请输入密钥值') }]}
          >
            <Input.Password placeholder={t('敏感值不会回显')} autoComplete="new-password" />
          </Form.Item>
          <Form.Item label={t('所属环境（可选）')} name="environmentId">
            <Select
              allowClear
              placeholder={t('全部环境')}
              options={environments.map((env) => ({ value: env.id, label: env.name }))}
            />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
