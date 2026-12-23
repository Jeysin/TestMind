import {
  CheckOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  KeyOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Modal, message, Popconfirm, Skeleton, Space } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { sshKeysApi, type UserSshKey } from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';
import styles from './SshKeyManager.module.css';

export function SshKeyManager() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [importOpen, setImportOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const [form] = Form.useForm<{ privateKey: string; comment?: string }>();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['ssh-key'],
    queryFn: sshKeysApi.get,
  });

  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const regenerateMutation = useMutation({
    mutationFn: sshKeysApi.regenerate,
    onSuccess: (key) => {
      queryClient.setQueryData(['ssh-key'], key);
      setCopied(false);
      message.success(t('已重新生成 SSH 密钥对，请更新 Git 仓库中的公钥'));
    },
    onError: (err: Error) => message.error(err.message),
  });

  const importMutation = useMutation({
    mutationFn: (values: { privateKey: string; comment?: string }) => sshKeysApi.update(values),
    onSuccess: (key: UserSshKey) => {
      queryClient.setQueryData(['ssh-key'], key);
      setCopied(false);
      message.success(t('SSH 密钥已更新，请确认 Git 仓库中的公钥已同步更新'));
      setImportOpen(false);
      form.resetFields();
    },
    onError: (err: Error) => message.error(err.message),
  });

  const closeImportModal = () => {
    setImportOpen(false);
    form.resetFields();
  };

  const copyPublicKey = async () => {
    if (!data?.publicKey) return;
    const ok = await copyToClipboard(data.publicKey);
    if (!ok) {
      message.error(t('复制失败，请手动选择公钥文本复制'));
      return;
    }
    setCopied(true);
    message.success(t('SSH 公钥已复制'));
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 2200);
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.hero}>
        <span className={styles.heroIcon}>
          <SafetyCertificateOutlined />
        </span>
        <div className={styles.heroText}>
          <h3>{t('每个账号拥有独立的 SSH 密钥对')}</h3>
          <p>
            {t(
              '使用 SSH 地址扫描 Git 仓库时，系统会以当前账号的私钥拉取代码。私钥加密保存在服务端且不会回传，只有你本人可以查看与修改自己的密钥。',
            )}
          </p>
        </div>
        <span className={styles.heroBadge}>
          <LockOutlined />
          {t('仅本人可见')}
        </span>
      </div>

      {isError ? (
        <div className={styles.card}>
          <Alert
            type="error"
            showIcon
            message={t('获取 SSH 密钥失败')}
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
                  <KeyOutlined />
                </span>
                <h3>{t('当前账号密钥')}</h3>
                {data && (
                  <span className={styles.statusPill}>
                    <span className={styles.statusDot} />
                    {t('{algorithm} 已就绪', { algorithm: data.algorithm || 'ssh-ed25519' })}
                  </span>
                )}
              </div>
              <p className={styles.cardDesc}>
                {t(
                  '将此公钥添加到 Git 仓库的 Deploy Keys（推荐只读权限）或账号 SSH Keys 后即可拉取代码。',
                )}
              </p>
            </div>
            <Space className={styles.cardActions} wrap>
              <Button
                type="primary"
                icon={copied ? <CheckOutlined /> : <CopyOutlined />}
                onClick={copyPublicKey}
                disabled={!data || isLoading}
              >
                {copied ? t('已复制') : t('复制公钥')}
              </Button>
            </Space>
          </div>

          {isLoading ? (
            <div className={styles.loadingBox}>
              <Skeleton active title={{ width: '32%' }} paragraph={{ rows: 3 }} />
            </div>
          ) : data ? (
            <>
              <div className={styles.keyBox}>
                <div className={styles.keyBoxHead}>
                  <span className={styles.keyBoxLabel}>
                    <KeyOutlined />
                    {t('公钥 Public Key')}
                  </span>
                  <span className={styles.keyBoxHint}>
                    {t('添加到 Git 仓库 Deploy Keys / SSH Keys')}
                  </span>
                </div>
                <pre className={styles.keyValue}>{data.publicKey}</pre>
              </div>
              <dl className={styles.metaGrid}>
                <div className={styles.metaItem}>
                  <dt>{t('算法')}</dt>
                  <dd>{data.algorithm || 'ssh-ed25519'}</dd>
                </div>
                <div className={styles.metaItem}>
                  <dt>{t('更新时间')}</dt>
                  <dd>{formatDateTime(data.updatedAt)}</dd>
                </div>
                <div className={styles.metaItem}>
                  <dt>{t('备注')}</dt>
                  <dd title={data.comment}>{data.comment || '-'}</dd>
                </div>
                <div className={`${styles.metaItem} ${styles.metaItemWide}`}>
                  <dt>{t('指纹')}</dt>
                  <dd className={styles.mono} title={data.fingerprint}>
                    {data.fingerprint || '-'}
                  </dd>
                </div>
              </dl>
            </>
          ) : null}
        </section>
      )}

      <div className={styles.lowerGrid}>
        <section className={styles.card}>
          <div className={styles.subHead}>
            <span className={styles.subIndex}>01</span>
            <h3>{t('如何在 Git 仓库中添加公钥')}</h3>
          </div>
          <ol className={styles.steps}>
            <li>
              <span className={styles.stepNo}>1</span>
              <div>
                <strong>{t('复制当前账号公钥')}</strong>
                <p>{t('点击上方「复制公钥」，完整复制以 ssh-ed25519 开头的公钥文本。')}</p>
              </div>
            </li>
            <li>
              <span className={styles.stepNo}>2</span>
              <div>
                <strong>{t('添加到 Git 仓库')}</strong>
                <p>
                  {t('GitLab 进入项目')}{' '}
                  <span className={styles.inlinePath}>Settings → Repository → Deploy Keys</span>
                  {t('；GitHub 进入')}{' '}
                  <span className={styles.inlinePath}>Settings → Deploy keys</span>
                  {t('。粘贴公钥并建议仅保留只读权限。')}
                </p>
              </div>
            </li>
            <li>
              <span className={styles.stepNo}>3</span>
              <div>
                <strong>{t('使用 SSH 地址扫描仓库')}</strong>
                <p>
                  {t(
                    '编辑项目时选择 SSH 协议并填入 SSH 仓库地址（保留端口，例如 ssh://git@gitlab.example.com:8022/team/app.git），保存后在「接口列表」点击「扫描 Git 仓库」。',
                  )}
                </p>
              </div>
            </li>
          </ol>
        </section>

        <section className={styles.card}>
          <div className={styles.subHead}>
            <span className={styles.subIndex}>02</span>
            <h3>{t('更换密钥对')}</h3>
          </div>
          <p className={styles.dangerText}>
            {t(
              '重新生成或导入自定义私钥后，旧公钥会立即失效，需要同步更新 Git 仓库中的 Deploy Key 才能继续扫描私有仓库。',
            )}
          </p>
          <div className={styles.actionsCol}>
            <Popconfirm
              title={t('重新生成密钥对？')}
              description={t('旧公钥将立即失效，需要重新添加到 Git 仓库。')}
              okText={t('重新生成')}
              cancelText={t('取消')}
              onConfirm={() => regenerateMutation.mutate()}
            >
              <Button icon={<ReloadOutlined />} loading={regenerateMutation.isPending} block>
                {t('重新生成密钥对')}
              </Button>
            </Popconfirm>
            <Button icon={<SwapOutlined />} onClick={() => setImportOpen(true)} block>
              {t('导入自定义私钥')}
            </Button>
          </div>
          <div className={styles.secureNote}>
            <LockOutlined />
            <span>
              {t(
                '私钥使用实例主密钥加密存储，接口不会返回私钥内容；其他成员无法查看或修改你的密钥。',
              )}
            </span>
          </div>
        </section>
      </div>

      <Modal
        title={t('导入自定义 SSH 私钥')}
        open={importOpen}
        onCancel={closeImportModal}
        onOk={() => form.submit()}
        okText={t('验证并保存')}
        cancelText={t('取消')}
        confirmLoading={importMutation.isPending}
        width={640}
        destroyOnHidden
      >
        <div className={styles.modalIntro}>
          <div className={styles.modalWarning}>
            <ExclamationCircleOutlined style={{ marginTop: 3 }} />
            <div>
              <span className={styles.modalWarningTitle}>{t('替换后旧密钥立即失效')}</span>
              <span className={styles.modalWarningText}>
                {t(
                  '仅支持未设置口令的 OpenSSH / PEM 私钥，系统会根据私钥自动推导并保存对应公钥与指纹。',
                )}
              </span>
            </div>
          </div>
        </div>
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => importMutation.mutate(values)}
        >
          <Form.Item
            label={t('私钥内容')}
            name="privateKey"
            rules={[{ required: true, message: t('请输入私钥内容') }]}
            extra={t('请粘贴完整的私钥文本（包含 BEGIN / END 行），提交后系统会自动校验格式。')}
          >
            <Input.TextArea
              rows={9}
              maxLength={20000}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY----- ..."
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}
            />
          </Form.Item>
          <Form.Item
            label={t('备注（可选）')}
            name="comment"
            extra={t('将显示在公钥末尾，便于在 Git 仓库中识别，例如 user@laptop。')}
          >
            <Input maxLength={120} placeholder={t('例如：worker@office')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
