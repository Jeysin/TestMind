import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Popconfirm, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { type Member, membersApi } from '@/services/api';

const ROLE_OPTIONS: Array<{ value: Member['role']; label: string }> = [
  { value: 'owner', label: 'Owner' },
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
  { value: 'viewer', label: 'Viewer' },
];

export function MembersTab({ projectId, role }: { projectId: string; role: string }) {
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
      message.success('成员已添加');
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
      message.success('角色已更新');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const removeMutation = useMutation({
    mutationFn: (memberId: string) => membersApi.remove(projectId, memberId),
    onSuccess: () => {
      message.success('成员已移除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  return (
    <div>
      <Space style={{ marginBottom: 16 }}>
        <Button type="primary" disabled={!canManage} onClick={() => setModalOpen(true)}>
          添加成员
        </Button>
        {!canManage && <Tag>需要 Admin 及以上角色才能管理成员</Tag>}
      </Space>

      <Table<Member>
        rowKey="id"
        loading={membersQuery.isLoading}
        dataSource={membersQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: '姓名', dataIndex: 'name' },
          { title: '邮箱', dataIndex: 'email' },
          {
            title: '角色',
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
            title: '加入时间',
            dataIndex: 'createdAt',
            width: 200,
            render: (value: string) => new Date(value).toLocaleString(),
          },
          {
            title: '操作',
            width: 100,
            render: (_, record) => (
              <Popconfirm
                title="确定移除该成员？"
                onConfirm={() => removeMutation.mutate(record.id)}
                disabled={!canManage}
              >
                <Button type="link" danger size="small" disabled={!canManage}>
                  移除
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />

      <Modal
        title="添加成员"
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
            label="用户邮箱"
            name="email"
            rules={[
              { required: true, message: '请输入邮箱' },
              { type: 'email', message: '邮箱格式不正确' },
            ]}
          >
            <Input placeholder="已注册用户的邮箱" />
          </Form.Item>
          <Form.Item label="项目角色" name="role" rules={[{ required: true }]}>
            <Select options={ROLE_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
