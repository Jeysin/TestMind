import { Button, Checkbox, Empty, Input, Space, Tag } from 'antd';
import { useI18n } from '@/i18n';

export interface EndpointPickerEndpoint {
  method: string;
  path: string;
  summary?: string | null;
  riskLevel?: string | null;
}

const METHOD_COLORS: Record<string, string> = {
  GET: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'gold',
  DELETE: 'red',
};

export function EndpointPicker({
  endpoints,
  selectedRefs,
  onChange,
  search,
  onSearchChange,
}: {
  endpoints: EndpointPickerEndpoint[];
  selectedRefs: string[];
  onChange: (refs: string[]) => void;
  search: string;
  onSearchChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const searchText = search.trim().toLowerCase();
  const filtered = searchText
    ? endpoints.filter((endpoint) => {
        const ref = `${endpoint.method} ${endpoint.path}`.toLowerCase();
        const summary = (endpoint.summary ?? '').toLowerCase();
        return ref.includes(searchText) || summary.includes(searchText);
      })
    : endpoints;
  const toggle = (ref: string, checked: boolean) => {
    onChange(
      checked ? [...new Set([...selectedRefs, ref])] : selectedRefs.filter((item) => item !== ref),
    );
  };
  const selectAllFiltered = () => {
    const filteredRefs = filtered.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
    onChange([...new Set([...selectedRefs, ...filteredRefs])]);
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 6,
        }}
      >
        <span style={{ fontWeight: 600 }}>{t('选择要生成用例的接口')}</span>
        <Space size={4}>
          <Button size="small" type="link" onClick={selectAllFiltered}>
            {t('全选')}
          </Button>
          <Button size="small" type="link" onClick={() => onChange([])}>
            {t('清空')}
          </Button>
          <span
            style={{
              fontSize: 12,
              color: 'var(--tm-text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {t('已选 {selected} / {total} 个接口', {
              selected: selectedRefs.length,
              total: endpoints.length,
            })}
          </span>
        </Space>
      </div>
      <Input
        allowClear
        placeholder={t('搜索接口方法、路径或说明')}
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        style={{ marginBottom: 8 }}
      />
      <div
        style={{
          maxHeight: 260,
          overflowY: 'auto',
          border: '1px solid var(--tm-border)',
          borderRadius: 10,
          padding: '2px 10px',
          background: 'var(--tm-surface-subtle)',
        }}
      >
        {filtered.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('没有匹配的接口')}
            style={{ margin: '12px 0' }}
          />
        ) : (
          filtered.map((endpoint, index) => {
            const ref = `${endpoint.method} ${endpoint.path}`;
            const inputId = `endpoint-picker-${index}-${endpoint.method}-${endpoint.path}`;
            return (
              <label
                key={ref}
                htmlFor={inputId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 2px',
                  cursor: 'pointer',
                  borderBottom: '1px solid var(--tm-border-subtle)',
                }}
              >
                <Checkbox
                  id={inputId}
                  checked={selectedRefs.includes(ref)}
                  onChange={(event) => toggle(ref, event.target.checked)}
                />
                <Tag
                  color={METHOD_COLORS[endpoint.method] ?? 'default'}
                  style={{ marginInlineEnd: 0, flexShrink: 0 }}
                >
                  {endpoint.method}
                </Tag>
                <span
                  title={endpoint.path}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    fontSize: 12.5,
                  }}
                >
                  {endpoint.path}
                </span>
                {endpoint.summary && (
                  <span
                    title={endpoint.summary}
                    style={{
                      maxWidth: 180,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 12,
                      color: 'var(--tm-text-tertiary)',
                      flexShrink: 0,
                    }}
                  >
                    {endpoint.summary}
                  </span>
                )}
              </label>
            );
          })
        )}
      </div>
      <div style={{ marginTop: 6, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
        {t('仅针对所选接口生成用例；未选择的接口不会调用 AI 生成。')}
      </div>
    </div>
  );
}
