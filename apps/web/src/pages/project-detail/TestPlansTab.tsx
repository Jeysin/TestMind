import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, InputNumber, Modal, message, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { systemModelApi, type TestPlan, testPlansApi } from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

const RISK_COLORS: Record<string, string> = { high: 'red', medium: 'orange', low: 'green' };

interface PlanFormValues {
  name: string;
  summary?: string;
  riskLevel: TestPlan['riskLevel'];
  approach: string;
  scenariosText: string;
  notesText: string;
  excludedText: string;
  minPassRate: number;
  minCoverage: number;
  maxHighRiskFailures: number;
  endpointsText: string;
}

export function TestPlansTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [editing, setEditing] = useState<TestPlan | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<PlanFormValues>();

  const plansQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans'],
    queryFn: () => testPlansApi.list(projectId),
  });
  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const { hasActiveTask } = useGenerationTasks(projectId, () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-plans'] });
  });
  const createTask = useCreateGenerationTask(projectId);
  const hasModel = Boolean(modelQuery.data?.model);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-plans'] });
  };

  const saveMutation = useMutation({
    mutationFn: (values: PlanFormValues) => {
      const payload = {
        name: values.name,
        summary: values.summary ?? '',
        riskLevel: values.riskLevel,
        strategy: {
          approach: values.approach,
          scenarios: values.scenariosText
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
          notes: values.notesText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
        },
        passCriteria: {
          minPassRate: values.minPassRate,
          minCoverage: values.minCoverage,
          maxHighRiskFailures: values.maxHighRiskFailures,
        },
        scope: {
          endpoints: values.endpointsText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
          excluded: values.excludedText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
        },
      };
      return editing
        ? testPlansApi.update(projectId, editing.id, payload)
        : testPlansApi.create(projectId, payload);
    },
    onSuccess: () => {
      message.success(editing ? t('测试计划已保存') : t('测试计划已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ planId, action }: { planId: string; action: 'approve' | 'archive' }) =>
      action === 'approve'
        ? testPlansApi.approve(projectId, planId)
        : testPlansApi.archive(projectId, planId),
    onSuccess: () => {
      message.success(t('测试计划状态已更新'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      name: '',
      summary: '',
      riskLevel: 'medium',
      approach: t('手工创建'),
      scenariosText: '',
      notesText: '',
      excludedText: '',
      minPassRate: 1,
      minCoverage: 0.9,
      maxHighRiskFailures: 0,
      endpointsText: '',
    });
    setModalOpen(true);
  };

  const openEdit = (plan: TestPlan) => {
    setEditing(plan);
    form.setFieldsValue({
      name: plan.name,
      summary: plan.summary,
      riskLevel: plan.riskLevel,
      approach: plan.strategy.approach,
      scenariosText: (plan.strategy.scenarios ?? []).join(', '),
      notesText: (plan.strategy.notes ?? []).join('\n'),
      excludedText: (plan.scope.excluded ?? []).join('\n'),
      minPassRate: plan.passCriteria.minPassRate,
      minCoverage: plan.passCriteria.minCoverage,
      maxHighRiskFailures: plan.passCriteria.maxHighRiskFailures,
      endpointsText: (plan.scope.endpoints ?? []).join('\n'),
    });
    setModalOpen(true);
  };

  return (
    <div>
      <Space wrap style={{ marginBottom: 16 }}>
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          {t('新建测试计划')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成测试计划')}
          title={t('AI 生成测试计划')}
          description={t(
            'AI 将基于当前系统模型生成风险驱动的接口测试计划；你可以补充关注重点或约束。',
          )}
          disabled={!canEdit || !hasModel || hasActiveTask}
          loading={createTask.isPending}
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'test_plan',
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        {!hasModel && (
          <Tag>{t('请先在「接口列表」中扫描 Git 仓库 / 导入 OpenAPI / 手工新建接口')}</Tag>
        )}
        {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
      </Space>
      <Table<TestPlan>
        rowKey="id"
        loading={plansQuery.isLoading}
        dataSource={plansQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: t('计划名称'), dataIndex: 'name' },
          {
            title: t('风险等级'),
            dataIndex: 'riskLevel',
            width: 100,
            render: (value: string) => <Tag color={RISK_COLORS[value]}>{value}</Tag>,
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => (
              <Tag
                color={value === 'approved' ? 'green' : value === 'archived' ? 'default' : 'blue'}
              >
                {value === 'approved'
                  ? t('已确认')
                  : value === 'archived'
                    ? t('已归档')
                    : t('草稿')}
              </Tag>
            ),
          },
          {
            title: t('覆盖接口'),
            width: 100,
            render: (_, record) => record.scope.endpoints?.length ?? 0,
          },
          { title: t('摘要'), dataIndex: 'summary', ellipsis: true },
          {
            title: t('操作'),
            width: 240,
            render: (_, record) => (
              <Space>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  {t('查看 / 编辑')}
                </Button>
                {record.status !== 'approved' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ planId: record.id, action: 'approve' })}
                  >
                    {t('确认')}
                  </Button>
                )}
                {record.status !== 'archived' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ planId: record.id, action: 'archive' })}
                  >
                    {t('归档')}
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? t('编辑测试计划') : t('新建测试计划')}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label={t('计划名称')}
            name="name"
            rules={[{ required: true, message: t('请输入名称') }]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item label={t('摘要')} name="summary">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Space size={16} wrap>
            <Form.Item label={t('风险等级')} name="riskLevel" rules={[{ required: true }]}>
              <Select
                style={{ width: 140 }}
                options={[
                  { value: 'high', label: 'high' },
                  { value: 'medium', label: 'medium' },
                  { value: 'low', label: 'low' },
                ]}
              />
            </Form.Item>
            <Form.Item label={t('最低通过率')} name="minPassRate">
              <InputNumber min={0} max={1} step={0.05} />
            </Form.Item>
            <Form.Item label={t('最低覆盖率')} name="minCoverage">
              <InputNumber min={0} max={1} step={0.05} />
            </Form.Item>
            <Form.Item label={t('高风险最大失败数')} name="maxHighRiskFailures">
              <InputNumber min={0} />
            </Form.Item>
          </Space>
          <Form.Item label={t('测试策略')} name="approach" rules={[{ required: true }]}>
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item label={t('覆盖场景（逗号分隔）')} name="scenariosText">
            <Input />
          </Form.Item>
          <Form.Item label={t('策略说明（每行一条）')} name="notesText">
            <Input.TextArea rows={3} placeholder={t('可选：补充测试策略注意事项')} />
          </Form.Item>
          <Form.Item label={t('覆盖接口（每行一个，METHOD /path）')} name="endpointsText">
            <Input.TextArea rows={6} />
          </Form.Item>
          <Form.Item label={t('排除接口（每行一个，METHOD /path）')} name="excludedText">
            <Input.TextArea rows={4} placeholder={t('可选：不纳入本次测试计划的接口')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
