import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Col, Form, Input, Modal, message, Row, Select } from 'antd';
import { useEffect } from 'react';
import { type UiCaseItem, type UiStepView, uiApi } from '@/services/api';

export type UiPlatformView = 'web' | 'electron' | 'windows';

export const PLATFORM_OPTIONS: Array<{ label: string; value: UiPlatformView }> = [
  { label: 'Web', value: 'web' },
  { label: 'Electron 桌面', value: 'electron' },
  { label: 'Windows 原生', value: 'windows' },
];

const DEFAULT_STEPS: UiStepView[] = [
  { action: 'goto', path: '/login', description: '打开登录页' },
  {
    action: 'click',
    description: '点击登录',
    target: { strategy: 'role', role: 'button', name: '登录' },
  },
  { action: 'assertUrl', expected: '/todos', match: 'contains' },
];

const DEFAULT_ELECTRON_STEPS: UiStepView[] = [
  {
    action: 'fill',
    description: '填写邮箱',
    target: { strategy: 'label', value: '邮箱' },
    value: '{{email}}',
  },
  {
    action: 'fill',
    description: '填写密码',
    target: { strategy: 'label', value: '密码' },
    value: '{{password}}',
  },
  {
    action: 'click',
    description: '点击登录',
    target: { strategy: 'role', role: 'button', name: '登录' },
  },
  {
    action: 'assertText',
    description: '显示待办页标题',
    target: { strategy: 'role', role: 'heading', name: '待办事项' },
    expected: '待办事项',
  },
];

const DEFAULT_WINDOWS_STEPS: UiStepView[] = [
  {
    action: 'fill',
    description: '填写邮箱',
    target: { strategy: 'role', role: 'edit', name: '邮箱' },
    value: '{{email}}',
  },
  {
    action: 'fill',
    description: '填写密码',
    target: { strategy: 'role', role: 'edit', name: '密码' },
    value: '{{password}}',
  },
  {
    action: 'click',
    description: '点击登录',
    target: { strategy: 'role', role: 'button', name: '登录' },
  },
  {
    action: 'assertText',
    description: '显示待办页标题',
    target: { strategy: 'role', role: 'text', name: '待办事项' },
    expected: '待办事项',
  },
];

function defaultStepsForPlatform(platform: string): UiStepView[] {
  if (platform === 'electron') return DEFAULT_ELECTRON_STEPS;
  if (platform === 'windows') return DEFAULT_WINDOWS_STEPS;
  return DEFAULT_STEPS;
}

export function CaseEditorModal({
  projectId,
  open,
  onClose,
  caseItem,
  platform,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  caseItem: UiCaseItem | null;
  platform: UiPlatformView;
}) {
  const [form] = Form.useForm();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!open) return;
    const formPlatform = (caseItem?.platform || platform) as UiPlatformView;
    form.setFieldsValue({
      name: caseItem?.name ?? '',
      description: caseItem?.description ?? '',
      path: caseItem?.path ?? (formPlatform === 'web' ? '/login' : ''),
      scenario: caseItem?.scenario ?? 'smoke',
      platform: formPlatform,
      tags: caseItem?.tags ?? [],
      variablesJson: JSON.stringify(caseItem?.request?.variables ?? {}, null, 2),
      stepsJson: JSON.stringify(caseItem?.steps ?? defaultStepsForPlatform(formPlatform), null, 2),
      changeSummary: '',
    });
  }, [open, caseItem, platform, form]);
  const watchedPlatform = Form.useWatch('platform', form) as string | undefined;
  const effectivePlatform = watchedPlatform || caseItem?.platform || platform;
  const mutation = useMutation({
    mutationFn: async (values: {
      name: string;
      description?: string;
      path?: string;
      scenario?: string;
      platform?: string;
      tags?: string[];
      variablesJson?: string;
      stepsJson: string;
      changeSummary?: string;
    }) => {
      let steps: UiStepView[];
      let variables: Record<string, string>;
      try {
        steps = JSON.parse(values.stepsJson) as UiStepView[];
      } catch {
        throw new Error('步骤 JSON 解析失败，请检查格式');
      }
      try {
        variables = values.variablesJson?.trim()
          ? (JSON.parse(values.variablesJson) as Record<string, string>)
          : {};
      } catch {
        throw new Error('变量 JSON 解析失败，请检查格式');
      }
      const body = {
        name: values.name,
        description: values.description,
        path: values.path,
        scenario: values.scenario,
        platform: values.platform,
        tags: values.tags ?? [],
        steps,
        variables,
        ...(values.changeSummary ? { changeSummary: values.changeSummary } : {}),
      };
      if (caseItem) {
        return uiApi.updateCase(projectId, caseItem.id, body);
      }
      return uiApi.createCase(projectId, body);
    },
    onSuccess: (data) => {
      message.success(caseItem ? `已保存 UI 用例（v${data.version}）` : '已创建 UI 用例');
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
      onClose();
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <Modal
      title={caseItem ? '编辑 UI 用例' : '新建 UI 用例'}
      open={open}
      width={780}
      onCancel={onClose}
      destroyOnHidden
      okText="保存"
      cancelText="取消"
      confirmLoading={mutation.isPending}
      onOk={() => form.submit()}
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values)}>
        <Row gutter={12}>
          <Col span={10}>
            <Form.Item
              name="name"
              label="用例名称"
              rules={[{ required: true, message: '请输入用例名称' }]}
            >
              <Input maxLength={300} />
            </Form.Item>
          </Col>
          <Col span={5}>
            <Form.Item name="platform" label="平台">
              <Select options={PLATFORM_OPTIONS} />
            </Form.Item>
          </Col>
          <Col span={5}>
            <Form.Item
              name="path"
              label={effectivePlatform === 'web' ? '启动路径' : '应用入口（APP_PATH 可覆盖）'}
            >
              <Input
                placeholder={
                  effectivePlatform === 'web'
                    ? '/login'
                    : effectivePlatform === 'electron'
                      ? 'examples/sample-electron-app/main.cjs'
                      : 'SampleWindowsApp.exe'
                }
              />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="scenario" label="场景">
              <Select
                options={[
                  { label: '登录流程', value: 'login' },
                  { label: '核心 CRUD', value: 'crud' },
                  { label: '关键路径', value: 'critical_path' },
                  { label: '冒烟', value: 'smoke' },
                ]}
              />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="description" label="描述">
          <Input maxLength={2000} />
        </Form.Item>
        <Form.Item name="tags" label="标签">
          <Select mode="tags" placeholder="输入标签后回车，如 smoke / ui_web / regression" />
        </Form.Item>
        <Form.Item name="variablesJson" label="变量（JSON）">
          <Input.TextArea rows={3} style={{ fontFamily: 'monospace', fontSize: 12 }} />
        </Form.Item>
        <Form.Item
          name="stepsJson"
          label={
            effectivePlatform === 'web'
              ? '步骤（JSON，语义定位器：role / label / placeholder / text / testid）'
              : effectivePlatform === 'electron'
                ? '步骤（JSON，Electron 复用 Web 语义定位器，支持 switchWindow / assertWindow）'
                : '步骤（JSON，Windows 控件树定位器：role / name / automationId / text，支持 switchWindow / assertWindow）'
          }
          rules={[{ required: true, message: '请输入步骤 JSON' }]}
        >
          <Input.TextArea rows={14} style={{ fontFamily: 'monospace', fontSize: 12 }} />
        </Form.Item>
        <Form.Item name="changeSummary" label="变更说明">
          <Input maxLength={500} placeholder="可选：描述本次修改原因，将记录在版本历史中" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
