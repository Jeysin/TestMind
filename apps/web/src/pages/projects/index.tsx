import { PageContainer, type ProColumns, ProTable } from '@ant-design/pro-components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Alert, Button, Card, Empty, Form, Input, Modal, message, Steps, Typography } from 'antd';
import { useState } from 'react';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { t } from '@/i18n';
import { type Project, projectsApi } from '@/services/api';

interface ProjectForm {
  name: string;
  description?: string;
  repoUrl?: string;
}

const ROLE_LABELS: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  member: '成员',
  viewer: '查看者',
};

export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<ProjectForm>();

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

  const columns: ProColumns<Project>[] = [
    {
      title: '项目名称',
      dataIndex: 'name',
      width: 240,
      ellipsis: true,
      render: (_, record) => (
        <Button
          type="link"
          style={{ padding: 0, maxWidth: 220, textAlign: 'left', whiteSpace: 'normal' }}
          onClick={() => history.push(`/projects/${record.id}`)}
        >
          {record.name}
        </Button>
      ),
    },
    { title: '描述', dataIndex: 'description', width: 220, ellipsis: true },
    {
      title: '代码同步状态',
      dataIndex: 'syncStatus',
      width: 160,
      render: (_, record) => <ProjectSyncTag status={record.syncStatus} sync={record.sync} />,
    },
    {
      title: 'Git 仓库',
      dataIndex: 'repoUrl',
      width: 220,
      ellipsis: true,
      render: (_, record) =>
        record.repoUrl ? (
          <Typography.Text copyable={{ text: record.repoUrl }} style={{ maxWidth: 200 }}>
            {record.repoUrl}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">未配置</Typography.Text>
        ),
    },
    {
      title: '我的角色',
      dataIndex: 'role',
      width: 100,
      render: (_, record) => ROLE_LABELS[record.role ?? ''] ?? record.role ?? '-',
    },
    {
      title: '更新时间',
      dataIndex: 'updatedAt',
      width: 180,
      valueType: 'dateTime',
    },
    {
      title: '操作',
      valueType: 'option',
      width: 100,
      render: (_, record) => (
        <Button type="link" size="small" onClick={() => history.push(`/projects/${record.id}`)}>
          进入
        </Button>
      ),
    },
  ];

  return (
    <PageContainer
      title="项目管理"
      subTitle="管理被测系统、代码同步状态与测试资产"
      extra={
        <Button type="primary" onClick={() => setModalOpen(true)}>
          创建项目
        </Button>
      }
    >
      {projectsQuery.isError ? (
        <Alert
          type="error"
          showIcon
          message="项目列表加载失败"
          description={(projectsQuery.error as Error)?.message}
          action={
            <Button size="small" onClick={() => void projectsQuery.refetch()}>
              重试
            </Button>
          }
        />
      ) : !projectsQuery.isLoading && (projectsQuery.data?.items.length ?? 0) === 0 ? (
        <Card>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('projects.empty.title')}</div>
                <div style={{ color: 'var(--tm-text-secondary)' }}>{t('projects.empty.desc')}</div>
              </div>
            }
          >
            <Steps
              size="small"
              current={0}
              style={{ maxWidth: 760, margin: '0 auto 16px' }}
              items={[
                { title: '创建项目' },
                { title: '接入 OpenAPI / Git' },
                { title: '生成用例' },
                { title: '运行测试' },
                { title: '查看报告' },
              ]}
            />
            <Button type="primary" onClick={() => setModalOpen(true)}>
              {t('projects.empty.create')}
            </Button>
          </Empty>
        </Card>
      ) : (
        <ProTable<Project>
          rowKey="id"
          columns={columns}
          dataSource={projectsQuery.data?.items ?? []}
          loading={projectsQuery.isLoading}
          search={false}
          options={false}
          toolBarRender={false}
          scroll={{ x: 1180 }}
          pagination={{ pageSize: 10 }}
        />
      )}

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
          <Form.Item label="Git 仓库地址（可选）" name="repoUrl">
            <Input placeholder="https://github.com/org/repo.git 或本地路径" maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
