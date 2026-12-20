import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Modal, message, Select, Space, Upload } from 'antd';
import { useState } from 'react';
import { systemModelApi } from '@/services/api';

export function SystemModelActions({
  projectId,
  role,
  size,
}: {
  projectId: string;
  role: string;
  size?: 'small' | 'middle' | 'large';
}) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [importOpen, setImportOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [importForm] = Form.useForm<{
    sourceType: 'paste' | 'url' | 'file';
    url?: string;
    content?: string;
    filename?: string;
  }>();
  const [gitForm] = Form.useForm<{ repoUrl: string; branch?: string }>();

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const importMutation = useMutation({
    mutationFn: (values: {
      sourceType: 'paste' | 'url' | 'file';
      url?: string;
      content?: string;
      filename?: string;
    }) => systemModelApi.importOpenApi(projectId, values),
    onSuccess: (model) => {
      message.success(`已导入 ${model.title}（v${model.version}）`);
      setImportOpen(false);
      importForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const gitMutation = useMutation({
    mutationFn: (values: { repoUrl: string; branch?: string }) =>
      systemModelApi.connectGit(projectId, values),
    onSuccess: (model) => {
      message.success(`已接入仓库 ${model.title}（v${model.version}）`);
      setGitOpen(false);
      gitForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <>
      <Space wrap>
        <Button
          type="primary"
          size={size}
          disabled={!canEdit}
          onClick={() => {
            importForm.setFieldsValue({ sourceType: 'paste' });
            setImportOpen(true);
          }}
        >
          导入 OpenAPI
        </Button>
        <Button size={size} disabled={!canEdit} onClick={() => setGitOpen(true)}>
          接入 Git 仓库
        </Button>
      </Space>

      <Modal
        title="导入 OpenAPI"
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onOk={() => importForm.submit()}
        confirmLoading={importMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={importForm}
          layout="vertical"
          requiredMark={false}
          initialValues={{ sourceType: 'paste' }}
          onFinish={(values) => importMutation.mutate(values)}
        >
          <Form.Item label="来源类型" name="sourceType" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'paste', label: '粘贴文本' },
                { value: 'url', label: 'URL 地址' },
                { value: 'file', label: '上传文件' },
              ]}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, next) => prev.sourceType !== next.sourceType}>
            {({ getFieldValue }) => {
              const sourceType = getFieldValue('sourceType');
              if (sourceType === 'url') {
                return (
                  <Form.Item
                    label="OpenAPI 地址"
                    name="url"
                    rules={[
                      { required: true, message: '请输入 URL' },
                      { type: 'url', message: 'URL 格式不正确' },
                    ]}
                  >
                    <Input placeholder="https://example.com/openapi.json" />
                  </Form.Item>
                );
              }
              return (
                <>
                  <Form.Item
                    label="OpenAPI 内容（YAML / JSON）"
                    name="content"
                    rules={[{ required: true, message: '请粘贴或上传 OpenAPI 内容' }]}
                  >
                    <Input.TextArea rows={10} placeholder="openapi: 3.1.0 ..." />
                  </Form.Item>
                  <Form.Item label="上传文件（可选）">
                    <Upload
                      accept=".yaml,.yml,.json"
                      maxCount={1}
                      beforeUpload={(file) => {
                        const reader = new FileReader();
                        reader.onload = () => {
                          importForm.setFieldsValue({
                            content: String(reader.result ?? ''),
                            filename: file.name,
                          });
                        };
                        reader.readAsText(file);
                        return false;
                      }}
                    >
                      <Button>选择 YAML / JSON 文件</Button>
                    </Upload>
                  </Form.Item>
                  <Form.Item name="filename" hidden>
                    <Input />
                  </Form.Item>
                </>
              );
            }}
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="接入 Git 仓库"
        open={gitOpen}
        onCancel={() => setGitOpen(false)}
        onOk={() => gitForm.submit()}
        confirmLoading={gitMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={gitForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => gitMutation.mutate(values)}
        >
          <Form.Item
            label="仓库地址"
            name="repoUrl"
            rules={[{ required: true, message: '请输入仓库地址' }]}
          >
            <Input placeholder="https://github.com/org/repo.git 或本地路径" />
          </Form.Item>
          <Form.Item label="分支（可选）" name="branch">
            <Input placeholder="默认分支" />
          </Form.Item>
          <Alert
            type="info"
            showIcon
            message="浅克隆仓库并解析常见框架路由（Express / Fastify / NestJS / FastAPI），并自动写入项目 Git 地址"
          />
        </Form>
      </Modal>
    </>
  );
}
