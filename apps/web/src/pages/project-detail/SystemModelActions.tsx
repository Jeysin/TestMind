import { BranchesOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Select, Space, Tooltip, Upload } from 'antd';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { projectsApi, systemModelApi } from '@/services/api';

export function SystemModelActions({
  projectId,
  role,
  size,
}: {
  projectId: string;
  role: string;
  size?: 'small' | 'middle' | 'large';
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [importOpen, setImportOpen] = useState(false);
  const [importForm] = Form.useForm<{
    sourceType: 'paste' | 'url' | 'file';
    url?: string;
    content?: string;
    filename?: string;
  }>();

  const overviewQuery = useQuery({
    queryKey: ['project', projectId, 'overview'],
    queryFn: () => projectsApi.overview(projectId),
  });
  const repoUrl = overviewQuery.data?.project.repoUrl ?? '';
  const repoBranch = overviewQuery.data?.project.repoBranch ?? '';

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
      message.success(
        t('已导入 {title}（v{version}）', { title: model.title, version: model.version }),
      );
      setImportOpen(false);
      importForm.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const gitMutation = useMutation({
    mutationFn: () => systemModelApi.connectGit(projectId),
    onSuccess: (model) => {
      message.success(
        t('已扫描仓库 {title}（v{version}）', { title: model.title, version: model.version }),
      );
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const gitTip = repoUrl
    ? repoBranch
      ? t('使用项目配置扫描：{repoUrl}（分支 {branch}）', { repoUrl, branch: repoBranch })
      : t('使用项目配置扫描：{repoUrl}（默认分支）', { repoUrl })
    : t('请先在项目概览中配置 Git 仓库地址与分支');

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
          {t('导入 OpenAPI')}
        </Button>
        <Tooltip title={gitTip}>
          <Button
            size={size}
            icon={<BranchesOutlined />}
            disabled={!canEdit || !repoUrl}
            loading={gitMutation.isPending}
            onClick={() => gitMutation.mutate()}
          >
            {t('扫描 Git 仓库')}
          </Button>
        </Tooltip>
      </Space>

      <Modal
        title={t('导入 OpenAPI')}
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
          <Form.Item label={t('来源类型')} name="sourceType" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'paste', label: t('粘贴文本') },
                { value: 'url', label: t('URL 地址') },
                { value: 'file', label: t('上传文件') },
              ]}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, next) => prev.sourceType !== next.sourceType}>
            {({ getFieldValue }) => {
              const sourceType = getFieldValue('sourceType');
              if (sourceType === 'url') {
                return (
                  <Form.Item
                    label={t('OpenAPI 地址')}
                    name="url"
                    rules={[
                      { required: true, message: t('请输入 URL') },
                      { type: 'url', message: t('URL 格式不正确') },
                    ]}
                  >
                    <Input placeholder="https://example.com/openapi.json" />
                  </Form.Item>
                );
              }
              return (
                <>
                  <Form.Item
                    label={t('OpenAPI 内容（YAML / JSON）')}
                    name="content"
                    rules={[{ required: true, message: t('请粘贴或上传 OpenAPI 内容') }]}
                  >
                    <Input.TextArea rows={10} placeholder="openapi: 3.1.0 ..." />
                  </Form.Item>
                  <Form.Item label={t('上传文件（可选）')}>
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
                      <Button>{t('选择 YAML / JSON 文件')}</Button>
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
    </>
  );
}
