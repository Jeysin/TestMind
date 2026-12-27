import { Button, Input, Modal } from 'antd';
import { type ReactNode, useState } from 'react';
import { GenerationLanguageSelect } from '@/components/GenerationLanguageSelect';
import { type Locale, useI18n } from '@/i18n';

const PROMPT_MAX_LENGTH = 2000;

export function AiGenerateButton({
  projectId,
  label,
  title,
  description,
  placeholder,
  disabled,
  loading,
  buttonType = 'primary',
  size,
  requirePrompt = false,
  extra,
  okDisabled = false,
  open: controlledOpen,
  onOpenChange,
  onGenerate,
}: {
  projectId: string;
  label: string;
  title?: string;
  description?: string;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  buttonType?: 'primary' | 'default';
  size?: 'small' | 'middle' | 'large';
  requirePrompt?: boolean;
  extra?: ReactNode;
  okDisabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onGenerate: (prompt?: string, locale?: Locale) => void;
}) {
  const { t } = useI18n();
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const [prompt, setPrompt] = useState('');
  const [localeOverride, setLocaleOverride] = useState<Locale | ''>('');

  const updateOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInnerOpen(next);
    onOpenChange?.(next);
  };

  const submit = () => {
    const trimmed = prompt.trim();
    onGenerate(trimmed || undefined, localeOverride || undefined);
    updateOpen(false);
    setPrompt('');
    setLocaleOverride('');
  };

  return (
    <>
      <Button
        type={buttonType}
        size={size}
        disabled={disabled}
        loading={loading}
        onClick={() => updateOpen(true)}
      >
        {label}
      </Button>
      <Modal
        title={title ?? label}
        open={open}
        onCancel={() => updateOpen(false)}
        onOk={submit}
        okText={requirePrompt ? t('开始修改') : t('开始生成')}
        okButtonProps={{ disabled: (requirePrompt && !prompt.trim()) || okDisabled }}
        cancelText={t('取消')}
        width={extra ? 680 : 560}
        styles={{ body: { maxHeight: 'calc(100vh - 240px)', overflowY: 'auto' } }}
        destroyOnHidden
      >
        {description && (
          <div
            style={{
              marginBottom: 16,
              color: 'var(--tm-text-secondary)',
              lineHeight: 1.6,
            }}
          >
            {description}
          </div>
        )}
        {extra}
        <GenerationLanguageSelect
          projectId={projectId}
          value={localeOverride}
          onChange={setLocaleOverride}
        />
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
          }}
        >
          <span style={{ fontWeight: 600 }}>
            {requirePrompt ? t('修改意见（必填）') : t('提示词（可选）')}
          </span>
          <span
            style={{
              fontSize: 12,
              color: 'var(--tm-text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {prompt.length} / {PROMPT_MAX_LENGTH}
          </span>
        </div>
        <Input.TextArea
          rows={4}
          maxLength={PROMPT_MAX_LENGTH}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          style={{ resize: 'none' }}
          placeholder={
            placeholder ?? t('例如：重点覆盖登录与核心业务链路，优先补充异常、边界与鉴权场景')
          }
        />
        <div
          style={{
            marginTop: 8,
            fontSize: 12,
            lineHeight: 1.6,
            color: 'var(--tm-text-secondary)',
          }}
        >
          {requirePrompt
            ? t('请描述希望如何调整当前内容，AI 会在保留未提及字段的基础上生成修改后的完整内容。')
            : t(
                '不填写时将使用系统内置提示词；填写后会在内置提示词基础上进一步引导 AI，但不会改变生成结果的格式与校验规则。',
              )}
        </div>
      </Modal>
    </>
  );
}
