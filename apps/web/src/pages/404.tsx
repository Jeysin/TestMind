import { ArrowLeftOutlined } from '@ant-design/icons';
import { history } from '@umijs/max';
import { Button } from 'antd';
import { BrandLockup } from '@/components/BrandLogo';
import { useI18n } from '@/i18n';
import styles from './404.module.css';

export default function NotFoundPage() {
  const { t } = useI18n();
  return (
    <div className={styles.page}>
      <div className={styles.inner}>
        <BrandLockup />
        <div className={styles.code} aria-hidden="true">
          404
        </div>
        <h1 className={styles.title}>{t('页面不存在')}</h1>
        <p className={styles.desc}>{t('你访问的页面可能已被移动或删除。')}</p>
        <Button
          type="primary"
          size="large"
          icon={<ArrowLeftOutlined />}
          onClick={() => history.replace('/projects')}
        >
          {t('返回项目管理')}
        </Button>
      </div>
    </div>
  );
}
