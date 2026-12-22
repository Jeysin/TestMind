import { Button, Input, Modal } from 'antd';
import { useState } from 'react';

const PROMPT_MAX_LENGTH = 2000;

export function AiGenerateButton({
  label,
  title,
  description,
  placeholder,
  disabled,
  loading,
  buttonType = 'primary',
  size,
  onGenerate,
}: {
  label: string;
  title?: string;
  description?: string;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  buttonType?: 'primary' | 'default';
  size?: 'small' | 'middle' | 'large';
  onGenerate: (prompt?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');

  const submit = () => {
    const trimmed = prompt.trim();
    onGenerate(trimmed || undefined);
    setOpen(false);
    setPrompt('');
  };

  return (
    <>
      <Button
        type={buttonType}
        size={size}
        disabled={disabled}
        loading={loading}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <Modal
        title={title ?? label}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={submit}
        okText="开始生成"
        cancelText="取消"
        width={560}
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
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
          }}
        >
          <span style={{ fontWeight: 600 }}>提示词（可选）</span>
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
            placeholder ?? '例如：重点覆盖登录与核心业务链路，优先补充异常、边界与鉴权场景'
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
          不填写时将使用系统内置提示词；填写后会在内置提示词基础上进一步引导
          AI，但不会改变生成结果的格式与校验规则。
        </div>
      </Modal>
    </>
  );
}
