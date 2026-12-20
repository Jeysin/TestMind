import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Popconfirm, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { type Iteration, planningApi, type Requirement } from '@/services/api';

const PRIORITY_OPTIONS = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'urgent', label: '紧急' },
];

const STATUS_OPTIONS = [
  { value: 'open', label: '待处理' },
  { value: 'in_progress', label: '进行中' },
  { value: 'done', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
];

const ITERATION_STATUS_OPTIONS = [
  { value: 'planned', label: '计划中' },
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
];

export function PlanningTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';

  const [iterationModalOpen, setIterationModalOpen] = useState(false);
  const [editingIteration, setEditingIteration] = useState<Iteration | null>(null);
  const [iterationForm] = Form.useForm<{
    name: string;
    goal?: string;
    status?: Iteration['status'];
    startAt?: string;
    endAt?: string;
  }>();

  const [requirementModalOpen, setRequirementModalOpen] = useState(false);
  const [editingRequirement, setEditingRequirement] = useState<Requirement | null>(null);
  const [requirementForm] = Form.useForm<{
    title: string;
    description?: string;
    priority?: Requirement['priority'];
    status?: Requirement['status'];
    iterationId?: string | null;
    linkedCaseIdsText?: string;
  }>();

  const iterationsQuery = useQuery({
    queryKey: ['project', projectId, 'iterations'],
    queryFn: () => planningApi.listIterations(projectId),
  });
  const requirementsQuery = useQuery({
    queryKey: ['project', projectId, 'requirements'],
    queryFn: () => planningApi.listRequirements(projectId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'iterations'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'requirements'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const iterationMutation = useMutation({
    mutationFn: (values: {
      name: string;
      goal?: string;
      status?: Iteration['status'];
      startAt?: string;
      endAt?: string;
    }) => {
      const body = {
        name: values.name,
        goal: values.goal ?? '',
        status: values.status ?? 'planned',
        startAt: values.startAt || null,
        endAt: values.endAt || null,
      };
      return editingIteration
        ? planningApi.updateIteration(projectId, editingIteration.id, body)
        : planningApi.createIteration(projectId, body);
    },
    onSuccess: () => {
      message.success(editingIteration ? '迭代已更新' : '迭代已创建');
      setIterationModalOpen(false);
      setEditingIteration(null);
      iterationForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const iterationDelete = useMutation({
    mutationFn: (id: string) => planningApi.removeIteration(projectId, id),
    onSuccess: () => {
      message.success('迭代已删除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const requirementMutation = useMutation({
    mutationFn: (values: {
      title: string;
      description?: string;
      priority?: Requirement['priority'];
      status?: Requirement['status'];
      iterationId?: string | null;
      linkedCaseIdsText?: string;
    }) => {
      const linkedCaseIds = (values.linkedCaseIdsText ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const body = {
        title: values.title,
        description: values.description ?? '',
        priority: values.priority ?? 'medium',
        status: values.status ?? 'open',
        iterationId: values.iterationId || null,
        linkedCaseIds,
      };
      return editingRequirement
        ? planningApi.updateRequirement(projectId, editingRequirement.id, body)
        : planningApi.createRequirement(projectId, body);
    },
    onSuccess: () => {
      message.success(editingRequirement ? '需求已更新' : '需求已创建');
      setRequirementModalOpen(false);
      setEditingRequirement(null);
      requirementForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const requirementDelete = useMutation({
    mutationFn: (id: string) => planningApi.removeRequirement(projectId, id),
    onSuccess: () => {
      message.success('需求已删除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const iterations = iterationsQuery.data?.items ?? [];
  const iterationName = (id: string | null) =>
    iterations.find((item) => item.id === id)?.name ?? '-';

  return (
    <div>
      <Space style={{ marginBottom: 16 }}>
        <Button
          type="primary"
          disabled={!canEdit}
          onClick={() => {
            setEditingIteration(null);
            iterationForm.resetFields();
            setIterationModalOpen(true);
          }}
        >
          新建迭代
        </Button>
      </Space>
      <Table<Iteration>
        rowKey="id"
        size="small"
        loading={iterationsQuery.isLoading}
        dataSource={iterations}
        pagination={false}
        columns={[
          { title: '迭代名称', dataIndex: 'name' },
          { title: '目标', dataIndex: 'goal', render: (value: string) => value || '-' },
          {
            title: '状态',
            dataIndex: 'status',
            width: 110,
            render: (value: string) => (
              <Tag
                color={value === 'active' ? 'blue' : value === 'completed' ? 'green' : 'default'}
              >
                {ITERATION_STATUS_OPTIONS.find((item) => item.value === value)?.label ?? value}
              </Tag>
            ),
          },
          {
            title: '起止日期',
            width: 200,
            render: (_, record) => `${record.startAt ?? '-'} ~ ${record.endAt ?? '-'}`,
          },
          {
            title: '操作',
            width: 160,
            render: (_, record) => (
              <Space>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => {
                    setEditingIteration(record);
                    iterationForm.setFieldsValue({
                      name: record.name,
                      goal: record.goal,
                      status: record.status,
                      startAt: record.startAt ?? undefined,
                      endAt: record.endAt ?? undefined,
                    });
                    setIterationModalOpen(true);
                  }}
                >
                  编辑
                </Button>
                <Popconfirm
                  title="确定删除该迭代？"
                  onConfirm={() => iterationDelete.mutate(record.id)}
                  disabled={!canEdit}
                >
                  <Button type="link" danger size="small" disabled={!canEdit}>
                    删除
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
          disabled={!canEdit}
          onClick={() => {
            setEditingRequirement(null);
            requirementForm.resetFields();
            setRequirementModalOpen(true);
          }}
        >
          新建需求
        </Button>
      </Space>
      <Table<Requirement>
        rowKey="id"
        loading={requirementsQuery.isLoading}
        dataSource={requirementsQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: '需求标题', dataIndex: 'title' },
          {
            title: '优先级',
            dataIndex: 'priority',
            width: 90,
            render: (value: string) => (
              <Tag color={value === 'urgent' || value === 'high' ? 'red' : 'blue'}>
                {PRIORITY_OPTIONS.find((item) => item.value === value)?.label ?? value}
              </Tag>
            ),
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 100,
            render: (value: string) => (
              <Tag color={value === 'done' ? 'green' : 'default'}>
                {STATUS_OPTIONS.find((item) => item.value === value)?.label ?? value}
              </Tag>
            ),
          },
          {
            title: '所属迭代',
            dataIndex: 'iterationId',
            width: 150,
            render: (value: string | null) => iterationName(value),
          },
          {
            title: '关联用例',
            dataIndex: 'linkedCaseIds',
            width: 100,
            render: (value: string[]) => (value?.length ?? 0) || '-',
          },
          {
            title: '操作',
            width: 160,
            render: (_, record) => (
              <Space>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => {
                    setEditingRequirement(record);
                    requirementForm.setFieldsValue({
                      title: record.title,
                      description: record.description,
                      priority: record.priority,
                      status: record.status,
                      iterationId: record.iterationId,
                      linkedCaseIdsText: (record.linkedCaseIds ?? []).join(', '),
                    });
                    setRequirementModalOpen(true);
                  }}
                >
                  编辑
                </Button>
                <Popconfirm
                  title="确定删除该需求？"
                  onConfirm={() => requirementDelete.mutate(record.id)}
                  disabled={!canEdit}
                >
                  <Button type="link" danger size="small" disabled={!canEdit}>
                    删除
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editingIteration ? '编辑迭代' : '新建迭代'}
        open={iterationModalOpen}
        onCancel={() => setIterationModalOpen(false)}
        onOk={() => iterationForm.submit()}
        confirmLoading={iterationMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={iterationForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => iterationMutation.mutate(values)}
        >
          <Form.Item
            label="迭代名称"
            name="name"
            rules={[{ required: true, message: '请输入迭代名称' }]}
          >
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item label="目标" name="goal">
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>
          <Form.Item label="状态" name="status" initialValue="planned">
            <Select options={ITERATION_STATUS_OPTIONS} />
          </Form.Item>
          <Space>
            <Form.Item label="开始日期" name="startAt">
              <Input placeholder="YYYY-MM-DD" />
            </Form.Item>
            <Form.Item label="结束日期" name="endAt">
              <Input placeholder="YYYY-MM-DD" />
            </Form.Item>
          </Space>
        </Form>
      </Modal>

      <Modal
        title={editingRequirement ? '编辑需求' : '新建需求'}
        open={requirementModalOpen}
        onCancel={() => setRequirementModalOpen(false)}
        onOk={() => requirementForm.submit()}
        confirmLoading={requirementMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={requirementForm}
          layout="vertical"
          requiredMark={false}
          initialValues={{ priority: 'medium', status: 'open' }}
          onFinish={(values) => requirementMutation.mutate(values)}
        >
          <Form.Item
            label="需求标题"
            name="title"
            rules={[{ required: true, message: '请输入需求标题' }]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={3} maxLength={5000} />
          </Form.Item>
          <Space>
            <Form.Item label="优先级" name="priority">
              <Select options={PRIORITY_OPTIONS} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item label="状态" name="status">
              <Select options={STATUS_OPTIONS} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item label="所属迭代" name="iterationId">
              <Select
                allowClear
                placeholder="无"
                style={{ width: 180 }}
                options={iterations.map((item) => ({ value: item.id, label: item.name }))}
              />
            </Form.Item>
          </Space>
          <Form.Item label="关联用例 ID（逗号分隔）" name="linkedCaseIdsText">
            <Input placeholder="用例 ID 列表，后续由测试用例模块填充" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
