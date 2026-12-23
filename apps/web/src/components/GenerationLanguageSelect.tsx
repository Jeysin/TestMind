import { useQuery } from '@tanstack/react-query';
import { Select, Space, Typography } from 'antd';
import { LOCALE_LABELS, type Locale, useI18n } from '@/i18n';
import { projectsApi } from '@/services/api';

export function useProjectContentLocale(projectId: string): Locale {
  const { t } = useI18n();
  const overviewQuery = useQuery({
    queryKey: ['project', projectId, 'overview'],
    queryFn: () => projectsApi.overview(projectId),
  });
  void t;
  return overviewQuery.data?.project.effectiveContentLocale ?? 'zh-CN';
}

/**
 * Language selector for AI generation dialogs.
 * Empty value means "follow the project content language"; a value overrides it for one run.
 */
export function GenerationLanguageSelect({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: Locale | '';
  onChange: (value: Locale | '') => void;
}) {
  const { t } = useI18n();
  const contentLocale = useProjectContentLocale(projectId);
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ marginBottom: 6, fontWeight: 600 }}>{t('生成语言')}</div>
      <Space direction="vertical" size={4} style={{ width: '100%' }}>
        <Select
          style={{ width: '100%' }}
          value={value}
          onChange={onChange}
          options={[
            {
              value: '',
              label: t('跟随项目内容语言（当前：{locale}）', {
                locale: LOCALE_LABELS[contentLocale],
              }),
            },
            ...(['zh-CN', 'en-US'] as const).map((item) => ({
              value: item,
              label: LOCALE_LABELS[item],
            })),
          ]}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t(
            '默认跟随项目内容语言（在项目概览中设置），同一项目成员生成的语言保持一致；此处选择仅对本次生成生效。',
          )}
        </Typography.Text>
      </Space>
    </div>
  );
}
