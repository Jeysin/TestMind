import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Col, Drawer, Form, Input, message, Row, Select, Tabs } from 'antd';
import { useEffect } from 'react';
import { translate, useI18n } from '@/i18n';
import { enumOptions, UI_SCENARIO_VALUES } from '@/i18n/enums';
import { type UiCaseItem, type UiStepView, uiApi } from '@/services/api';

export type UiPlatformView = 'web' | 'electron' | 'windows';

export const PLATFORM_OPTIONS: Array<{ label: string; value: UiPlatformView }> = [
  { label: 'Web', value: 'web' },
  { label: 'Electron 桌面', value: 'electron' },
  { label: 'Windows 原生', value: 'windows' },
];

type Translate = (key: string, vars?: Record<string, unknown>) => string;

function defaultStepsForPlatform(platform: string, t: Translate): UiStepView[] {
  if (platform === 'electron') {
    return [
      {
        action: 'fill',
        description: t('填写邮箱'),
        target: { strategy: 'label', value: t('邮箱') },
        value: '{{email}}',
      },
      {
        action: 'fill',
        description: t('填写密码'),
        target: { strategy: 'label', value: t('密码') },
        value: '{{password}}',
      },
      {
        action: 'click',
        description: t('点击登录'),
        target: { strategy: 'role', role: 'button', name: t('登录') },
      },
      {
        action: 'assertText',
        description: t('显示待办页标题'),
        target: { strategy: 'role', role: 'heading', name: t('待办事项') },
        expected: t('待办事项'),
      },
    ];
  }
  if (platform === 'windows') {
    return [
      {
        action: 'fill',
        description: t('填写邮箱'),
        target: { strategy: 'role', role: 'edit', name: t('邮箱') },
        value: '{{email}}',
      },
      {
        action: 'fill',
        description: t('填写密码'),
        target: { strategy: 'role', role: 'edit', name: t('密码') },
        value: '{{password}}',
      },
      {
        action: 'click',
        description: t('点击登录'),
        target: { strategy: 'role', role: 'button', name: t('登录') },
      },
      {
        action: 'assertText',
        description: t('显示待办页标题'),
        target: { strategy: 'role', role: 'text', name: t('待办事项') },
        expected: t('待办事项'),
      },
    ];
  }
  return [
    { action: 'goto', path: '/login', description: t('打开登录页') },
    {
      action: 'click',
      description: t('点击登录'),
      target: { strategy: 'role', role: 'button', name: t('登录') },
    },
    { action: 'assertUrl', expected: '/todos', match: 'contains' },
  ];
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
  const { t, locale } = useI18n();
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
      stepsJson: JSON.stringify(
        caseItem?.steps ??
          defaultStepsForPlatform(formPlatform, (key, vars) => translate(locale, key, vars)),
        null,
        2,
      ),
      changeSummary: '',
    });
  }, [open, caseItem, platform, form, locale]);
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
        throw new Error(t('步骤 JSON 解析失败，请检查格式'));
      }
      try {
        variables = values.variablesJson?.trim()
          ? (JSON.parse(values.variablesJson) as Record<string, string>)
          : {};
      } catch {
        throw new Error(t('变量 JSON 解析失败，请检查格式'));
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
      message.success(
        caseItem
          ? t('已保存 UI 用例（v{version}）', { version: data.version })
          : t('已创建 UI 用例'),
      );
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
      onClose();
    },
    onError: (error: Error) => message.error(error.message),
  });
  const monoStyle = {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: 12,
    lineHeight: 1.6,
  };
  return (
    <Drawer
      title={caseItem ? t('编辑 UI 用例') : t('新建 UI 用例')}
      open={open}
      width={940}
      onClose={onClose}
      destroyOnHidden
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={onClose}>{t('取消')}</Button>
          <Button type="primary" loading={mutation.isPending} onClick={() => form.submit()}>
            {t('保存')}
          </Button>
        </div>
      }
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values)}>
        <Tabs
          items={[
            {
              key: 'basic',
              label: t('基本信息'),
              forceRender: true,
              children: (
                <div>
                  <Form.Item
                    name="name"
                    label={t('用例名称')}
                    rules={[{ required: true, message: t('请输入用例名称') }]}
                  >
                    <Input maxLength={300} />
                  </Form.Item>
                  <Row gutter={12}>
                    <Col span={8}>
                      <Form.Item name="platform" label={t('平台')}>
                        <Select
                          options={PLATFORM_OPTIONS.map((item) => ({
                            ...item,
                            label: t(item.label),
                          }))}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={10}>
                      <Form.Item
                        name="path"
                        label={
                          effectivePlatform === 'web'
                            ? t('启动路径')
                            : t('应用入口（APP_PATH 可覆盖）')
                        }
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
                    <Col span={6}>
                      <Form.Item name="scenario" label={t('场景类型')}>
                        <Select
                          showSearch
                          optionFilterProp="label"
                          options={enumOptions('scenario', t, {
                            values: UI_SCENARIO_VALUES,
                            includeUnknown: caseItem ? [caseItem.scenario] : [],
                          })}
                        />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="description" label={t('描述')}>
                    <Input.TextArea rows={3} maxLength={2000} />
                  </Form.Item>
                  <Form.Item name="tags" label={t('标签')}>
                    <Select
                      mode="tags"
                      placeholder={t('输入标签后回车，如 smoke / ui_web / regression')}
                    />
                  </Form.Item>
                  <Form.Item name="changeSummary" label={t('变更说明')}>
                    <Input
                      maxLength={500}
                      placeholder={t('可选：描述本次修改原因，将记录在版本历史中')}
                    />
                  </Form.Item>
                </div>
              ),
            },
            {
              key: 'variables',
              label: t('变量'),
              forceRender: true,
              children: (
                <Form.Item name="variablesJson" label={t('变量（JSON）')}>
                  <Input.TextArea rows={14} style={monoStyle} />
                </Form.Item>
              ),
            },
            {
              key: 'steps',
              label: t('步骤'),
              forceRender: true,
              children: (
                <Form.Item
                  name="stepsJson"
                  label={
                    effectivePlatform === 'web'
                      ? t('步骤（JSON，语义定位器：role / label / placeholder / text / testid）')
                      : effectivePlatform === 'electron'
                        ? t(
                            '步骤（JSON，Electron 复用 Web 语义定位器，支持 switchWindow / assertWindow）',
                          )
                        : t(
                            '步骤（JSON，Windows 控件树定位器：role / name / automationId / text，支持 switchWindow / assertWindow）',
                          )
                  }
                  rules={[{ required: true, message: t('请输入步骤 JSON') }]}
                >
                  <Input.TextArea rows={22} style={monoStyle} />
                </Form.Item>
              ),
            },
          ]}
        />
      </Form>
    </Drawer>
  );
}
