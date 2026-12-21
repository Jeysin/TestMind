import { Button, Input, Modal } from 'antd';
import { useState } from 'react';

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
        destroyOnHidden
      >
        {description && (
          <div style={{ marginBottom: 12, color: 'var(--tm-text-secondary)' }}>{description}</div>
        )}
        <div style={{ fontWeight: 600, marginBottom: 6 }}>提示词（可选）</div>
        <Input.TextArea
          rows={4}
          maxLength={2000}
          showCount
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={
            placeholder ?? '例如：重点覆盖登录与核心业务链路，优先补充异常、边界与鉴权场景'
          }
        />
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          不填写时将使用系统内置提示词；填写后会在内置提示词基础上进一步引导
          AI，但不会改变生成结果的格式与校验规则。
        </div>
      </Modal>
    </>
  );
}
