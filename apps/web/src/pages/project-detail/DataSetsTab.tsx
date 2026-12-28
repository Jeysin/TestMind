import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Drawer, Form, Input, message, Popconfirm, Space, Table, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { useI18n } from '@/i18n';
import { dataSetsApi, type TestDataSet } from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { DataCleanupPanel } from './data/DataCleanupPanel';
import { DataDashboardPanel } from './data/DataDashboardPanel';
import { DataFixturesPanel } from './data/DataFixturesPanel';
import { DataResourcesPanel } from './data/DataResourcesPanel';
import { DataSeedScriptsPanel } from './data/DataSeedScriptsPanel';
import { DataSourcesPanel } from './data/DataSourcesPanel';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

interface DataSetFormValues {
  name: string;
  description?: string;
  rowsText: string;
}

function DatasetsPanel({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [editing, setEditing] = useState<TestDataSet | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<DataSetFormValues>();

  const dataSetsQuery = useQuery({
    queryKey: ['project', projectId, 'data-sets'],
    queryFn: () => dataSetsApi.list(projectId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-sets'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);

  const saveMutation = useMutation({
    mutationFn: (values: DataSetFormValues) => {
      let rows: Array<Record<string, unknown>>;
      try {
        const parsed = JSON.parse(values.rowsText || '[]') as unknown;
        if (
          !Array.isArray(parsed) ||
          parsed.some((row) => !row || typeof row !== 'object' || Array.isArray(row))
        ) {
          throw new Error('rows must be an array of objects');
        }
        rows = parsed as Array<Record<string, unknown>>;
      } catch {
        throw new Error(t('数据集内容必须是 JSON 对象数组，例如 [{"statusFilter":"open"}]'));
      }
      const body = { name: values.name, description: values.description ?? '', rows };
      return editing
        ? dataSetsApi.update(projectId, editing.id, body)
        : dataSetsApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editing ? t('数据集已更新') : t('数据集已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (dataSetId: string) => dataSetsApi.remove(projectId, dataSetId),
    onSuccess: () => {
      message.success(t('数据集已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({ name: '', description: '', rowsText: '[\n  {}\n]' });
    setModalOpen(true);
  };

  const openEdit = (dataSet: TestDataSet) => {
    setEditing(dataSet);
    form.setFieldsValue({
      name: dataSet.name,
      description: dataSet.description,
      rowsText: JSON.stringify(dataSet.rows ?? [], null, 2),
    });
    setModalOpen(true);
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          {t('新建数据集')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成测试数据')}
          title={t('AI 生成测试数据')}
          description={t(
            'AI 将结合接口参数与现有用例生成可复用的测试数据集；你可以补充需要覆盖的字段或业务场景。',
          )}
          disabled={!canEdit || hasActiveTask}
          loading={createTask.isPending}
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'test_data_sets',
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('数据集行中的字段可在用例请求中通过 {{字段名}} 引用，每行迭代执行一次')}
        </span>
        {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
      </Space>

      <AiGenerationProgress projectId={projectId} tasks={tasks} type="test_data_sets" />

      <Table<TestDataSet>
        rowKey="id"
        loading={dataSetsQuery.isLoading}
        dataSource={dataSetsQuery.data?.items ?? []}
        pagination={false}
        scroll={{ x: 1110 }}
        columns={[
          { title: t('名称'), dataIndex: 'name', width: 240, ellipsis: true },
          { title: t('描述'), dataIndex: 'description', width: 320, ellipsis: true },
          {
            title: t('数据行数'),
            width: 100,
            render: (_, record) => (
              <Tag>{t('{count} 行', { count: record.rows?.length ?? 0 })}</Tag>
            ),
          },
          {
            title: t('字段'),
            width: 300,
            render: (_, record) => {
              const keys = new Set<string>();
              for (const row of record.rows ?? []) {
                for (const key of Object.keys(row)) keys.add(key);
              }
              return keys.size > 0 ? (
                <Space wrap size={4}>
                  {[...keys].map((key) => (
                    <Tag key={key} color="geekblue">
                      {key}
                    </Tag>
                  ))}
                </Space>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>{t('无字段')}</span>
              );
            },
          },
          {
            title: t('操作'),
            width: 150,
            render: (_, record) => (
              <Space size={0}>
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
                    title={t('确定删除该数据集？')}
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
        title={editing ? t('编辑数据集') : t('新建数据集')}
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        width={820}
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
                      label={t('名称')}
                      name="name"
                      rules={[{ required: true, message: t('请输入数据集名称') }]}
                    >
                      <Input maxLength={200} />
                    </Form.Item>
                    <Form.Item label={t('描述')} name="description">
                      <Input.TextArea rows={3} />
                    </Form.Item>
                  </div>
                ),
              },
              {
                key: 'rows',
                label: t('数据行'),
                forceRender: true,
                children: (
                  <Form.Item
                    label={t('数据行（JSON 对象数组）')}
                    name="rowsText"
                    rules={[{ required: true, message: t('请输入数据行') }]}
                  >
                    <Input.TextArea
                      rows={18}
                      style={{
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                        fontSize: 12,
                        lineHeight: 1.6,
                      }}
                    />
                  </Form.Item>
                ),
              },
            ]}
          />
        </Form>
      </Drawer>
    </div>
  );
}

export function DataSetsTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const canAdmin = role === 'owner' || role === 'admin';
  const items = [
    {
      key: 'datasets',
      label: t('数据集'),
      children: <DatasetsPanel projectId={projectId} role={role} />,
    },
    {
      key: 'resources',
      label: t('数据资源'),
      children: <DataResourcesPanel projectId={projectId} role={role} />,
    },
    {
      key: 'fixtures',
      label: t('前置造数'),
      children: <DataFixturesPanel projectId={projectId} role={role} />,
    },
    ...(canAdmin
      ? [
          {
            key: 'sources',
            label: t('数据源'),
            children: <DataSourcesPanel projectId={projectId} role={role} />,
          },
          {
            key: 'seed-scripts',
            label: t('数据准备脚本'),
            children: <DataSeedScriptsPanel projectId={projectId} role={role} />,
          },
        ]
      : []),
    {
      key: 'cleanup',
      label: t('清理任务'),
      children: <DataCleanupPanel projectId={projectId} role={role} />,
    },
    {
      key: 'dashboard',
      label: t('数据看板'),
      children: <DataDashboardPanel projectId={projectId} />,
    },
  ];
  return <Tabs items={items} destroyOnHidden />;
}
