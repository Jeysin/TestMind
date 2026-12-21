import { useMutation, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Form, Input, Modal, message } from 'antd';
import { projectsApi } from '@/services/api';
import { validateRemoteGitRepo } from '@/utils/git';

interface ProjectForm {
  name: string;
  description?: string;
  repoUrl?: string;
  repoBranch?: string;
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
        <Form.Item
          label="Git 仓库地址（可选）"
          name="repoUrl"
          rules={[{ validator: validateRemoteGitRepo }]}
          extra="仅支持远程仓库地址，例如 https://github.com/org/repo.git 或 git@github.com:org/repo.git"
        >
          <Input placeholder="https://github.com/org/repo.git" maxLength={500} />
        </Form.Item>
        <Form.Item
          label="Git 分支（可选）"
          name="repoBranch"
          extra="留空时使用仓库默认分支；后续同步仓库时将直接使用这里的配置"
        >
          <Input placeholder="例如：main" maxLength={120} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
