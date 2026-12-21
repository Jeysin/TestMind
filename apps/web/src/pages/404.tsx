import { ArrowLeftOutlined } from '@ant-design/icons';
import { history } from '@umijs/max';
import { Button } from 'antd';
import { BrandLockup } from '@/components/BrandLogo';
import { t } from '@/i18n';
import styles from './404.module.css';

export default function NotFoundPage() {
  return (
    <div className={styles.page}>
      <div className={styles.grid} aria-hidden="true" />
      <div className={styles.orb} aria-hidden="true" />
      <div className={styles.inner}>
        <BrandLockup />
        <div className={styles.code} aria-hidden="true">
          404
        </div>
        <h1 className={styles.title}>{t('notFound.title')}</h1>
        <p className={styles.desc}>{t('notFound.desc')}</p>
        <Button
          type="primary"
          size="large"
          icon={<ArrowLeftOutlined />}
          onClick={() => history.replace('/projects')}
        >
          {t('notFound.back')}
        </Button>
      </div>
    </div>
  );
}
