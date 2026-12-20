import { PageContainer, type ProColumns, ProTable } from '@ant-design/pro-components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Button, Form, Input, Modal, message, Popconfirm, Space, Tag, Typography } from 'antd';
import { useState } from 'react';
import { type Project, projectsApi } from '@/services/api';
import { clearSession, getStoredUser } from '@/services/http';
import { usePageStyles } from '@/styles/common';

interface ProjectForm {
  name: string;
  description?: string;
}

export default function ProjectsPage() {
  const { styles } = usePageStyles();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<ProjectForm>();
  const user = getStoredUser();

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => projectsApi.list({ page: 1, pageSize: 100 }),
  });

  const createMutation = useMutation({
    mutationFn: projectsApi.create,
    onSuccess: (project) => {
      message.success('项目已创建');
      setModalOpen(false);
      form.resetFields();
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      history.push(`/projects/${project.id}`);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'archive' | 'restore' }) =>
      action === 'archive' ? projectsApi.archive(id) : projectsApi.restore(id),
    onSuccess: () => {
      message.success('项目状态已更新');
      queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const handleLogout = async () => {
    const refreshToken = window.localStorage.getItem('tm_refresh_token');
    if (refreshToken) {
      await authApiLogout(refreshToken);
    }
    clearSession();
    history.replace('/login');
  };

  const columns: ProColumns<Project>[] = [
    {
      title: '项目名称',
      dataIndex: 'name',
      render: (_, record) => (
        <Button
          type="link"
          style={{ padding: 0 }}
          onClick={() => history.push(`/projects/${record.id}`)}
        >
          {record.name}
        </Button>
      ),
    },
    { title: '描述', dataIndex: 'description', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (_, record) => (
        <Tag color={record.status === 'active' ? 'green' : 'default'}>
          {record.status === 'active' ? '进行中' : '已归档'}
        </Tag>
      ),
    },
    { title: '我的角色', dataIndex: 'role', width: 110 },
    {
      title: '更新时间',
      dataIndex: 'updatedAt',
      width: 180,
      valueType: 'dateTime',
    },
    {
      title: '操作',
      valueType: 'option',
      width: 200,
      render: (_, record) => (
        <Space>
          <Button type="link" size="small" onClick={() => history.push(`/projects/${record.id}`)}>
            进入
          </Button>
          {record.status === 'active' ? (
            <Popconfirm
              title="归档后项目将标记为已归档，确定继续？"
              onConfirm={() => statusMutation.mutate({ id: record.id, action: 'archive' })}
            >
              <Button type="link" size="small" danger>
                归档
              </Button>
            </Popconfirm>
          ) : (
            <Button
              type="link"
              size="small"
              onClick={() => statusMutation.mutate({ id: record.id, action: 'restore' })}
            >
              恢复
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <PageContainer
      title="项目"
      subTitle="管理被测系统与测试资产"
      extra={
        <Space>
          <Typography.Text className={styles.muted}>
            {user ? `${user.name}（${user.email}）` : ''}
          </Typography.Text>
          <Button type="primary" onClick={() => setModalOpen(true)}>
            创建项目
          </Button>
          <Button onClick={handleLogout}>退出登录</Button>
        </Space>
      }
    >
      <ProTable<Project>
        rowKey="id"
        columns={columns}
        dataSource={projectsQuery.data?.items ?? []}
        loading={projectsQuery.isLoading}
        search={false}
        options={false}
        toolBarRender={false}
        pagination={{ pageSize: 10 }}
      />

      <Modal
        title="创建项目"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createMutation.isPending}
        destroyOnHidden
      >
        <Form<ProjectForm>
          form={form}
          layout="vertical"
          onFinish={(values) => createMutation.mutate(values)}
          requiredMark={false}
        >
          <Form.Item
            label="项目名称"
            name="name"
            rules={[{ required: true, message: '请输入项目名称' }]}
          >
            <Input placeholder="例如：订单系统" maxLength={120} />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={3} placeholder="可选：项目简介" maxLength={2000} />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}

async function authApiLogout(refreshToken: string) {
  try {
    const apiBase =
      typeof window !== 'undefined' && window.location.port === '8000'
        ? 'http://localhost:3000'
        : '';
    await fetch(`${apiBase}/api/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    // Ignore logout network errors; local session is cleared anyway.
  }
}
