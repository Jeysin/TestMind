import { LockOutlined, MailOutlined, UserOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Alert, Button, Form, Input, message, Typography } from 'antd';
import { useEffect } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { getLocale, syncUserLocale, translate, useI18n } from '@/i18n';
import { authApi } from '@/services/api';
import { setSession } from '@/services/http';
import styles from '../auth.module.css';

interface SetupForm {
  name: string;
  email: string;
  password: string;
}

export default function SetupPage() {
  const { t } = useI18n();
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
      syncUserLocale(session.user.locale);
      message.success(translate(getLocale(), '初始化完成，已登录为管理员'));
      history.replace('/workbench');
    },
    onError: (error: Error) => {
      message.error(error.message);
    },
  });

  return (
    <AuthShell>
      <div className={styles.formHead}>
        <span className={styles.formBadge}>FIRST RUN · SETUP</span>
        <Typography.Title level={3} className={styles.formTitle}>
          {t('初始化管理员账号')}
        </Typography.Title>
        <Typography.Paragraph className={styles.formSubtitle}>
          {t('创建实例的首个管理员，开始搭建团队的测试资产。')}
        </Typography.Paragraph>
      </div>
      <div className={styles.setupIntro}>
        {t(
          '创建管理员后：创建项目 → 接入 OpenAPI 或 Git 仓库 → 生成测试计划与用例 → 运行套件 → 查看测试报告。',
        )}
      </div>
      {statusQuery.data && !statusQuery.data.setupRequired ? (
        <Alert
          type="info"
          message={t('系统已完成初始化')}
          action={
            <Button size="small" onClick={() => history.replace('/login')}>
              {t('去登录')}
            </Button>
          }
        />
      ) : (
        <Form<SetupForm>
          layout="vertical"
          onFinish={(values) => setupMutation.mutate(values)}
          requiredMark={false}
        >
          <Form.Item
            label={t('姓名')}
            name="name"
            rules={[{ required: true, message: t('请输入姓名') }]}
          >
            <Input
              size="large"
              prefix={<UserOutlined />}
              placeholder={t('例如：张三')}
              autoComplete="name"
            />
          </Form.Item>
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
            rules={[
              { required: true, message: t('请输入密码') },
              { min: 8, message: t('密码至少 8 位') },
            ]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder={t('至少 8 位')}
              autoComplete="new-password"
            />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={setupMutation.isPending}>
            {t('创建管理员并登录')}
          </Button>
        </Form>
      )}
    </AuthShell>
  );
}
