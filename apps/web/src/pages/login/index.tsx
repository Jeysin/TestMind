import { LockOutlined, MailOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Alert, Button, Form, Input, message, Typography } from 'antd';
import { AuthShell } from '@/components/AuthShell';
import { getLocale, syncUserLocale, translate, useI18n } from '@/i18n';
import { authApi } from '@/services/api';
import { setSession } from '@/services/http';
import styles from '../auth.module.css';

interface LoginForm {
  email: string;
  password: string;
}

export default function LoginPage() {
  const { t } = useI18n();
  const statusQuery = useQuery({
    queryKey: ['auth', 'setup-status'],
    queryFn: authApi.setupStatus,
  });

  const loginMutation = useMutation({
    mutationFn: authApi.login,
    onSuccess: (session) => {
      setSession(session);
      syncUserLocale(session.user.locale);
      message.success(translate(getLocale(), '登录成功'));
      history.replace('/workbench');
    },
    onError: (error: Error) => {
      message.error(error.message);
    },
  });

  return (
    <AuthShell>
      <div className={styles.formHead}>
        <span className={styles.formBadge}>WELCOME BACK</span>
        <Typography.Title level={3} className={styles.formTitle}>
          {t('登录 TestMind')}
        </Typography.Title>
        <Typography.Paragraph className={styles.formSubtitle}>
          {t('登录你的测试资产平台，让每一次代码变更都有测试兜底。')}
        </Typography.Paragraph>
      </div>
      {statusQuery.data?.setupRequired ? (
        <Alert
          type="warning"
          message={t('系统尚未初始化')}
          description={t('请先创建第一个管理员账号。')}
          action={
            <Button type="primary" size="small" onClick={() => history.replace('/setup')}>
              {t('去初始化')}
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
            label={t('邮箱')}
            name="email"
            rules={[
              { required: true, message: t('请输入邮箱') },
              { type: 'email', message: t('邮箱格式不正确') },
            ]}
          >
            <Input
              size="large"
              prefix={<MailOutlined />}
              placeholder="admin@example.com"
              autoComplete="email"
            />
          </Form.Item>
          <Form.Item
            label={t('密码')}
            name="password"
            rules={[{ required: true, message: t('请输入密码') }]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder={t('请输入密码')}
              autoComplete="current-password"
            />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={loginMutation.isPending}>
            {t('登录')}
          </Button>
        </Form>
      )}
      <div className={styles.formHint}>
        {t('开源 AI 原生测试资产平台 · 接口 / 性能 / UI 全链路质量工程')}
      </div>
    </AuthShell>
  );
}
