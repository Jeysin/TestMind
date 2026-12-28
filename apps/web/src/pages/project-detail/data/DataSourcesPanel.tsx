import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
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
import { formatDateTime, useI18n } from '@/i18n';
import { enumTagMeta } from '@/i18n/enums';
import { type DataSourceItem, dataSourcesApi } from '@/services/api';

interface SourceFormValues {
  name: string;
  type: 'postgres' | 'mysql';
  host: string;
  port?: number;
  database: string;
  user: string;
  password?: string;
  ssl?: boolean;
  allowTablesText?: string;
  queryTimeoutMs?: number;
}

export function DataSourcesPanel({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canAdmin = role === 'owner' || role === 'admin';
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DataSourceItem | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [form] = Form.useForm<SourceFormValues>();
  const typeValue = Form.useWatch('type', form);

  const sourcesQuery = useQuery({
    queryKey: ['project', projectId, 'data-sources'],
    queryFn: () => dataSourcesApi.list(projectId),
    enabled: canAdmin,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-sources'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-dashboard'] });
  };

  const saveMutation = useMutation({
    mutationFn: (values: SourceFormValues) => {
      const allowTables = (values.allowTablesText ?? '')
        .split(/[\s,，\n]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      const config = {
        host: values.host.trim(),
        ...(values.port ? { port: values.port } : {}),
        database: values.database.trim(),
        user: values.user.trim(),
        ...(values.password ? { password: values.password } : {}),
        ...(values.ssl ? { ssl: true } : {}),
        ...(allowTables.length > 0 ? { allowTables } : {}),
        ...(values.queryTimeoutMs ? { queryTimeoutMs: values.queryTimeoutMs } : {}),
      };
      const body = { name: values.name.trim(), type: values.type, config };
      return editing
        ? dataSourcesApi.update(projectId, editing.id, body)
        : dataSourcesApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editing ? t('数据源已更新') : t('数据源已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (sourceId: string) => dataSourcesApi.remove(projectId, sourceId),
    onSuccess: () => {
      message.success(t('数据源已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const testMutation = useMutation({
    mutationFn: (sourceId: string) => dataSourcesApi.testConnection(projectId, sourceId),
    onMutate: (sourceId) => setTestingId(sourceId),
    onSuccess: (result) => {
      if (result.ok) {
        message.success(t('连接成功（耗时 {ms}ms）', { ms: result.latencyMs }));
      } else {
        message.error(t('连接失败：{error}', { error: result.error ?? '-' }));
      }
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
    onSettled: () => setTestingId(null),
  });

  if (!canAdmin) {
    return <Alert type="info" showIcon message={t('仅项目所有者或管理员可管理数据源')} />;
  }

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ type: 'postgres', port: 5432, ssl: false, queryTimeoutMs: 5000 });
    setModalOpen(true);
  };

  const openEdit = (record: DataSourceItem) => {
    setEditing(record);
    form.setFieldsValue({
      name: record.name,
      type: record.type === 'mysql' ? 'mysql' : 'postgres',
      host: record.config.host,
      port: record.config.port,
      database: record.config.database,
      user: record.config.user,
      password: '',
      ssl: Boolean(record.config.ssl),
      allowTablesText: (record.config.allowTables ?? []).join(', '),
      queryTimeoutMs: record.config.queryTimeoutMs,
    });
    setModalOpen(true);
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" onClick={openCreate}>
          {t('新建数据源')}
        </Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('数据源用于受限 SQL 查询、SQL 数据资源与数据准备脚本；密码加密存储且不会回显。')}
        </span>
      </Space>

      <Table<DataSourceItem>
        rowKey="id"
        loading={sourcesQuery.isLoading}
        dataSource={sourcesQuery.data?.items ?? []}
        pagination={false}
        scroll={{ x: 1200 }}
        columns={[
          { title: t('名称'), dataIndex: 'name', width: 160, ellipsis: true },
          {
            title: t('类型'),
            dataIndex: 'type',
            width: 100,
            render: (value: string) => <Tag color="blue">{value.toUpperCase()}</Tag>,
          },
          {
            title: t('连接状态'),
            dataIndex: 'status',
            width: 120,
            render: (value: string) => {
              const meta = enumTagMeta('dataSourceStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('连接信息'),
            width: 300,
            render: (_, record) => (
              <div style={{ fontSize: 12, lineHeight: '20px' }}>
                <div>
                  {record.config.host}:{record.config.port} / {record.config.database}
                </div>
                <div style={{ color: 'var(--tm-text-secondary)' }}>
                  {t('用户：{user} · 密码：{password}', {
                    user: record.config.user,
                    password: record.config.hasPassword ? t('已配置') : t('未配置'),
                  })}
                </div>
                {record.config.allowTables && record.config.allowTables.length > 0 && (
                  <div style={{ color: 'var(--tm-text-tertiary)' }}>
                    {t('允许表：{tables}', { tables: record.config.allowTables.join(', ') })}
                  </div>
                )}
              </div>
            ),
          },
          {
            title: t('最近测试'),
            width: 220,
            render: (_, record) => (
              <div style={{ fontSize: 12 }}>
                <div>{record.lastTestedAt ? formatDateTime(record.lastTestedAt) : '-'}</div>
                {record.lastError && (
                  <div style={{ color: '#cf1322', wordBreak: 'break-all' }}>{record.lastError}</div>
                )}
              </div>
            ),
          },
          {
            title: t('操作'),
            width: 230,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button
                  type="link"
                  size="small"
                  loading={testingId === record.id}
                  onClick={() => testMutation.mutate(record.id)}
                >
                  {t('测试连接')}
                </Button>
                <Button type="link" size="small" onClick={() => openEdit(record)}>
                  {t('编辑')}
                </Button>
                <Popconfirm
                  title={t('确定删除该数据源？')}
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
        title={editing ? t('编辑数据源') : t('新建数据源')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={680}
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
            <Form.Item label={t('类型')} name="type" rules={[{ required: true }]}>
              <Select
                style={{ width: 180 }}
                onChange={(value) => {
                  if (!form.getFieldValue('port')) {
                    form.setFieldValue('port', value === 'mysql' ? 3306 : 5432);
                  }
                }}
                options={[
                  { value: 'postgres', label: 'PostgreSQL' },
                  { value: 'mysql', label: 'MySQL' },
                ]}
              />
            </Form.Item>
          </Space>
          <Space size={16} wrap style={{ width: '100%' }}>
            <Form.Item
              label={t('主机')}
              name="host"
              rules={[{ required: true, message: t('请输入主机地址') }]}
            >
              <Input style={{ width: 300 }} placeholder="db.example.com" maxLength={300} />
            </Form.Item>
            <Form.Item label={t('端口')} name="port">
              <InputNumber
                style={{ width: 140 }}
                min={1}
                max={65535}
                placeholder={typeValue === 'mysql' ? '3306' : '5432'}
              />
            </Form.Item>
          </Space>
          <Space size={16} wrap style={{ width: '100%' }}>
            <Form.Item
              label={t('数据库')}
              name="database"
              rules={[{ required: true, message: t('请输入数据库名') }]}
            >
              <Input style={{ width: 300 }} maxLength={200} />
            </Form.Item>
            <Form.Item
              label={t('用户名')}
              name="user"
              rules={[{ required: true, message: t('请输入用户名') }]}
            >
              <Input style={{ width: 240 }} maxLength={200} autoComplete="off" />
            </Form.Item>
          </Space>
          <Form.Item
            label={t('密码')}
            name="password"
            rules={editing ? [] : [{ required: true, message: t('请输入数据库密码') }]}
            extra={editing ? t('留空则保持原密码不变') : undefined}
          >
            <Input.Password autoComplete="new-password" maxLength={500} />
          </Form.Item>
          <Space size={16} wrap style={{ width: '100%' }}>
            <Form.Item label={t('启用 SSL')} name="ssl" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label={t('查询超时（毫秒）')} name="queryTimeoutMs">
              <InputNumber style={{ width: 160 }} min={500} max={60000} step={500} />
            </Form.Item>
          </Space>
          <Form.Item
            label={t('允许访问的表（逗号或换行分隔，可选）')}
            name="allowTablesText"
            tooltip={t('留空表示不限制表名；SQL 查询仍仅允许只读 SELECT')}
          >
            <Input.TextArea rows={2} placeholder="members, orders" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
