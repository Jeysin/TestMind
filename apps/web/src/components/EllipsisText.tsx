import { Tooltip } from 'antd';
import type { CSSProperties, ReactNode } from 'react';

export function EllipsisText({
  title,
  children,
  style,
  tooltip = true,
}: {
  title?: string | null;
  children: ReactNode;
  style?: CSSProperties;
  tooltip?: boolean;
}) {
  const text = title ?? (typeof children === 'string' ? children : '');
  const content = (
    <span
      style={{
        display: 'block',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {children}
    </span>
  );
  if (!tooltip || !text) return content;
  return <Tooltip title={text}>{content}</Tooltip>;
}
