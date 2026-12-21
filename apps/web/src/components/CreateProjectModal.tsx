import { useMutation, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Form, Input, Modal, message } from 'antd';
import { useState } from 'react';
import { projectsApi } from '@/services/api';
import { GitRepoFields, type RepoAddressMode } from './GitRepoFields';

interface ProjectForm {
  name: string;
  description?: string;
  repoUrl?: string;
  repoBranch?: string;
}

export function CreateProjectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<ProjectForm>();
  const [repoMode, setRepoMode] = useState<RepoAddressMode>('https');

  const handleClose = () => {
    onClose();
    form.resetFields();
    setRepoMode('https');
  };

  const createMutation = useMutation({
    mutationFn: projectsApi.create,
    onSuccess: (project) => {
      message.success('项目已创建');
      handleClose();
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      history.push(`/projects/${project.id}`);
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <Modal
      title="创建项目"
      open={open}
      onCancel={handleClose}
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
        <GitRepoFields mode={repoMode} onModeChange={setRepoMode} />
        <Form.Item
          label="Git 分支（可选）"
          name="repoBranch"
          extra="留空时使用仓库默认分支；后续扫描仓库时将直接使用这里的配置"
        >
          <Input placeholder="例如：main" maxLength={120} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
