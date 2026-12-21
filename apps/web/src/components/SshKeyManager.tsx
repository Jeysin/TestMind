import { CopyOutlined, KeyOutlined, ReloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { sshKeysApi, type UserSshKey } from '@/services/api';

export function SshKeyManager() {
  const queryClient = useQueryClient();
  const [importOpen, setImportOpen] = useState(false);
  const [form] = Form.useForm<{ privateKey: string; comment?: string }>();

  const { data, isLoading } = useQuery({
    queryKey: ['ssh-key'],
    queryFn: sshKeysApi.get,
  });

  const regenerateMutation = useMutation({
    mutationFn: sshKeysApi.regenerate,
    onSuccess: (key) => {
      queryClient.setQueryData(['ssh-key'], key);
      message.success('已重新生成 SSH 密钥对');
    },
    onError: (error: Error) => message.error(error.message),
  });

  const importMutation = useMutation({
    mutationFn: (values: { privateKey: string; comment?: string }) => sshKeysApi.update(values),
    onSuccess: (key: UserSshKey) => {
      queryClient.setQueryData(['ssh-key'], key);
      message.success('SSH 密钥已更新');
      setImportOpen(false);
      form.resetFields();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const copyPublicKey = async () => {
    if (!data?.publicKey) return;
    try {
      await navigator.clipboard.writeText(data.publicKey);
      message.success('SSH 公钥已复制');
    } catch {
      message.error('复制失败，请手动选择公钥文本复制');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 16, maxWidth: 920 }}>
      <Alert
        type="info"
        showIcon
        message="每个账号拥有独立的 SSH 密钥对"
        description="使用 SSH 地址扫描 Git 仓库时，系统会以当前账号的私钥拉取代码。请将下方公钥添加到 Git 仓库的 Deploy Keys（推荐只读权限）或账号 SSH Keys；只有你本人可以查看与修改自己的密钥。"
      />
      <Card
        title="当前账号 SSH 公钥"
        extra={
          <Space wrap>
            <Button icon={<CopyOutlined />} onClick={copyPublicKey} disabled={!data}>
              复制公钥
            </Button>
            <Popconfirm
              title="重新生成密钥对？"
              description="旧公钥会立即失效，需要重新添加到 Git 仓库。"
              onConfirm={() => regenerateMutation.mutate()}
            >
              <Button icon={<ReloadOutlined />} loading={regenerateMutation.isPending}>
                重新生成
              </Button>
            </Popconfirm>
            <Button icon={<KeyOutlined />} onClick={() => setImportOpen(true)}>
              替换密钥
            </Button>
          </Space>
        }
      >
        {isLoading ? (
          <Spin />
        ) : data ? (
          <>
            <Input.TextArea
              readOnly
              value={data.publicKey}
              autoSize={{ minRows: 2, maxRows: 5 }}
              style={{
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12,
              }}
            />
            <Space wrap style={{ marginTop: 12 }}>
              <Tag color="blue">{data.algorithm}</Tag>
              <Typography.Text type="secondary">指纹：{data.fingerprint || '-'}</Typography.Text>
              <Typography.Text type="secondary">
                更新时间：{new Date(data.updatedAt).toLocaleString()}
              </Typography.Text>
            </Space>
            <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
              GitLab：Settings / Repository / Deploy Keys；GitHub：Settings / Deploy
              keys。添加后即可在项目中使用 SSH 地址扫描仓库。
            </Typography.Paragraph>
          </>
        ) : null}
      </Card>

      <Modal
        title="替换自定义 SSH 密钥"
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={importMutation.isPending}
        width={640}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message="替换后旧密钥立即失效"
          description="仅支持未设置口令的 OpenSSH / PEM 私钥，系统会根据私钥自动推导并保存对应公钥。"
        />
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => importMutation.mutate(values)}
        >
          <Form.Item
            label="私钥内容"
            name="privateKey"
            rules={[{ required: true, message: '请输入私钥内容' }]}
          >
            <Input.TextArea
              rows={8}
              maxLength={20000}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY----- ..."
              style={{ fontFamily: 'ui-monospace, monospace' }}
            />
          </Form.Item>
          <Form.Item label="备注（可选）" name="comment">
            <Input maxLength={120} placeholder="例如：worker@office" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
