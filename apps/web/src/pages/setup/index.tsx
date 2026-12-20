import { useMutation, useQuery } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Alert, Button, Card, Form, Input, message, Typography } from 'antd';
import { useEffect } from 'react';
import { authApi } from '@/services/api';
import { setSession } from '@/services/http';
import styles from '../auth.module.css';

interface SetupForm {
  name: string;
  email: string;
  password: string;
}

export default function SetupPage() {
  const statusQuery = useQuery({
    queryKey: ['auth', 'setup-status'],
    queryFn: authApi.setupStatus,
  });

  useEffect(() => {
    if (statusQuery.data && !statusQuery.data.setupRequired) {
      history.replace('/login');
    }
  }, [statusQuery.data]);

  const setupMutation = useMutation({
    mutationFn: authApi.setup,
    onSuccess: (session) => {
      setSession(session);
      message.success('初始化完成，已登录为管理员');
      history.replace('/projects');
    },
    onError: (error: Error) => {
      message.error(error.message);
    },
  });

  return (
    <div className={styles.container}>
      <Card className={styles.card}>
        <Typography.Title level={3} className={styles.title}>
          TestMind
        </Typography.Title>
        <Typography.Paragraph className={styles.subtitle}>初始化管理员账号</Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 16 }}>
          创建管理员后：创建项目 → 接入 OpenAPI 或 Git 仓库 → 生成测试计划与用例 → 运行套件 →
          查看测试报告。
        </Typography.Paragraph>
        {statusQuery.data && !statusQuery.data.setupRequired ? (
          <Alert
            type="info"
            message="系统已完成初始化"
            action={
              <Button size="small" onClick={() => history.replace('/login')}>
                去登录
              </Button>
            }
          />
        ) : (
          <Form<SetupForm>
            layout="vertical"
            onFinish={(values) => setupMutation.mutate(values)}
            requiredMark={false}
          >
            <Form.Item label="姓名" name="name" rules={[{ required: true, message: '请输入姓名' }]}>
              <Input placeholder="例如：张三" autoComplete="name" />
            </Form.Item>
            <Form.Item
              label="邮箱"
              name="email"
              rules={[
                { required: true, message: '请输入邮箱' },
                { type: 'email', message: '邮箱格式不正确' },
              ]}
            >
              <Input placeholder="admin@example.com" autoComplete="email" />
            </Form.Item>
            <Form.Item
              label="密码"
              name="password"
              rules={[
                { required: true, message: '请输入密码' },
                { min: 8, message: '密码至少 8 位' },
              ]}
            >
              <Input.Password placeholder="至少 8 位" autoComplete="new-password" />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={setupMutation.isPending}>
              创建管理员并登录
            </Button>
          </Form>
        )}
      </Card>
    </div>
  );
}
