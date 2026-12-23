import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Form, Input, message, Radio, Skeleton, Space, Typography } from 'antd';
import { t as translateText, useI18n } from '@/i18n';
import { sshKeysApi } from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';

export type RepoAddressMode = 'https' | 'ssh';

type TranslateFn = (key: string, vars?: Record<string, unknown>) => string;

const HTTPS_GIT_RE = /^https?:\/\/[^\s/]+\/[^\s]+$/i;
const SSH_GIT_RE = /^(?:ssh:\/\/[^\s]+|[A-Za-z0-9._-]+@[^\s:/]+:[^\s]+)$/i;
const CREDENTIAL_RE = /^https?:\/\/[^/?#@]+@/i;

export function detectRepoMode(url?: string | null): RepoAddressMode {
  const trimmed = (url ?? '').trim();
  return trimmed && SSH_GIT_RE.test(trimmed) ? 'ssh' : 'https';
}

export function validateRepoUrlForMode(
  mode: RepoAddressMode,
  translate: TranslateFn = translateText,
) {
  return (_: unknown, value?: string) => {
    const trimmed = (value ?? '').trim();
    if (!trimmed) return Promise.resolve();
    if (CREDENTIAL_RE.test(trimmed)) {
      return Promise.reject(
        new Error(translate('Git 仓库地址不能包含账号或密码，请改用 SSH 地址并配置 SSH 公钥')),
      );
    }
    if (mode === 'https') {
      if (HTTPS_GIT_RE.test(trimmed)) return Promise.resolve();
      return Promise.reject(
        new Error(
          translate('请输入 HTTPS 地址（如 https://github.com/org/repo.git），不支持本地路径'),
        ),
      );
    }
    if (SSH_GIT_RE.test(trimmed)) return Promise.resolve();
    return Promise.reject(
      new Error(
        translate(
          '请输入 SSH 地址（如 ssh://git@host:22/org/repo.git 或 git@host:org/repo.git），不支持本地路径',
        ),
      ),
    );
  };
}

export function GitRepoFields({
  mode,
  onModeChange,
}: {
  mode: RepoAddressMode;
  onModeChange: (mode: RepoAddressMode) => void;
}) {
  const { t } = useI18n();
  const sshKeyQuery = useQuery({
    queryKey: ['ssh-key'],
    queryFn: sshKeysApi.get,
    enabled: mode === 'ssh',
  });

  const copySshKey = async () => {
    const publicKey = sshKeyQuery.data?.publicKey;
    if (!publicKey) return;
    const ok = await copyToClipboard(publicKey);
    if (ok) {
      message.success(t('SSH 公钥已复制'));
    } else {
      message.error(t('复制失败，请手动选择公钥文本复制'));
    }
  };

  return (
    <>
      <Form.Item label={t('仓库协议')}>
        <Radio.Group
          optionType="button"
          buttonStyle="solid"
          value={mode}
          onChange={(event) => onModeChange(event.target.value as RepoAddressMode)}
          options={[
            { label: 'HTTPS', value: 'https' },
            { label: 'SSH', value: 'ssh' },
          ]}
        />
      </Form.Item>
      <Form.Item
        label={t('Git 仓库地址（{protocol}，可选）', {
          protocol: mode === 'https' ? 'HTTPS' : 'SSH',
        })}
        name="repoUrl"
        rules={[{ validator: validateRepoUrlForMode(mode, t) }]}
        extra={
          mode === 'https'
            ? t('例如 https://github.com/org/repo.git；不支持本地路径，也不要在地址中包含账号密码')
            : t(
                '例如 ssh://git@gitlab.example.com:8022/team/app.git 或 git@github.com:org/repo.git',
              )
        }
      >
        <Input
          placeholder={
            mode === 'https'
              ? 'https://github.com/org/repo.git'
              : 'ssh://git@gitlab.example.com:8022/team/app.git'
          }
          maxLength={500}
        />
      </Form.Item>
      {mode === 'ssh' && (
        <Form.Item
          label={t('当前账号 SSH 公钥（请添加到 Git 仓库）')}
          extra={t('每个成员使用自己的密钥；可在「设置 → SSH 密钥」中查看或修改。')}
        >
          {sshKeyQuery.isLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} title={false} />
          ) : sshKeyQuery.data ? (
            <Alert
              type="warning"
              showIcon
              message={
                <Space wrap>
                  <span>
                    {t(
                      '请先将下方公钥添加到 Git 仓库的 Deploy Keys（或账号 SSH Keys），否则无法拉取代码',
                    )}
                  </span>
                  <Button size="small" type="primary" onClick={copySshKey}>
                    {t('复制公钥')}
                  </Button>
                </Space>
              }
              description={
                <Typography.Text
                  copyable={{ text: sshKeyQuery.data.publicKey }}
                  style={{
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 12,
                    wordBreak: 'break-all',
                  }}
                >
                  {sshKeyQuery.data.publicKey}
                </Typography.Text>
              }
            />
          ) : (
            <Alert
              type="error"
              showIcon
              message={t('未能获取当前账号 SSH 公钥，请前往「设置 → SSH 密钥」查看')}
            />
          )}
        </Form.Item>
      )}
    </>
  );
}
