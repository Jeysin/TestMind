import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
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
import { type ModelConfig, modelsApi } from '@/services/api';

const PROVIDER_OPTIONS = [
  { value: 'openai-compatible', label: 'OpenAI-compatible' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'qwen', label: '通义千问 Qwen' },
];

interface ModelFormValues {
  name: string;
  provider: ModelConfig['provider'];
  baseUrl: string;
  model: string;
  apiKey?: string;
  isDefault?: boolean;
  enabled?: boolean;
}

export function ModelConfigsTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canManage = role === 'owner' || role === 'admin';
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ModelConfig | null>(null);
  const [form] = Form.useForm<ModelFormValues>();

  const modelsQuery = useQuery({
    queryKey: ['project', projectId, 'model-configs'],
    queryFn: () => modelsApi.list(projectId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'model-configs'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const saveMutation = useMutation({
    mutationFn: (values: ModelFormValues) => {
      if (editing) {
        const { apiKey, ...rest } = values;
        return modelsApi.update(projectId, editing.id, {
          ...rest,
          ...(apiKey ? { apiKey } : {}),
        });
      }
      return modelsApi.create(projectId, {
        ...values,
        apiKey: values.apiKey ?? '',
      });
    },
    onSuccess: () => {
      message.success(editing ? '模型配置已更新' : '模型配置已创建');
      setModalOpen(false);
      setEditing(null);
      form.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => modelsApi.remove(projectId, id),
    onSuccess: () => {
      message.success('模型配置已删除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <div>
      <Space style={{ marginBottom: 16 }}>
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
          新建模型配置
        </Button>
        <Tag>仅支持 API 模型（BYOK）；不接入本地模型</Tag>
      </Space>

      <Table<ModelConfig>
        rowKey="id"
        loading={modelsQuery.isLoading}
        dataSource={modelsQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: '名称', dataIndex: 'name' },
          {
            title: 'Provider',
            dataIndex: 'provider',
            width: 160,
            render: (value: string) =>
              PROVIDER_OPTIONS.find((item) => item.value === value)?.label ?? value,
          },
          { title: '模型', dataIndex: 'model' },
          { title: 'Base URL', dataIndex: 'baseUrl', ellipsis: true },
          { title: 'API Key', dataIndex: 'apiKeyMasked', width: 120 },
          {
            title: '默认',
            dataIndex: 'isDefault',
            width: 80,
            render: (value: boolean) => (value ? <Tag color="blue">默认</Tag> : '-'),
          },
          {
            title: '启用',
            dataIndex: 'enabled',
            width: 80,
            render: (value: boolean) => (value ? <Tag color="green">启用</Tag> : <Tag>停用</Tag>),
          },
          {
            title: '操作',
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
                      provider: record.provider,
                      baseUrl: record.baseUrl,
                      model: record.model,
                      isDefault: record.isDefault,
                      enabled: record.enabled,
                    });
                    setModalOpen(true);
                  }}
                >
                  编辑
                </Button>
                <Popconfirm
                  title="确定删除该模型配置？"
                  onConfirm={() => deleteMutation.mutate(record.id)}
                  disabled={!canManage}
                >
                  <Button type="link" danger size="small" disabled={!canManage}>
                    删除
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? '编辑模型配置' : '新建模型配置'}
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
            label="配置名称"
            name="name"
            rules={[{ required: true, message: '请输入配置名称' }]}
          >
            <Input placeholder="例如：生产生成模型" maxLength={80} />
          </Form.Item>
          <Form.Item label="Provider" name="provider" rules={[{ required: true }]}>
            <Select options={PROVIDER_OPTIONS} />
          </Form.Item>
          <Form.Item
            label="Base URL"
            name="baseUrl"
            rules={[
              { required: true, message: '请输入 Base URL' },
              { type: 'url', message: 'URL 格式不正确' },
            ]}
          >
            <Input placeholder="https://api.openai.com/v1" />
          </Form.Item>
          <Form.Item
            label="模型名称"
            name="model"
            rules={[{ required: true, message: '请输入模型名称' }]}
          >
            <Input placeholder="例如：gpt-4.1" />
          </Form.Item>
          <Form.Item
            label={editing ? 'API Key（留空则不修改）' : 'API Key'}
            name="apiKey"
            rules={editing ? [] : [{ required: true, message: '请输入 API Key' }]}
          >
            <Input.Password placeholder="仅加密存储，界面脱敏显示" autoComplete="new-password" />
          </Form.Item>
          <Space size={24}>
            <Form.Item label="设为默认" name="isDefault" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label="启用" name="enabled" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}
