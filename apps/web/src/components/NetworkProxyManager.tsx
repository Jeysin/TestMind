import {
  ApiOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  GlobalOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  message,
  Radio,
  Skeleton,
  Switch,
} from 'antd';
import { useEffect, useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import {
  type NetworkProxyConfig,
  type NetworkProxyProtocol,
  type NetworkProxyTestInput,
  networkProxyApi,
} from '@/services/api';
import { getStoredUser } from '@/services/http';
import styles from './NetworkProxyManager.module.css';

interface ProxyFormValues {
  enabled: boolean;
  protocol: NetworkProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  clearPassword?: boolean;
}

function toFormValues(data?: NetworkProxyConfig): ProxyFormValues {
  return {
    enabled: data?.enabled ?? false,
    protocol: data?.protocol ?? 'http',
    host: data?.host ?? '',
    port: data?.port ?? 8080,
    username: data?.username ?? '',
    password: '',
    clearPassword: false,
  };
}

export function NetworkProxyManager() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const user = getStoredUser();
  const canManage = user?.role === 'admin';
  const [form] = Form.useForm<ProxyFormValues>();
  const [saving, setSaving] = useState(false);
  const [testTarget, setTestTarget] = useState('');
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  } | null>(null);
  const passwordValue = Form.useWatch('password', form);
  const enabledValue = Form.useWatch('enabled', form);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['network-proxy'],
    queryFn: networkProxyApi.get,
  });

  useEffect(() => {
    if (data) {
      form.setFieldsValue(toFormValues(data));
    }
  }, [data, form]);

  const updateMutation = useMutation({
    mutationFn: networkProxyApi.update,
    onMutate: () => setSaving(true),
    onSettled: () => setSaving(false),
    onSuccess: (config) => {
      queryClient.setQueryData(['network-proxy'], config);
      form.setFieldsValue(toFormValues(config));
      setTestResult(null);
      message.success(t('网络代理配置已保存，将在下次扫描 Git 仓库或变更检测时生效'));
    },
    onError: (err: Error) => message.error(err.message),
  });

  const testMutation = useMutation({
    mutationFn: networkProxyApi.test,
    onSuccess: (result) => {
      setTestResult({
        ok: result.ok,
        message: result.message,
        latencyMs: result.latencyMs,
      });
    },
    onError: (err: Error) => {
      setTestResult({ ok: false, message: err.message });
    },
  });

  const handleTest = () => {
    const values = form.getFieldsValue() as ProxyFormValues;
    const host = values.host?.trim() ?? '';
    if (!host) {
      message.warning(t('请先填写代理主机地址'));
      return;
    }
    if (!values.port) {
      message.warning(t('请先填写代理端口'));
      return;
    }
    const payload: NetworkProxyTestInput = {
      enabled: values.enabled,
      protocol: values.protocol,
      host,
      port: values.port,
      ...(values.username?.trim() ? { username: values.username.trim() } : {}),
      ...(values.password ? { password: values.password } : {}),
      ...(values.clearPassword ? { clearPassword: true } : {}),
      ...(testTarget.trim() ? { target: testTarget.trim() } : {}),
    };
    testMutation.mutate(payload);
  };

  const handleFinish = (values: ProxyFormValues) => {
    updateMutation.mutate({
      enabled: values.enabled,
      protocol: values.protocol,
      host: values.host?.trim() ?? '',
      port: values.port,
      ...(values.username?.trim() ? { username: values.username.trim() } : {}),
      ...(values.password ? { password: values.password } : {}),
      ...(values.clearPassword ? { clearPassword: true } : {}),
    });
  };

  const active = Boolean(enabledValue);

  return (
    <div className={styles.wrap}>
      <div className={styles.hero}>
        <span className={styles.heroIcon}>
          <GlobalOutlined />
        </span>
        <div className={styles.heroText}>
          <h3>{t('让 TestMind 服务端通过代理访问内网 Git 仓库')}</h3>
          <p>
            {t(
              '配置后，扫描 Git 仓库与变更检测会在克隆、拉取代码时自动使用该代理。同时支持 HTTPS 仓库代理与 SSH 仓库隧道，并在每次操作结束后自动清理临时连接。',
            )}
          </p>
        </div>
        <span className={styles.heroBadge}>
          <LockOutlined />
          {t('实例级共享')}
        </span>
      </div>

      {isError ? (
        <div className={styles.card}>
          <Alert
            type="error"
            showIcon
            message={t('获取网络代理配置失败')}
            description={(error as Error)?.message ?? t('请稍后重试')}
            action={
              <Button size="small" onClick={() => refetch()}>
                {t('重新获取')}
              </Button>
            }
          />
        </div>
      ) : (
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <div>
              <div className={styles.cardTitleRow}>
                <span className={styles.cardIcon}>
                  <ApiOutlined />
                </span>
                <h3>{t('代理连接')}</h3>
                {data && (
                  <span
                    className={`${styles.statusPill}${data.enabled ? '' : ` ${styles.statusPillOff}`}`}
                  >
                    <span className={styles.statusDot} />
                    {data.enabled ? t('已启用') : t('未启用')}
                  </span>
                )}
              </div>
              <p className={styles.cardDesc}>
                {t('代理配置保存在实例级设置中，对所有项目生效；修改后需要重新扫描 Git 仓库。')}
              </p>
            </div>
            <div className={styles.updatedAt}>
              <ClockCircleOutlined />
              <span>
                {t('最近更新：{time}', {
                  time: formatDateTime(data?.updatedAt, t('尚未配置')),
                })}
              </span>
            </div>
          </div>

          {!canManage && (
            <Alert
              className={styles.readonlyAlert}
              type="info"
              showIcon
              message={t('仅实例管理员可以修改网络代理配置，当前为只读视图。')}
            />
          )}

          {isLoading ? (
            <div className={styles.loadingBox}>
              <Skeleton active title={{ width: '28%' }} paragraph={{ rows: 4 }} />
            </div>
          ) : (
            <Form<ProxyFormValues>
              form={form}
              layout="vertical"
              requiredMark={false}
              disabled={!canManage}
              initialValues={toFormValues(data)}
              onFinish={handleFinish}
            >
              <div className={styles.switchRow}>
                <div>
                  <div className={styles.switchTitle}>{t('启用网络代理')}</div>
                  <div className={styles.switchDesc}>
                    {t('关闭后，Git 操作将直接使用服务端网络，不经过代理。')}
                  </div>
                </div>
                <Form.Item name="enabled" valuePropName="checked" noStyle>
                  <Switch checkedChildren={t('开')} unCheckedChildren={t('关')} />
                </Form.Item>
              </div>

              <div className={`${styles.formGrid}${active ? '' : ` ${styles.formGridMuted}`}`}>
                <Form.Item
                  label={t('代理协议')}
                  name="protocol"
                  extra={t('HTTP 代理支持 HTTPS 仓库与 SSH 隧道；SOCKS5 适合通用内网代理。')}
                >
                  <Radio.Group
                    optionType="button"
                    buttonStyle="solid"
                    options={[
                      { label: t('HTTP 代理'), value: 'http' },
                      { label: t('SOCKS5 代理'), value: 'socks5' },
                    ]}
                  />
                </Form.Item>

                <Form.Item
                  label={t('代理主机')}
                  name="host"
                  dependencies={['enabled']}
                  rules={[
                    {
                      validator: async (_, value?: string) => {
                        const host = value?.trim() ?? '';
                        if (form.getFieldValue('enabled') && !host) {
                          throw new Error(t('启用代理时必须填写代理主机地址'));
                        }
                        if (host && (/[\s/@]/.test(host) || host.includes('://'))) {
                          throw new Error(t('只填写主机名或 IP，不要包含协议前缀、路径或空格'));
                        }
                      },
                    },
                  ]}
                >
                  <Input
                    placeholder={t('proxy.corp.local 或 socks-proxy.local')}
                    autoComplete="off"
                  />
                </Form.Item>

                <Form.Item
                  label={t('代理端口')}
                  name="port"
                  rules={[
                    { required: true, message: t('请输入代理端口') },
                    { type: 'number', min: 1, max: 65535, message: t('端口范围为 1 - 65535') },
                  ]}
                >
                  <InputNumber
                    min={1}
                    max={65535}
                    precision={0}
                    style={{ width: '100%' }}
                    placeholder="8080"
                  />
                </Form.Item>

                <Form.Item
                  label={t('代理用户名')}
                  name="username"
                  extra={t('可选；如果代理服务器需要身份验证，请填写用户名与密码。')}
                >
                  <Input placeholder={t('可选')} autoComplete="off" />
                </Form.Item>

                <Form.Item
                  label={t('代理密码')}
                  name="password"
                  extra={
                    data?.hasPassword
                      ? t('已保存代理密码，留空则保持不变；只有实例管理员可重新设置。')
                      : t('可选；密码加密存储，保存后不会再回传给前端。')
                  }
                >
                  <Input.Password
                    placeholder={data?.hasPassword ? t('已保存，留空保持不变') : t('可选')}
                    autoComplete="new-password"
                  />
                </Form.Item>

                {data?.hasPassword && !passwordValue ? (
                  <Form.Item
                    name="clearPassword"
                    valuePropName="checked"
                    className={styles.clearRow}
                  >
                    <Checkbox>{t('清除已保存的代理密码')}</Checkbox>
                  </Form.Item>
                ) : null}
              </div>

              <div className={styles.scopeStrip}>
                <span className={styles.scopeLabel}>{t('生效范围')}</span>
                <span className={styles.scopeItem}>
                  <CheckCircleOutlined /> {t('扫描 Git 仓库（HTTPS）')}
                </span>
                <span className={styles.scopeItem}>
                  <CheckCircleOutlined /> {t('扫描 Git 仓库（SSH 隧道）')}
                </span>
                <span className={styles.scopeItem}>
                  <CheckCircleOutlined /> {t('变更检测拉取与 diff')}
                </span>
              </div>

              <div className={styles.testPanel}>
                <div className={styles.testHead}>
                  <div>
                    <div className={styles.testTitle}>
                      <ThunderboltOutlined /> {t('连接测试')}
                    </div>
                    <div className={styles.testDesc}>
                      {t('使用当前表单中的代理配置，从 TestMind 服务端发起真实连接测试。')}
                    </div>
                  </div>
                </div>
                <div className={styles.testControls}>
                  <Input
                    allowClear
                    aria-label={t('测试目标')}
                    placeholder={t('测试目标（可选）：gitlab.example.com:443')}
                    value={testTarget}
                    onChange={(event) => setTestTarget(event.target.value)}
                    disabled={!canManage || testMutation.isPending}
                    onPressEnter={handleTest}
                  />
                  <Button
                    icon={<ThunderboltOutlined />}
                    loading={testMutation.isPending}
                    disabled={!canManage}
                    onClick={handleTest}
                  >
                    {t('测试连接')}
                  </Button>
                </div>
                <div className={styles.testHint}>
                  {t(
                    '留空仅测试代理端口连通性、SOCKS5 握手与认证；填写 host:port 可进一步验证经代理是否能够访问目标地址。',
                  )}
                </div>
                {testResult && (
                  <Alert
                    className={styles.testResult}
                    type={testResult.ok ? 'success' : 'error'}
                    showIcon
                    message={
                      testResult.ok
                        ? typeof testResult.latencyMs === 'number'
                          ? t('代理连接成功 · {latency} ms', { latency: testResult.latencyMs })
                          : t('代理连接成功')
                        : t('代理连接失败')
                    }
                    description={testResult.message}
                  />
                )}
              </div>

              <div className={styles.footer}>
                <Button
                  type="primary"
                  htmlType="submit"
                  loading={saving}
                  disabled={!canManage}
                  icon={<SafetyCertificateOutlined />}
                >
                  {t('保存代理配置')}
                </Button>
                <Button
                  disabled={!canManage || saving}
                  onClick={() => {
                    form.setFieldsValue(toFormValues(data));
                    setTestResult(null);
                  }}
                >
                  {t('重置')}
                </Button>
                <span className={styles.footerHint}>
                  {t(
                    '若服务器访问内网 GitLab 需要 VPN 或专线，请确保本机部署环境的网络可经由此代理访问目标仓库。',
                  )}
                </span>
              </div>
            </Form>
          )}
        </section>
      )}
    </div>
  );
}
