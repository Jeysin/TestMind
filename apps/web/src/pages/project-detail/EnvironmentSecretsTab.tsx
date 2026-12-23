import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Popconfirm, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { type Environment, environmentsApi, type SecretItem, secretsApi } from '@/services/api';

export function EnvironmentSecretsTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const canAdmin = role === 'owner' || role === 'admin';

  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [editingEnv, setEditingEnv] = useState<Environment | null>(null);
  const [envForm] = Form.useForm<{ name: string; baseUrl?: string; variablesText?: string }>();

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

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'environments'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'secrets'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const envMutation = useMutation({
    mutationFn: async (values: { name: string; baseUrl?: string; variablesText?: string }) => {
      let variables: Record<string, string> = {};
      if (values.variablesText?.trim()) {
        try {
          variables = JSON.parse(values.variablesText) as Record<string, string>;
        } catch {
          throw new Error(t('环境变量必须是合法 JSON 对象，例如 {"base":"value"}'));
        }
      }
      const body = { name: values.name, baseUrl: values.baseUrl ?? '', variables };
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
      <Space style={{ marginBottom: 16 }}>
        <Button
          type="primary"
          disabled={!canEdit}
          onClick={() => {
            setEditingEnv(null);
            envForm.resetFields();
            setEnvModalOpen(true);
          }}
        >
          {t('新建环境')}
        </Button>
        <Tag>{t('环境变量以 JSON 存储，非敏感配置；敏感信息请放入密钥')}</Tag>
      </Space>

      <Table<Environment>
        rowKey="id"
        loading={environmentsQuery.isLoading}
        dataSource={environments}
        pagination={false}
        columns={[
          { title: t('环境名称'), dataIndex: 'name' },
          { title: 'Base URL', dataIndex: 'baseUrl', render: (value: string) => value || '-' },
          {
            title: t('变量数'),
            dataIndex: 'variables',
            width: 100,
            render: (value: Record<string, string>) => Object.keys(value ?? {}).length,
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
          <Form.Item
            label={t('环境变量（JSON 对象）')}
            name="variablesText"
            tooltip={t('例如：{"tenant":"demo"}')}
          >
            <Input.TextArea rows={4} placeholder='{"key":"value"}' />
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
