import { useMutation, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Form, Input, Modal, message } from 'antd';
import { projectsApi } from '@/services/api';

interface ProjectForm {
  name: string;
  description?: string;
  repoUrl?: string;
}

export function CreateProjectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<ProjectForm>();

  const createMutation = useMutation({
    mutationFn: projectsApi.create,
    onSuccess: (project) => {
      message.success('项目已创建');
      onClose();
      form.resetFields();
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
      onCancel={onClose}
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
  );
}
