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
  Switch,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { type ModelConfig, modelsApi } from '@/services/api';
import { getStoredUser } from '@/services/http';

export const PROVIDER_OPTIONS = [
  { value: 'openai-compatible', label: 'OpenAI-compatible' },
  { value: 'anthropic', label: 'Anthropic' },
];

const QUICK_TEMPLATES = [
  {
    key: 'openai',
    label: 'OpenAI',
    provider: 'openai-compatible' as const,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    provider: 'openai-compatible' as const,
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    key: 'qwen',
    label: '通义千问',
    provider: 'openai-compatible' as const,
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  {
    key: 'other',
    label: '其他',
    provider: 'openai-compatible' as const,
    baseUrl: '',
    model: '',
  },
];

function normalizeProvider(value: string): ModelConfig['provider'] {
  return value === 'anthropic' ? 'anthropic' : 'openai-compatible';
}

function providerLabel(value: string): string {
  return normalizeProvider(value) === 'anthropic' ? 'Anthropic' : 'OpenAI-compatible';
}

interface ModelFormValues {
  name: string;
  provider: ModelConfig['provider'];
  baseUrl: string;
  model: string;
  apiKey?: string;
  isDefault?: boolean;
  enabled?: boolean;
}

export function ModelConfigManager() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const user = getStoredUser();
  const canManage = user?.role === 'admin';
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ModelConfig | null>(null);
  const [form] = Form.useForm<ModelFormValues>();

  const modelsQuery = useQuery({
    queryKey: ['model-configs'],
    queryFn: () => modelsApi.list(),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['model-configs'] });
    queryClient.invalidateQueries({ queryKey: ['project'] });
  };

  const saveMutation = useMutation({
    mutationFn: (values: ModelFormValues) => {
      if (editing) {
        const { apiKey, ...rest } = values;
        return modelsApi.update(editing.id, {
          ...rest,
          ...(apiKey ? { apiKey } : {}),
        });
      }
      return modelsApi.create({
        ...values,
        apiKey: values.apiKey ?? '',
      });
    },
    onSuccess: () => {
      message.success(editing ? t('模型配置已更新') : t('模型配置已创建'));
      setModalOpen(false);
      setEditing(null);
      form.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => modelsApi.remove(id),
    onSuccess: () => {
      message.success(t('模型配置已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <div>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={t('模型配置为实例级共享配置（仅支持 API 模型 / BYOK）')}
        description={t(
          '在此配置实例共享的模型服务；项目在「概览 → 关联模型」中选择要使用的模型（未关联时 AI 功能自动回退到确定性 fixture / 规则层）。标记为默认的模型会作为项目关联时的推荐项。',
        )}
      />
      <Space style={{ marginBottom: 16 }} wrap>
        <Button
          type="primary"
          disabled={!canManage}
          onClick={() => {
            setEditing(null);
            form.resetFields();
            form.setFieldsValue({
              provider: 'openai-compatible',
              isDefault: false,
              enabled: true,
            });
            setModalOpen(true);
          }}
        >
          {t('新建模型配置')}
        </Button>
        {!canManage && <Tag>{t('仅实例管理员可新增 / 修改 / 删除模型配置')}</Tag>}
      </Space>

      <Table<ModelConfig>
        rowKey="id"
        loading={modelsQuery.isLoading}
        dataSource={modelsQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: t('名称'), dataIndex: 'name' },
          {
            title: 'Provider',
            dataIndex: 'provider',
            width: 160,
            render: (value: string) => providerLabel(value),
          },
          { title: t('模型'), dataIndex: 'model' },
          { title: 'Base URL', dataIndex: 'baseUrl', ellipsis: true },
          { title: 'API Key', dataIndex: 'apiKeyMasked', width: 120 },
          {
            title: t('默认'),
            dataIndex: 'isDefault',
            width: 80,
            render: (value: boolean) => (value ? <Tag color="blue">{t('默认')}</Tag> : '-'),
          },
          {
            title: t('启用'),
            dataIndex: 'enabled',
            width: 80,
            render: (value: boolean) =>
              value ? <Tag color="green">{t('启用')}</Tag> : <Tag>{t('停用')}</Tag>,
          },
          {
            title: t('操作'),
            width: 160,
            render: (_, record) => (
              <Space>
                <Button
                  type="link"
                  size="small"
                  disabled={!canManage}
                  onClick={() => {
                    setEditing(record);
                    form.setFieldsValue({
                      name: record.name,
                      provider: normalizeProvider(record.provider),
                      baseUrl: record.baseUrl,
                      model: record.model,
                      isDefault: record.isDefault,
                      enabled: record.enabled,
                    });
                    setModalOpen(true);
                  }}
                >
                  {t('编辑')}
                </Button>
                <Popconfirm
                  title={t('确定删除该模型配置？关联该模型的项目将回退到默认模型')}
                  onConfirm={() => deleteMutation.mutate(record.id)}
                  disabled={!canManage}
                >
                  <Button type="link" danger size="small" disabled={!canManage}>
                    {t('删除')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? t('编辑模型配置') : t('新建模型配置')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label={t('配置名称')}
            name="name"
            rules={[{ required: true, message: t('请输入配置名称') }]}
          >
            <Input placeholder={t('例如：DeepSeek 生产生成模型')} maxLength={80} />
          </Form.Item>
          <Form.Item
            label="Provider"
            name="provider"
            rules={[{ required: true }]}
            style={{ marginBottom: 8 }}
          >
            <Select options={PROVIDER_OPTIONS} />
          </Form.Item>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 4,
              marginBottom: 16,
            }}
          >
            <span style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
              {t('快速填充：')}
            </span>
            {QUICK_TEMPLATES.map((template) => (
              <Button
                key={template.key}
                type="text"
                size="small"
                style={{ paddingInline: 6, height: 24 }}
                onClick={() =>
                  form.setFieldsValue({
                    provider: template.provider,
                    baseUrl: template.baseUrl,
                    model: template.model,
                  })
                }
              >
                {t(template.label)}
              </Button>
            ))}
          </div>
          <Form.Item
            label="Base URL"
            name="baseUrl"
            rules={[
              { required: true, message: t('请输入 Base URL') },
              { type: 'url', message: t('URL 格式不正确') },
            ]}
          >
            <Input placeholder={t('例如：https://api.openai.com/v1')} />
          </Form.Item>
          <Form.Item
            label={t('模型名称')}
            name="model"
            rules={[{ required: true, message: t('请输入模型名称') }]}
          >
            <Input placeholder={t('例如：gpt-4.1 / claude-sonnet-4-5')} />
          </Form.Item>
          <Form.Item
            label={editing ? t('API Key（留空则不修改）') : 'API Key'}
            name="apiKey"
            rules={editing ? [] : [{ required: true, message: t('请输入 API Key') }]}
          >
            <Input.Password
              placeholder={t('仅加密存储，界面脱敏显示')}
              autoComplete="new-password"
            />
          </Form.Item>
          <Space size={24}>
            <Form.Item label={t('设为默认')} name="isDefault" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label={t('启用')} name="enabled" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}
