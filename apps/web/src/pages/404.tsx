import { history } from '@umijs/max';
import { Button, Result } from 'antd';
import { t } from '@/i18n';

export default function NotFoundPage() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: 'var(--tm-page-bg)',
      }}
    >
      <Result
        status="404"
        title="404"
        subTitle={t('notFound.desc')}
        extra={
          <Button type="primary" onClick={() => history.replace('/projects')}>
            {t('notFound.back')}
          </Button>
        }
      />
    </div>
  );
}
