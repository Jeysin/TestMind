import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Popconfirm, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { dataSetsApi, type TestDataSet } from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

interface DataSetFormValues {
  name: string;
  description?: string;
  rowsText: string;
}

export function DataSetsTab({ projectId, role }: { projectId: string; role: string }) {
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

  const { hasActiveTask } = useGenerationTasks(projectId, () => {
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
        throw new Error('数据集内容必须是 JSON 对象数组，例如 [{"statusFilter":"open"}]');
      }
      const body = { name: values.name, description: values.description ?? '', rows };
      return editing
        ? dataSetsApi.update(projectId, editing.id, body)
        : dataSetsApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editing ? '数据集已更新' : '数据集已创建');
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (dataSetId: string) => dataSetsApi.remove(projectId, dataSetId),
    onSuccess: () => {
      message.success('数据集已删除');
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
          新建数据集
        </Button>
        <AiGenerateButton
          label="AI 生成测试数据"
          title="AI 生成测试数据"
          description="AI 将结合接口参数与现有用例生成可复用的测试数据集；你可以补充需要覆盖的字段或业务场景。"
          disabled={!canEdit || hasActiveTask}
          loading={createTask.isPending}
          onGenerate={(prompt) =>
            createTask.mutate({ type: 'test_data_sets', ...(prompt ? { prompt } : {}) })
          }
        />
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          数据集行中的字段可在用例请求中通过 {'{{字段名}}'} 引用，每行迭代执行一次
        </span>
        {hasActiveTask && <Tag color="processing">生成中...</Tag>}
      </Space>

      <Table<TestDataSet>
        rowKey="id"
        loading={dataSetsQuery.isLoading}
        dataSource={dataSetsQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: '名称', dataIndex: 'name' },
          { title: '描述', dataIndex: 'description', ellipsis: true },
          {
            title: '数据行数',
            width: 100,
            render: (_, record) => <Tag>{record.rows?.length ?? 0} 行</Tag>,
          },
          {
            title: '字段',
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
                <span style={{ color: 'var(--tm-text-tertiary)' }}>无字段</span>
              );
            },
          },
          {
            title: '操作',
            width: 150,
            render: (_, record) => (
              <Space size={0}>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  编辑
                </Button>
                {canEdit && (
                  <Popconfirm
                    title="确定删除该数据集？"
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small">
                      删除
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? '编辑数据集' : '新建数据集'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={720}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label="名称"
            name="name"
            rules={[{ required: true, message: '请输入数据集名称' }]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item
            label="数据行（JSON 对象数组）"
            name="rowsText"
            rules={[{ required: true, message: '请输入数据行' }]}
          >
            <Input.TextArea rows={10} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
