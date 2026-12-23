import { PageContainer } from '@ant-design/pro-components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Modal,
  message,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { type InstanceUser, usersApi } from '@/services/api';
import { getStoredUser } from '@/services/http';

interface UserFormValues {
  name: string;
  email: string;
  password: string;
  role: 'admin' | 'user';
}

export default function MembersPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const currentUser = getStoredUser();
  const isAdmin = currentUser?.role === 'admin';
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<UserFormValues>();

  const usersQuery = useQuery({
    queryKey: ['instance-users'],
    queryFn: () => usersApi.list(),
    enabled: isAdmin,
  });

  const createMutation = useMutation({
    mutationFn: (values: UserFormValues) => usersApi.create(values),
    onSuccess: () => {
      message.success(t('用户已创建，可使用该账号登录'));
      setModalOpen(false);
      form.resetFields();
      queryClient.invalidateQueries({ queryKey: ['instance-users'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <PageContainer
      title={t('成员管理')}
      subTitle={t('管理实例账号；项目内角色与成员请在项目概览中添加')}
      extra={
        isAdmin ? (
          <Button type="primary" onClick={() => setModalOpen(true)}>
            {t('新建用户')}
          </Button>
        ) : null
      }
    >
      {!isAdmin && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('仅实例管理员可查看和管理全部成员')}
          description={t('你可以在「项目管理」中进入自己参与的项目，在项目概览中管理项目成员。')}
        />
      )}
      {currentUser && (
        <Card size="small" title={t('当前账号')} style={{ marginBottom: 16 }}>
          <Descriptions size="small" column={3}>
            <Descriptions.Item label={t('姓名')}>{currentUser.name}</Descriptions.Item>
            <Descriptions.Item label={t('邮箱')}>{currentUser.email}</Descriptions.Item>
            <Descriptions.Item label={t('实例角色')}>
              <Tag color={currentUser.role === 'admin' ? 'gold' : 'default'}>
                {currentUser.role === 'admin' ? t('实例管理员') : t('普通用户')}
              </Tag>
            </Descriptions.Item>
          </Descriptions>
        </Card>
      )}
      {isAdmin && (
        <Card title={t('实例用户')}>
          <Table<InstanceUser>
            rowKey="id"
            loading={usersQuery.isLoading}
            dataSource={usersQuery.data?.items ?? []}
            pagination={false}
            columns={[
              { title: t('姓名'), dataIndex: 'name' },
              { title: t('邮箱'), dataIndex: 'email' },
              {
                title: t('实例角色'),
                dataIndex: 'role',
                width: 130,
                render: (value: string) => (
                  <Tag color={value === 'admin' ? 'gold' : 'default'}>
                    {value === 'admin' ? t('实例管理员') : t('普通用户')}
                  </Tag>
                ),
              },
              {
                title: t('参与项目数'),
                dataIndex: 'projectCount',
                width: 120,
                render: (value?: number) => value ?? 0,
              },
              {
                title: t('创建时间'),
                dataIndex: 'createdAt',
                width: 190,
                render: (value: string) => formatDateTime(value),
              },
            ]}
          />
        </Card>
      )}

      <Modal
        title={t('新建用户')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          initialValues={{ role: 'user' }}
          onFinish={(values) => createMutation.mutate(values)}
        >
          <Form.Item
            label={t('姓名')}
            name="name"
            rules={[{ required: true, message: t('请输入姓名') }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item
            label={t('邮箱')}
            name="email"
            rules={[
              { required: true, message: t('请输入邮箱') },
              { type: 'email', message: t('邮箱格式不正确') },
            ]}
          >
            <Input placeholder="user@example.com" />
          </Form.Item>
          <Form.Item
            label={t('初始密码')}
            name="password"
            rules={[
              { required: true, message: t('请输入初始密码') },
              { min: 8, message: t('密码至少 8 位') },
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item label={t('实例角色')} name="role" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'user', label: t('普通用户') },
                { value: 'admin', label: t('实例管理员') },
              ]}
            />
          </Form.Item>
          <Space size={8}>
            <Tag>{t('创建后可在项目概览中通过邮箱添加为项目成员')}</Tag>
          </Space>
        </Form>
      </Modal>
    </PageContainer>
  );
}
