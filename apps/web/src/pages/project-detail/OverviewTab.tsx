import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Space,
  Statistic,
  Typography,
} from 'antd';
import { useState } from 'react';
import { type ProjectOverview, projectsApi } from '@/services/api';
import { usePageStyles } from '@/styles/common';

interface OverviewTabProps {
  projectId: string;
  role: string;
  overview: ProjectOverview;
}

export function OverviewTab({ projectId, role, overview }: OverviewTabProps) {
  const { styles } = usePageStyles();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<{ name: string; description?: string }>();
  const canManage = role === 'owner' || role === 'admin';

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const updateMutation = useMutation({
    mutationFn: (values: { name: string; description?: string }) =>
      projectsApi.update(projectId, values),
    onSuccess: () => {
      message.success('项目信息已更新');
      setModalOpen(false);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: (action: 'archive' | 'restore') =>
      action === 'archive' ? projectsApi.archive(projectId) : projectsApi.restore(projectId),
    onSuccess: () => {
      message.success('项目状态已更新');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const counts = overview.counts;
  const project = overview.project;

  return (
    <div>
      <Space wrap size={16}>
        <Button
          type="primary"
          disabled={!canManage}
          onClick={() => {
            form.setFieldsValue({ name: project.name, description: project.description });
            setModalOpen(true);
          }}
        >
          编辑项目
        </Button>
        {project.status === 'active' ? (
          <Popconfirm
            title="确定归档该项目？"
            onConfirm={() => statusMutation.mutate('archive')}
            disabled={!canManage}
          >
            <Button danger disabled={!canManage} loading={statusMutation.isPending}>
              归档项目
            </Button>
          </Popconfirm>
        ) : (
          <Button
            disabled={!canManage}
            loading={statusMutation.isPending}
            onClick={() => statusMutation.mutate('restore')}
          >
            恢复项目
          </Button>
        )}
        <Typography.Text className={styles.muted}>当前角色：{role}</Typography.Text>
      </Space>

      <Descriptions bordered column={2} className={styles.section}>
        <Descriptions.Item label="项目名称">{project.name}</Descriptions.Item>
        <Descriptions.Item label="状态">
          {project.status === 'active' ? '进行中' : '已归档'}
        </Descriptions.Item>
        <Descriptions.Item label="描述" span={2}>
          {project.description || '-'}
        </Descriptions.Item>
        <Descriptions.Item label="创建时间">
          {new Date(project.createdAt).toLocaleString()}
        </Descriptions.Item>
        <Descriptions.Item label="更新时间">
          {new Date(project.updatedAt).toLocaleString()}
        </Descriptions.Item>
      </Descriptions>

      <Space wrap size={16} className={styles.section}>
        <Statistic title="成员" value={counts.members} />
        <Statistic title="环境" value={counts.environments} />
        <Statistic title="密钥" value={counts.secrets} />
        <Statistic title="迭代" value={counts.iterations} />
        <Statistic title="需求" value={counts.requirements} />
        <Statistic title="缺陷" value={counts.defects ?? 0} />
        <Statistic title="未关闭缺陷" value={counts.openDefects ?? 0} />
        <Statistic title="模型配置" value={counts.modelConfigs} />
      </Space>

      <Modal
        title="编辑项目"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={updateMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => updateMutation.mutate(values)}
        >
          <Form.Item
            label="项目名称"
            name="name"
            rules={[{ required: true, message: '请输入项目名称' }]}
          >
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
