import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  message,
  Popconfirm,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import { useEffect, useState } from 'react';
import { EllipsisText } from '@/components/EllipsisText';
import { formatDateTime, useI18n } from '@/i18n';
import {
  CASE_SCENARIO_VALUES,
  type EnumOption,
  enumLabel,
  enumOptions,
  enumTagMeta,
} from '@/i18n/enums';
import { type CaseVersionSummary, type TestCaseDetail, testCasesApi } from '@/services/api';

interface CaseFormValues {
  name: string;
  description?: string;
  method: string;
  path: string;
  scenario: string;
  tags?: string[];
  requestText: string;
  assertionsText: string;
  variablesText: string;
  scriptsPre?: string;
  scriptsPost?: string;
  extractionsText?: string;
  changeSummary?: string;
}

const JSON_TEXT_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  lineHeight: 1.6,
};

function scenarioOptionRender(option: { data: unknown }) {
  const data = option.data as EnumOption;
  return (
    <div>
      <div>{data.label}</div>
      {data.description && (
        <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>{data.description}</div>
      )}
    </div>
  );
}

export function PlanCaseDrawer({
  projectId,
  caseId,
  canEdit,
  onClose,
  onChanged,
}: {
  projectId: string;
  caseId: string | null;
  canEdit: boolean;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState('basic');
  const [form] = Form.useForm<CaseFormValues>();

  const detailQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', caseId, 'detail'],
    queryFn: () => testCasesApi.get(projectId, caseId as string),
    enabled: Boolean(caseId),
  });
  const detail = detailQuery.data;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-plans'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'endpoint-coverage'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    onChanged?.();
  };

  useEffect(() => {
    if (caseId) {
      setActiveTab('basic');
      form.resetFields();
    }
  }, [caseId, form]);

  useEffect(() => {
    if (!detail) return;
    form.setFieldsValue({
      name: detail.name,
      description: detail.description,
      method: detail.method,
      path: detail.path,
      scenario: detail.scenario,
      tags: detail.tags ?? [],
      requestText: JSON.stringify(detail.request ?? {}, null, 2),
      assertionsText: JSON.stringify(detail.assertions ?? [], null, 2),
      variablesText: JSON.stringify(detail.variables ?? [], null, 2),
      scriptsPre: detail.scripts?.pre ?? '',
      scriptsPost: detail.scripts?.post ?? '',
      extractionsText: JSON.stringify(detail.extractions ?? [], null, 2),
      changeSummary: '',
    });
  }, [detail, form]);

  const saveMutation = useMutation({
    mutationFn: (values: CaseFormValues) => {
      if (!caseId) throw new Error('No test case selected');
      let request: Record<string, unknown>;
      let assertions: Array<Record<string, unknown>>;
      let variables: Array<Record<string, unknown>>;
      let extractions: Array<Record<string, unknown>>;
      try {
        request = JSON.parse(values.requestText || '{}') as Record<string, unknown>;
        assertions = JSON.parse(values.assertionsText || '[]') as Array<Record<string, unknown>>;
        variables = JSON.parse(values.variablesText || '[]') as Array<Record<string, unknown>>;
        extractions = JSON.parse(values.extractionsText || '[]') as Array<Record<string, unknown>>;
      } catch {
        throw new Error(t('请求、断言、变量与提取规则必须是合法 JSON'));
      }
      return testCasesApi.update(projectId, caseId, {
        name: values.name,
        description: values.description ?? '',
        method: values.method,
        path: values.path,
        scenario: values.scenario,
        tags: values.tags ?? [],
        request,
        assertions,
        variables,
        scripts: {
          ...(values.scriptsPre ? { pre: values.scriptsPre } : {}),
          ...(values.scriptsPost ? { post: values.scriptsPost } : {}),
        },
        extractions,
        ...(values.changeSummary ? { changeSummary: values.changeSummary } : {}),
      });
    },
    onSuccess: (saved) => {
      message.success(t('用例已保存（当前版本 v{version}）', { version: saved.version }));
      refresh();
      void detailQuery.refetch();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({
      targetCaseId,
      action,
    }: {
      targetCaseId: string;
      action: 'approve' | 'reject' | 'archive' | 'restore';
    }) => {
      if (action === 'approve') return testCasesApi.approve(projectId, targetCaseId);
      if (action === 'reject') return testCasesApi.reject(projectId, targetCaseId);
      if (action === 'archive') return testCasesApi.archive(projectId, targetCaseId);
      return testCasesApi.restore(projectId, targetCaseId);
    },
    onSuccess: () => {
      message.success(t('用例状态已更新'));
      refresh();
      void detailQuery.refetch();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: (version: number) => {
      if (!caseId) throw new Error('No test case selected');
      return testCasesApi.rollback(projectId, caseId, version);
    },
    onSuccess: (updated) => {
      message.success(t('已回滚，生成新版本 v{version}', { version: updated.version }));
      refresh();
      void detailQuery.refetch();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const scenarioOptions = enumOptions('scenario', t, {
    values: CASE_SCENARIO_VALUES,
    includeUnknown: detail ? [detail.scenario] : [],
  });
  const isUiCase = Boolean(detail && detail.type !== 'api');
  const rawReviewWarnings = detail?.validationReport?.warnings;
  const reviewWarnings = Array.isArray(rawReviewWarnings) ? rawReviewWarnings.map(String) : [];

  return (
    <Drawer
      open={Boolean(caseId)}
      onClose={onClose}
      width={900}
      destroyOnHidden
      title={
        detail ? (
          <Space wrap size={8}>
            <EllipsisText title={detail.name} style={{ maxWidth: 360 }}>
              {detail.name}
            </EllipsisText>
            {(() => {
              const meta = enumTagMeta('caseType', detail.type, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            })()}
            {(() => {
              const meta = enumTagMeta('caseStatus', detail.status, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            })()}
            <Tag>v{detail.version ?? 1}</Tag>
          </Space>
        ) : (
          t('用例详情')
        )
      }
      extra={
        detail && !isUiCase ? (
          <Space wrap size={8}>
            {detail.status === 'draft' && (
              <Button
                size="small"
                type="primary"
                disabled={!canEdit}
                loading={statusMutation.isPending}
                onClick={() =>
                  statusMutation.mutate({ targetCaseId: detail.id, action: 'approve' })
                }
              >
                {t('确认用例')}
              </Button>
            )}
            {detail.status !== 'rejected' && detail.status !== 'archived' && (
              <Button
                size="small"
                disabled={!canEdit}
                loading={statusMutation.isPending}
                onClick={() => statusMutation.mutate({ targetCaseId: detail.id, action: 'reject' })}
              >
                {t('拒绝')}
              </Button>
            )}
            {detail.status === 'archived' ? (
              <Button
                size="small"
                disabled={!canEdit}
                onClick={() =>
                  statusMutation.mutate({ targetCaseId: detail.id, action: 'restore' })
                }
              >
                {t('恢复')}
              </Button>
            ) : (
              <Button
                size="small"
                disabled={!canEdit}
                onClick={() =>
                  statusMutation.mutate({ targetCaseId: detail.id, action: 'archive' })
                }
              >
                {t('归档')}
              </Button>
            )}
          </Space>
        ) : null
      }
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={onClose}>{t('关闭')}</Button>
          {detail && !isUiCase && (
            <Button
              type="primary"
              loading={saveMutation.isPending}
              disabled={!canEdit}
              onClick={() => form.submit()}
            >
              {t('保存修改')}
            </Button>
          )}
        </div>
      }
    >
      {detailQuery.isLoading || !detail ? (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : isUiCase ? (
        <Descriptions bordered column={1} size="small">
          <Descriptions.Item label={t('用例名称')}>{detail.name}</Descriptions.Item>
          <Descriptions.Item label={t('类型')}>
            {enumLabel('caseType', detail.type, t)}
          </Descriptions.Item>
          <Descriptions.Item label={t('描述')}>{detail.description || '-'}</Descriptions.Item>
          <Descriptions.Item label={t('步骤数')}>
            {t('{count} 步', { count: detail.steps?.length ?? 0 })}
          </Descriptions.Item>
          <Descriptions.Item label={t('提示')}>
            {t('UI 用例请前往「测试用例」页面使用结构化编辑器维护步骤与定位器。')}
          </Descriptions.Item>
        </Descriptions>
      ) : (
        <div>
          {detail.validationReport?.reviewStatus === 'needs_review' && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={t('沙箱预检存在提示，建议人工复核后再确认')}
              description={
                reviewWarnings.length > 0 ? (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {reviewWarnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                ) : undefined
              }
            />
          )}
          <Space wrap size={6} style={{ marginBottom: 12 }}>
            <Tag>
              {t('置信度 {percent}%', { percent: Math.round((detail.confidence ?? 0) * 100) })}
            </Tag>
            <Tag
              color={
                (detail.assertionStrength ?? 0) >= 3
                  ? 'green'
                  : (detail.assertionStrength ?? 0) >= 2
                    ? 'blue'
                    : 'default'
              }
            >
              {t('断言强度 {strength}/4', { strength: detail.assertionStrength ?? 0 })}
            </Tag>
            <Tag>{t('来源：{source}', { source: detail.source ?? '-' })}</Tag>
            <Tooltip title={formatDateTime(detail.updatedAt)}>
              <Tag>{t('最后验证：{time}', { time: formatDateTime(detail.lastVerifiedAt) })}</Tag>
            </Tooltip>
          </Space>
          <Form
            form={form}
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => saveMutation.mutate(values)}
          >
            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              items={[
                {
                  key: 'basic',
                  label: t('基本信息'),
                  forceRender: true,
                  children: (
                    <div>
                      <Form.Item
                        label={t('用例名称')}
                        name="name"
                        rules={[{ required: true, message: t('请输入名称') }]}
                      >
                        <Input maxLength={300} disabled={!canEdit} />
                      </Form.Item>
                      <Form.Item label={t('描述')} name="description">
                        <Input.TextArea rows={3} disabled={!canEdit} />
                      </Form.Item>
                      <Space size={16} wrap style={{ width: '100%' }}>
                        <Form.Item label={t('方法')} name="method" rules={[{ required: true }]}>
                          <Select
                            style={{ width: 120 }}
                            disabled={!canEdit}
                            options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map(
                              (value) => ({ value, label: value }),
                            )}
                          />
                        </Form.Item>
                        <Form.Item
                          label={t('路径')}
                          name="path"
                          rules={[{ required: true, message: t('请输入路径') }]}
                        >
                          <Input style={{ width: 460, maxWidth: '100%' }} disabled={!canEdit} />
                        </Form.Item>
                        <Form.Item
                          label={t('场景类型')}
                          name="scenario"
                          rules={[{ required: true }]}
                        >
                          <Select
                            style={{ width: 180 }}
                            showSearch
                            optionFilterProp="label"
                            popupMatchSelectWidth={300}
                            disabled={!canEdit}
                            options={scenarioOptions}
                            optionRender={scenarioOptionRender}
                          />
                        </Form.Item>
                      </Space>
                      <Form.Item label={t('标签')} name="tags">
                        <Select
                          mode="tags"
                          disabled={!canEdit}
                          placeholder={t('输入标签后回车，如 smoke / regression')}
                        />
                      </Form.Item>
                      <Form.Item label={t('变更说明')} name="changeSummary">
                        <Input
                          maxLength={500}
                          disabled={!canEdit}
                          placeholder={t('可选：描述本次修改原因，将记录在版本历史中')}
                        />
                      </Form.Item>
                    </div>
                  ),
                },
                {
                  key: 'request',
                  label: t('请求配置'),
                  forceRender: true,
                  children: (
                    <Form.Item
                      label={t('请求（JSON，支持 {{变量}} 与 {{secret:KEY}}）')}
                      name="requestText"
                    >
                      <Input.TextArea rows={16} style={JSON_TEXT_STYLE} disabled={!canEdit} />
                    </Form.Item>
                  ),
                },
                {
                  key: 'assertions',
                  label: t('断言与提取'),
                  forceRender: true,
                  children: (
                    <div>
                      <Form.Item label={t('断言（JSON 数组）')} name="assertionsText">
                        <Input.TextArea rows={10} style={JSON_TEXT_STYLE} disabled={!canEdit} />
                      </Form.Item>
                      <Form.Item label={t('变量（JSON 数组）')} name="variablesText">
                        <Input.TextArea rows={5} style={JSON_TEXT_STYLE} disabled={!canEdit} />
                      </Form.Item>
                      <Form.Item
                        label={t('变量提取（JSON 数组，如 [{"name":"id","path":"$.id"}]）')}
                        name="extractionsText"
                      >
                        <Input.TextArea rows={5} style={JSON_TEXT_STYLE} disabled={!canEdit} />
                      </Form.Item>
                    </div>
                  ),
                },
                {
                  key: 'scripts',
                  label: t('脚本'),
                  forceRender: true,
                  children: (
                    <div>
                      <Form.Item label={t('前置脚本（受限沙箱）')} name="scriptsPre">
                        <Input.TextArea rows={8} style={JSON_TEXT_STYLE} disabled={!canEdit} />
                      </Form.Item>
                      <Form.Item label={t('后置脚本（受限沙箱）')} name="scriptsPost">
                        <Input.TextArea rows={8} style={JSON_TEXT_STYLE} disabled={!canEdit} />
                      </Form.Item>
                    </div>
                  ),
                },
                {
                  key: 'history',
                  label: t('版本历史'),
                  children: (
                    <Table<CaseVersionSummary>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={detail.versions ?? []}
                      columns={[
                        {
                          title: t('版本'),
                          dataIndex: 'version',
                          width: 80,
                          render: (value: number) => <Tag>v{value}</Tag>,
                        },
                        {
                          title: t('变更说明'),
                          dataIndex: 'changeSummary',
                          render: (value: string) => value || '-',
                        },
                        {
                          title: t('创建时间'),
                          dataIndex: 'createdAt',
                          width: 170,
                          render: (value: string) => formatDateTime(value),
                        },
                        {
                          title: t('操作'),
                          width: 100,
                          render: (_, record) =>
                            canEdit && record.version !== detail.version ? (
                              <Popconfirm
                                title={t('确定回滚到 v{version}？', { version: record.version })}
                                onConfirm={() => rollbackMutation.mutate(record.version)}
                              >
                                <Button
                                  type="link"
                                  size="small"
                                  loading={rollbackMutation.isPending}
                                >
                                  {t('回滚')}
                                </Button>
                              </Popconfirm>
                            ) : (
                              '-'
                            ),
                        },
                      ]}
                    />
                  ),
                },
              ]}
            />
          </Form>
        </div>
      )}
    </Drawer>
  );
}
