import { createStyles } from 'antd-style';

export const usePageStyles = createStyles(({ css }) => ({
  section: css`
    margin-top: 16px;
  `,
  toolbar: css`
    display: flex;
    gap: 8px;
    align-items: center;
  `,
  muted: css`
    color: var(--tm-text-tertiary);
  `,
}));
