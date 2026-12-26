import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Drawer,
  Form,
  Input,
  message,
  Popconfirm,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { useI18n } from '@/i18n';
import { enumOptions, enumTagMeta } from '@/i18n/enums';
import { type SystemFlow, systemModelApi } from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

interface FlowFormValues {
  name: string;
  description?: string;
  endpointRefs?: string[];
  riskLevel: 'high' | 'medium' | 'low';
}

export function FlowsTab({
  projectId,
  role,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  onNavigateTab?: (key: string) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [editing, setEditing] = useState<SystemFlow | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<FlowFormValues>();

  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const model = modelQuery.data?.model ?? null;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);

  const saveMutation = useMutation({
    mutationFn: (values: FlowFormValues) => {
      const payload = {
        name: values.name,
        description: values.description ?? '',
        endpointRefs: values.endpointRefs ?? [],
        riskLevel: values.riskLevel,
      };
      return editing
        ? systemModelApi.updateFlow(projectId, editing.id, payload)
        : systemModelApi.createFlow(projectId, payload);
    },
    onSuccess: () => {
      message.success(editing ? t('业务流已更新') : t('业务流已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (flowId: string) => systemModelApi.deleteFlow(projectId, flowId),
    onSuccess: () => {
      message.success(t('业务流已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const endpointRefOptions = (model?.endpoints ?? []).map((endpoint) => ({
    value: `${endpoint.method} ${endpoint.path}`,
    label: `${endpoint.method} ${endpoint.path}${endpoint.summary ? ` · ${endpoint.summary}` : ''}`,
  }));

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ name: '', description: '', endpointRefs: [], riskLevel: 'low' });
    setModalOpen(true);
  };

  const openEdit = (flow: SystemFlow) => {
    setEditing(flow);
    form.setFieldsValue({
      name: flow.name,
      description: flow.description,
      endpointRefs: flow.endpointRefs ?? [],
      riskLevel: flow.riskLevel,
    });
    setModalOpen(true);
  };

  return (
    <div>
      {model && (
        <Card
          title={t('{title}（v{version}）', { title: model.title, version: model.version })}
          style={{ marginBottom: 16 }}
        >
          <Space size={32} wrap>
            <Statistic title={t('业务流')} value={model.flows.length} />
            <Statistic title={t('接口数')} value={model.endpoints.length} />
            <Statistic
              title={t('高风险接口')}
              value={model.riskProfile.high}
              valueStyle={{ color: '#cf1322' }}
            />
            <Statistic
              title={t('中风险接口')}
              value={model.riskProfile.medium}
              valueStyle={{ color: '#d46b08' }}
            />
            <Statistic
              title={t('低风险接口')}
              value={model.riskProfile.low}
              valueStyle={{ color: '#389e0d' }}
            />
          </Space>
          <div style={{ marginTop: 12 }}>
            <Tag>{t('来源：{source}', { source: model.sourceType })}</Tag>
            <Tag>{model.sourceRef}</Tag>
            <Typography.Text type="secondary">{model.summary}</Typography.Text>
          </div>
        </Card>
      )}

      <Card
        title={t('业务流列表')}
        extra={
          <Space wrap>
            <Button size="small" disabled={!canEdit} onClick={openCreate}>
              {t('新建业务流')}
            </Button>
            <AiGenerateButton
              projectId={projectId}
              label={t('AI 生成业务流')}
              title={t('AI 生成业务流')}
              description={t(
                'AI 将结合接口列表与扫描到的仓库源码分析核心业务流程和调用链路；你可以补充关注的业务场景或风险点。',
              )}
              placeholder={t('例如：重点分析订单从创建到支付的完整链路，以及用户认证相关流程')}
              size="small"
              disabled={!canEdit || !model || (model.endpoints?.length ?? 0) === 0 || hasActiveTask}
              loading={createTask.isPending}
              onGenerate={(prompt, locale) =>
                createTask.mutate({
                  type: 'business_flows',
                  ...(prompt ? { prompt } : {}),
                  ...(locale ? { locale } : {}),
                })
              }
            />
            {onNavigateTab && (
              <Button size="small" onClick={() => onNavigateTab('endpoints')}>
                {t('查看接口列表')}
              </Button>
            )}
            {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
          </Space>
        }
      >
        <AiGenerationProgress projectId={projectId} tasks={tasks} type="business_flows" />
        {!model && !modelQuery.isLoading && (
          <Typography.Paragraph type="secondary">
            {t(
              '尚未接入接口：请先在「接口列表」中扫描 Git 仓库、导入 OpenAPI 或手工新建接口，再通过「AI 生成业务流」分析创建业务流程，也可以直接「新建业务流」手工维护。',
            )}
          </Typography.Paragraph>
        )}
        {!modelQuery.isLoading && model && model.endpoints.length === 0 && (
          <Typography.Paragraph type="secondary">
            {t('当前接口列表为空，请先补充接口后再使用 AI 生成业务流。')}
          </Typography.Paragraph>
        )}
        <Table<SystemFlow>
          rowKey="id"
          size="small"
          loading={modelQuery.isLoading}
          dataSource={model?.flows ?? []}
          pagination={false}
          scroll={{ x: 960 }}
          locale={{
            emptyText: model
              ? t('暂无业务流，可「新建业务流」或点击「AI 生成业务流」')
              : t('尚未接入系统，暂无业务流'),
          }}
          expandable={{
            expandedRowRender: (record) => (
              <Space wrap size={4}>
                <Typography.Text type="secondary">{t('关联接口：')}</Typography.Text>
                {record.endpointRefs.length === 0 ? (
                  <Typography.Text type="secondary">-</Typography.Text>
                ) : (
                  record.endpointRefs.map((ref) => (
                    <Tag key={ref} color="blue">
                      {ref}
                    </Tag>
                  ))
                )}
              </Space>
            ),
          }}
          columns={[
            { title: t('业务流'), dataIndex: 'name', width: 240, ellipsis: true },
            {
              title: t('描述'),
              dataIndex: 'description',
              width: 360,
              ellipsis: true,
              render: (value: string) => value || '-',
            },
            {
              title: t('关联接口数'),
              width: 120,
              render: (_, record) => record.endpointRefs?.length ?? 0,
            },
            {
              title: t('风险'),
              dataIndex: 'riskLevel',
              width: 90,
              render: (value: string) => {
                const meta = enumTagMeta('riskLevel', value, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
            {
              title: t('操作'),
              width: 140,
              render: (_, record) => (
                <Space wrap size={0}>
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => openEdit(record)}
                  >
                    {t('编辑')}
                  </Button>
                  <Popconfirm
                    title={t('确定删除该业务流？')}
                    disabled={!canEdit}
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small" disabled={!canEdit}>
                      {t('删除')}
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        title={editing ? t('编辑业务流') : t('新建业务流')}
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        width={760}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button
              onClick={() => {
                setModalOpen(false);
                setEditing(null);
              }}
            >
              {t('取消')}
            </Button>
            <Button
              type="primary"
              loading={saveMutation.isPending}
              disabled={!canEdit}
              onClick={() => form.submit()}
            >
              {t('保存')}
            </Button>
          </div>
        }
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label={t('业务流名称')}
            name="name"
            rules={[{ required: true, message: t('请输入业务流名称') }]}
          >
            <Input maxLength={200} placeholder={t('例如：用户下单主流程')} />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
          <Form.Item
            label={t('关联接口')}
            name="endpointRefs"
            extra={t('可从已有接口中选择，也可直接输入 METHOD /path 后回车')}
          >
            <Select
              mode="tags"
              allowClear
              placeholder={t('选择或输入接口，如 POST /api/orders')}
              options={endpointRefOptions}
            />
          </Form.Item>
          <Form.Item label={t('风险等级')} name="riskLevel" rules={[{ required: true }]}>
            <Select style={{ width: 160 }} options={enumOptions('riskLevel', t)} />
          </Form.Item>
        </Form>
      </Drawer>
    </div>
  );
}
