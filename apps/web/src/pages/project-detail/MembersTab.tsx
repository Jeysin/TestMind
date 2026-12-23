import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Popconfirm, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { type Member, membersApi } from '@/services/api';

const ROLE_OPTIONS: Array<{ value: Member['role']; label: string }> = [
  { value: 'owner', label: 'Owner' },
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
  { value: 'viewer', label: 'Viewer' },
];

export function MembersTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<{ email: string; role: Member['role'] }>();
  const canManage = role === 'owner' || role === 'admin';

  const membersQuery = useQuery({
    queryKey: ['project', projectId, 'members'],
    queryFn: () => membersApi.list(projectId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'members'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const addMutation = useMutation({
    mutationFn: (values: { email: string; role: Member['role'] }) =>
      membersApi.add(projectId, values),
    onSuccess: () => {
      message.success(t('成员已添加'));
      setModalOpen(false);
      form.resetFields();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const roleMutation = useMutation({
    mutationFn: ({ memberId, nextRole }: { memberId: string; nextRole: Member['role'] }) =>
      membersApi.updateRole(projectId, memberId, nextRole),
    onSuccess: () => {
      message.success(t('角色已更新'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const removeMutation = useMutation({
    mutationFn: (memberId: string) => membersApi.remove(projectId, memberId),
    onSuccess: () => {
      message.success(t('成员已移除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <div>
      <Space style={{ marginBottom: 16 }}>
        <Button type="primary" disabled={!canManage} onClick={() => setModalOpen(true)}>
          {t('添加成员')}
        </Button>
        {!canManage && <Tag>{t('需要 Admin 及以上角色才能管理成员')}</Tag>}
      </Space>

      <Table<Member>
        rowKey="id"
        loading={membersQuery.isLoading}
        dataSource={membersQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: t('姓名'), dataIndex: 'name' },
          { title: t('邮箱'), dataIndex: 'email' },
          {
            title: t('角色'),
            dataIndex: 'role',
            width: 180,
            render: (value: Member['role'], record) => (
              <Select
                value={value}
                style={{ width: 140 }}
                disabled={!canManage}
                options={ROLE_OPTIONS}
                onChange={(nextRole) => roleMutation.mutate({ memberId: record.id, nextRole })}
              />
            ),
          },
          {
            title: t('加入时间'),
            dataIndex: 'createdAt',
            width: 200,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('操作'),
            width: 100,
            render: (_, record) => (
              <Popconfirm
                title={t('确定移除该成员？')}
                onConfirm={() => removeMutation.mutate(record.id)}
                disabled={!canManage}
              >
                <Button type="link" danger size="small" disabled={!canManage}>
                  {t('移除')}
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />

      <Modal
        title={t('添加成员')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={addMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          initialValues={{ role: 'member' }}
          onFinish={(values) => addMutation.mutate(values)}
        >
          <Form.Item
            label={t('用户邮箱')}
            name="email"
            rules={[
              { required: true, message: t('请输入邮箱') },
              { type: 'email', message: t('邮箱格式不正确') },
            ]}
          >
            <Input placeholder={t('已注册用户的邮箱')} />
          </Form.Item>
          <Form.Item label={t('项目角色')} name="role" rules={[{ required: true }]}>
            <Select options={ROLE_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
