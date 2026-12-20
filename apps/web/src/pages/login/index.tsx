import { useMutation, useQuery } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Alert, Button, Card, Form, Input, message, Typography } from 'antd';
import { authApi } from '@/services/api';
import { setSession } from '@/services/http';
import styles from '../auth.module.css';

interface LoginForm {
  email: string;
  password: string;
}

export default function LoginPage() {
  const statusQuery = useQuery({
    queryKey: ['auth', 'setup-status'],
    queryFn: authApi.setupStatus,
  });

  const loginMutation = useMutation({
    mutationFn: authApi.login,
    onSuccess: (session) => {
      setSession(session);
      message.success('登录成功');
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
        <Typography.Paragraph className={styles.subtitle}>
          登录你的测试资产平台
        </Typography.Paragraph>
        {statusQuery.data?.setupRequired ? (
          <Alert
            type="warning"
            message="系统尚未初始化"
            description="请先创建第一个管理员账号。"
            action={
              <Button type="primary" size="small" onClick={() => history.replace('/setup')}>
                去初始化
              </Button>
            }
          />
        ) : (
          <Form<LoginForm>
            layout="vertical"
            onFinish={(values) => loginMutation.mutate(values)}
            requiredMark={false}
          >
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
              rules={[{ required: true, message: '请输入密码' }]}
            >
              <Input.Password placeholder="请输入密码" autoComplete="current-password" />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={loginMutation.isPending}>
              登录
            </Button>
          </Form>
        )}
      </Card>
    </div>
  );
}
