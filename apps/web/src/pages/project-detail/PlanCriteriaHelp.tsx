import type { CSSProperties } from 'react';
import { useI18n } from '@/i18n';

export function PlanCriteriaHelp({ style }: { style?: CSSProperties }) {
  const { t } = useI18n();
  return (
    <div
      style={{
        fontSize: 12,
        color: 'var(--tm-text-secondary)',
        lineHeight: 1.8,
        ...style,
      }}
    >
      <div>{t('通过率：按执行结果计算（用例 × 数据行），全部执行结果通过即 100%')}</div>
      <div>
        {t(
          '覆盖率：按计划覆盖范围内实际执行的已确认用例计算（排除接口不计入），范围内接口全部被测到即 100%',
        )}
      </div>
      <div>
        {t('高风险最大失败数：按高风险接口的失败执行结果计算，0 表示高风险接口不允许出现失败')}
      </div>
    </div>
  );
}
