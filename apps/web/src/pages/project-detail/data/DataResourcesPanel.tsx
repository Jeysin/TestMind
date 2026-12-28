import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import { useEffect, useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { enumOptions, enumTagMeta } from '@/i18n/enums';
import {
  type DataResourceInput,
  type DataResourceItem,
  type DataResourcePreview,
  type DataResourceTemplateItem,
  type DataResourceType,
  dataResourcesApi,
  dataSourcesApi,
  environmentsApi,
} from '@/services/api';
import { JSON_TEXT_STYLE, parseJsonText } from '../data-helpers';

interface ResourceFormValues {
  name: string;
  description?: string;
  type: DataResourceType;
  templateId?: string;
  value?: string;
  generatorKind?: string;
  sourceId?: string;
  query?: string;
  paramsText?: string;
  valuePath?: string;
  column?: string;
  method?: string;
  path?: string;
  headersText?: string;
  queryText?: string;
  bodyText?: string;
  sensitive?: boolean;
  cacheTtlSeconds?: number;
  enabled?: boolean;
  validationNonEmpty?: boolean;
  validationType?: 'string' | 'number';
  validationRegex?: string;
  validationMaxLength?: number;
}

interface TemplateFormValues {
  key: string;
  type: DataResourceType;
  description?: string;
  sensitive?: boolean;
}

export function DataResourcesPanel({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [environmentId, setEnvironmentId] = useState<string | undefined>();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DataResourceItem | null>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<DataResourceTemplateItem | null>(null);
  const [preview, setPreview] = useState<{
    resource: DataResourceItem;
    result: DataResourcePreview;
  } | null>(null);
  const [resourceForm] = Form.useForm<ResourceFormValues>();
  const [templateForm] = Form.useForm<TemplateFormValues>();
  const resourceType = Form.useWatch('type', resourceForm);

  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const environments = environmentsQuery.data?.items ?? [];

  useEffect(() => {
    if (!environmentId && environments.length > 0) {
      setEnvironmentId(environments[0].id);
    }
  }, [environmentId, environments]);

  const resourcesQuery = useQuery({
    queryKey: ['project', projectId, 'data-resources', environmentId],
    queryFn: () => dataResourcesApi.list(projectId, environmentId as string),
    enabled: Boolean(environmentId),
  });
  const templatesQuery = useQuery({
    queryKey: ['project', projectId, 'data-resource-templates'],
    queryFn: () => dataResourcesApi.listTemplates(projectId),
  });
  const sourcesQuery = useQuery({
    queryKey: ['project', projectId, 'data-sources'],
    queryFn: () => dataSourcesApi.list(projectId),
    enabled: canEdit,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-resources'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-resource-templates'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-dashboard'] });
  };

  const saveMutation = useMutation({
    mutationFn: (values: ResourceFormValues) => {
      if (!environmentId) throw new Error(t('请先选择环境'));
      const validation: Record<string, unknown> = {};
      if (values.validationNonEmpty) validation.nonEmpty = true;
      if (values.validationType) validation.type = values.validationType;
      if (values.validationRegex?.trim()) validation.regex = values.validationRegex.trim();
      if (values.validationMaxLength) validation.maxLength = values.validationMaxLength;

      const base: DataResourceInput = {
        name: values.name.trim(),
        description: values.description ?? '',
        type: values.type,
        ...(values.templateId ? { templateId: values.templateId } : { templateId: null }),
        sensitive: values.sensitive === true,
        cacheTtlSeconds: values.cacheTtlSeconds ?? 0,
        enabled: values.enabled !== false,
        ...(Object.keys(validation).length > 0 ? { validation } : {}),
      };
      let body: DataResourceInput = base;
      if (values.type === 'static') {
        if (!editing && !values.value?.trim()) {
          throw new Error(t('静态数据资源必须提供值'));
        }
        body = { ...base, ...(values.value?.trim() ? { value: values.value } : {}) };
      } else if (values.type === 'generator') {
        body = { ...base, config: { kind: values.generatorKind ?? 'uuid' } };
      } else if (values.type === 'sql') {
        const params = parseJsonText<Record<string, string>>(
          values.paramsText,
          {},
          t('参数必须是 JSON 对象'),
        );
        const sourceId = values.sourceId ?? '';
        if (!sourceId) throw new Error(t('SQL 数据资源必须选择数据源'));
        if (!values.query?.trim()) throw new Error(t('请输入只读 SQL 查询语句'));
        body = {
          ...base,
          sourceId,
          config: {
            sourceId,
            query: values.query,
            ...(Object.keys(params).length > 0 ? { params } : {}),
            ...(values.valuePath?.trim() ? { valuePath: values.valuePath.trim() } : {}),
            ...(values.column?.trim() ? { column: values.column.trim() } : {}),
          },
        };
      } else if (values.type === 'http') {
        if (!values.path?.trim()) throw new Error(t('请输入相对环境的请求路径'));
        const headers = parseJsonText<Record<string, string>>(
          values.headersText,
          {},
          t('请求头必须是 JSON 对象'),
        );
        const query = parseJsonText<Record<string, string>>(
          values.queryText,
          {},
          t('查询参数必须是 JSON 对象'),
        );
        const bodyData = parseJsonText<unknown>(
          values.bodyText,
          undefined,
          t('请求体必须是合法 JSON'),
        );
        body = {
          ...base,
          config: {
            method: values.method ?? 'GET',
            path: values.path.trim(),
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            ...(Object.keys(query).length > 0 ? { query } : {}),
            ...(bodyData !== undefined ? { body: bodyData } : {}),
            ...(values.valuePath?.trim() ? { valuePath: values.valuePath.trim() } : {}),
          },
        };
      }
      return editing
        ? dataResourcesApi.update(projectId, environmentId, editing.id, body)
        : dataResourcesApi.create(projectId, environmentId, body);
    },
    onSuccess: () => {
      message.success(editing ? t('数据资源已更新') : t('数据资源已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (resourceId: string) =>
      dataResourcesApi.remove(projectId, environmentId as string, resourceId),
    onSuccess: () => {
      message.success(t('数据资源已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const previewMutation = useMutation({
    mutationFn: (resource: DataResourceItem) =>
      dataResourcesApi
        .preview(projectId, environmentId as string, resource.id)
        .then((result) => ({ resource, result })),
    onSuccess: (data) => {
      setPreview(data);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const templateSaveMutation = useMutation({
    mutationFn: (values: TemplateFormValues) => {
      if (editingTemplate) {
        return dataResourcesApi.updateTemplate(projectId, editingTemplate.id, {
          description: values.description ?? '',
          type: values.type,
          sensitive: values.sensitive === true,
        });
      }
      return dataResourcesApi.createTemplate(projectId, {
        key: values.key.trim(),
        description: values.description ?? '',
        type: values.type,
        sensitive: values.sensitive === true,
      });
    },
    onSuccess: () => {
      message.success(editingTemplate ? t('资源模板已更新') : t('资源模板已创建'));
      setTemplateModalOpen(false);
      setEditingTemplate(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const templateDeleteMutation = useMutation({
    mutationFn: (templateId: string) => dataResourcesApi.removeTemplate(projectId, templateId),
    onSuccess: () => {
      message.success(t('资源模板已删除'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openCreate = () => {
    setEditing(null);
    resourceForm.resetFields();
    resourceForm.setFieldsValue({
      type: 'static',
      value: '',
      generatorKind: 'uuid',
      method: 'GET',
      sensitive: false,
      enabled: true,
      cacheTtlSeconds: 0,
      validationNonEmpty: false,
      validationType: 'string',
    });
    setModalOpen(true);
  };

  const openEdit = (record: DataResourceItem) => {
    setEditing(record);
    const config = record.config ?? {};
    resourceForm.resetFields();
    resourceForm.setFieldsValue({
      name: record.name,
      description: record.description,
      type: (record.type as DataResourceType) ?? 'static',
      templateId: record.templateId ?? undefined,
      value: '',
      generatorKind: typeof config.kind === 'string' ? config.kind : 'uuid',
      sourceId:
        typeof config.sourceId === 'string' ? config.sourceId : (record.sourceId ?? undefined),
      query: typeof config.query === 'string' ? config.query : '',
      paramsText:
        config.params && typeof config.params === 'object'
          ? JSON.stringify(config.params, null, 2)
          : '',
      valuePath: typeof config.valuePath === 'string' ? config.valuePath : '',
      column: typeof config.column === 'string' ? config.column : '',
      method: typeof config.method === 'string' ? config.method : 'GET',
      path: typeof config.path === 'string' ? config.path : '',
      headersText:
        config.headers && typeof config.headers === 'object'
          ? JSON.stringify(config.headers, null, 2)
          : '',
      queryText:
        config.query && typeof config.query === 'object' && !Array.isArray(config.query)
          ? JSON.stringify(config.query, null, 2)
          : '',
      bodyText: config.body !== undefined ? JSON.stringify(config.body, null, 2) : '',
      sensitive: record.sensitive,
      cacheTtlSeconds: record.cacheTtlSeconds,
      enabled: record.enabled,
      validationNonEmpty: Boolean(record.validation?.nonEmpty),
      validationType: record.validation?.type,
      validationRegex: record.validation?.regex ?? '',
      validationMaxLength: record.validation?.maxLength,
    });
    setModalOpen(true);
  };

  const openCreateTemplate = () => {
    setEditingTemplate(null);
    templateForm.resetFields();
    templateForm.setFieldsValue({ type: 'static', sensitive: false });
    setTemplateModalOpen(true);
  };

  const openEditTemplate = (record: DataResourceTemplateItem) => {
    setEditingTemplate(record);
    templateForm.setFieldsValue({
      key: record.key,
      type: (record.type as DataResourceType) ?? 'static',
      description: record.description,
      sensitive: record.sensitive,
    });
    setTemplateModalOpen(true);
  };

  const environmentsById = new Map(environments.map((env) => [env.id, env]));
  const templates = templatesQuery.data?.items ?? [];
  const templateKeyById = new Map(templates.map((item) => [item.id, item.key]));
  const resources = resourcesQuery.data?.items ?? [];
  const typeOptions = enumOptions('dataResourceType', t);
  const generatorOptions = enumOptions('generatorKind', t);
  const selectedEnvironment = environmentId ? environmentsById.get(environmentId) : undefined;
  const selectedEnvReadOnly = selectedEnvironment?.dataPolicy?.provisioningMode === 'read_only';

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <span>{t('环境')}:</span>
        <Select
          style={{ width: 260 }}
          value={environmentId}
          onChange={setEnvironmentId}
          loading={environmentsQuery.isLoading}
          placeholder={t('选择环境')}
          options={environments.map((env) => ({
            value: env.id,
            label: `${env.name}${env.dataPolicy?.provisioningMode === 'read_only' ? t('（只读）') : ''}`,
          }))}
        />
        <Button type="primary" disabled={!canEdit || !environmentId} onClick={openCreate}>
          {t('新建数据资源')}
        </Button>
        <Button onClick={() => refresh()}>{t('刷新')}</Button>
        {selectedEnvReadOnly && (
          <Tag color="orange">{t('只读环境：资源可读取但不允许造数夹具')}</Tag>
        )}
      </Space>

      {environments.length === 0 && !environmentsQuery.isLoading && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('暂无可选环境，请先在「环境与密钥」中创建环境')}
        />
      )}

      <Table<DataResourceItem>
        rowKey="id"
        loading={resourcesQuery.isLoading}
        dataSource={resources}
        pagination={false}
        scroll={{ x: 1300 }}
        columns={[
          {
            title: t('名称 / 模板'),
            width: 220,
            render: (_, record) => (
              <div>
                <div style={{ fontWeight: 500 }}>{record.name}</div>
                {record.templateId && templateKeyById.get(record.templateId) && (
                  <Tag color="geekblue">
                    {t('模板：{key}', { key: templateKeyById.get(record.templateId) })}
                  </Tag>
                )}
              </div>
            ),
          },
          {
            title: t('类型'),
            dataIndex: 'type',
            width: 120,
            render: (value: string) => {
              const meta = enumTagMeta('dataResourceType', value, t);
              return <Tag color="blue">{meta.label}</Tag>;
            },
          },
          {
            title: t('状态'),
            dataIndex: 'lastStatus',
            width: 110,
            render: (value: string) => {
              const meta = enumTagMeta('resourceStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('启用'),
            dataIndex: 'enabled',
            width: 80,
            render: (value: boolean) => (
              <Tag color={value ? 'green' : 'default'}>{value ? t('启用') : t('停用')}</Tag>
            ),
          },
          {
            title: t('描述'),
            dataIndex: 'description',
            width: 220,
            ellipsis: true,
            render: (value: string) => value || '-',
          },
          {
            title: t('缓存 TTL'),
            dataIndex: 'cacheTtlSeconds',
            width: 100,
            render: (value: number) => `${value ?? 0}s`,
          },
          {
            title: t('最近检测'),
            width: 200,
            render: (_, record) => (
              <div style={{ fontSize: 12 }}>
                <div>{record.lastCheckedAt ? formatDateTime(record.lastCheckedAt) : '-'}</div>
                {record.lastError && (
                  <div style={{ color: '#cf1322', wordBreak: 'break-all' }}>{record.lastError}</div>
                )}
              </div>
            ),
          },
          {
            title: t('操作'),
            width: 210,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button
                  type="link"
                  size="small"
                  loading={previewMutation.isPending && previewMutation.variables?.id === record.id}
                  disabled={!canEdit || !environmentId}
                  onClick={() => previewMutation.mutate(record)}
                >
                  {t('预览')}
                </Button>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  {t('编辑')}
                </Button>
                {canEdit && (
                  <Popconfirm
                    title={t('确定删除该数据资源？')}
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small">
                      {t('删除')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Card
        size="small"
        style={{ marginTop: 20 }}
        title={t('资源模板（多环境同名映射）')}
        extra={
          <Button size="small" disabled={!canEdit} onClick={openCreateTemplate}>
            {t('新建模板')}
          </Button>
        }
      >
        <Table<DataResourceTemplateItem>
          rowKey="id"
          size="small"
          loading={templatesQuery.isLoading}
          dataSource={templates}
          pagination={false}
          scroll={{ x: 900 }}
          columns={[
            { title: t('模板 Key'), dataIndex: 'key', width: 180 },
            {
              title: t('类型'),
              dataIndex: 'type',
              width: 110,
              render: (value: string) => enumTagMeta('dataResourceType', value, t).label,
            },
            { title: t('描述'), dataIndex: 'description', ellipsis: true },
            {
              title: t('敏感'),
              dataIndex: 'sensitive',
              width: 80,
              render: (value: boolean) =>
                value ? <Tag color="orange">{t('敏感')}</Tag> : <Tag>{t('普通')}</Tag>,
            },
            {
              title: t('环境映射'),
              width: 320,
              render: (_, record) =>
                record.bindings.length === 0 ? (
                  <span style={{ color: 'var(--tm-text-tertiary)' }}>{t('暂无绑定资源')}</span>
                ) : (
                  <Space wrap size={4}>
                    {record.bindings.map((binding) => (
                      <Tag key={`${binding.environmentId}-${binding.resourceId}`} color="geekblue">
                        {`${environmentsById.get(binding.environmentId)?.name ?? binding.environmentId.slice(0, 6)} / ${binding.name}`}
                      </Tag>
                    ))}
                  </Space>
                ),
            },
            {
              title: t('操作'),
              width: 130,
              render: (_, record) => (
                <Space size={0}>
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => openEditTemplate(record)}
                  >
                    {t('编辑')}
                  </Button>
                  {canEdit && (
                    <Popconfirm
                      title={t('确定删除该资源模板？')}
                      onConfirm={() => templateDeleteMutation.mutate(record.id)}
                    >
                      <Button type="link" danger size="small">
                        {t('删除')}
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={editing ? t('编辑数据资源') : t('新建数据资源')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => resourceForm.submit()}
        confirmLoading={saveMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={resourceForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Space size={16} wrap style={{ width: '100%' }}>
            <Form.Item
              label={t('名称（变量名）')}
              name="name"
              rules={[{ required: true, message: t('请输入名称') }]}
              tooltip={t('数据资源名称需符合变量命名规则，用例中可通过名称引用')}
            >
              <Input style={{ width: 280 }} maxLength={150} placeholder="memberId" />
            </Form.Item>
            <Form.Item label={t('类型')} name="type" rules={[{ required: true }]}>
              <Select style={{ width: 180 }} options={typeOptions} />
            </Form.Item>
            <Form.Item label={t('资源模板（可选）')} name="templateId">
              <Select
                allowClear
                style={{ width: 220 }}
                placeholder={t('选择模板')}
                options={templates.map((item) => ({ value: item.id, label: item.key }))}
              />
            </Form.Item>
          </Space>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>

          {resourceType === 'static' && (
            <Form.Item
              label={editing ? t('新值（留空则保持原值）') : t('静态值')}
              name="value"
              rules={editing ? [] : [{ required: true, message: t('请输入静态值') }]}
            >
              <Input.TextArea rows={3} maxLength={10000} />
            </Form.Item>
          )}
          {resourceType === 'generator' && (
            <Form.Item label={t('生成器类型')} name="generatorKind">
              <Select style={{ width: 240 }} options={generatorOptions} />
            </Form.Item>
          )}
          {resourceType === 'sql' && (
            <>
              <Form.Item
                label={t('数据源')}
                name="sourceId"
                rules={[{ required: true, message: t('请选择数据源') }]}
              >
                <Select
                  style={{ width: 320 }}
                  options={(sourcesQuery.data?.items ?? []).map((item) => ({
                    value: item.id,
                    label: `${item.name} (${item.type})`,
                  }))}
                />
              </Form.Item>
              <Form.Item
                label={t('只读 SQL 查询（返回单值）')}
                name="query"
                rules={[{ required: true, message: t('请输入 SQL 查询') }]}
              >
                <Input.TextArea
                  rows={4}
                  style={JSON_TEXT_STYLE}
                  placeholder="SELECT id FROM members LIMIT 1"
                />
              </Form.Item>
              <Space size={16} wrap style={{ width: '100%' }}>
                <Form.Item label={t('结果取值路径（可选）')} name="valuePath">
                  <Input style={{ width: 220 }} placeholder="$.id" />
                </Form.Item>
                <Form.Item label={t('取值列名（可选）')} name="column">
                  <Input style={{ width: 180 }} placeholder="id" />
                </Form.Item>
              </Space>
              <Form.Item
                label={t('命名参数（JSON 对象，如 {"id":"{{memberId}}"}）')}
                name="paramsText"
              >
                <Input.TextArea rows={3} style={JSON_TEXT_STYLE} />
              </Form.Item>
            </>
          )}
          {resourceType === 'http' && (
            <>
              <Space size={16} wrap style={{ width: '100%' }}>
                <Form.Item label={t('方法')} name="method">
                  <Select
                    style={{ width: 120 }}
                    options={['GET', 'POST', 'HEAD'].map((value) => ({ value, label: value }))}
                  />
                </Form.Item>
                <Form.Item
                  label={t('相对路径（基于环境 baseUrl）')}
                  name="path"
                  rules={[{ required: true, message: t('请输入请求路径') }]}
                >
                  <Input style={{ width: 380 }} placeholder="/api/members/{{memberId}}" />
                </Form.Item>
                <Form.Item label={t('结果取值路径（可选）')} name="valuePath">
                  <Input style={{ width: 180 }} placeholder="$.data.id" />
                </Form.Item>
              </Space>
              <Form.Item label={t('请求头（JSON 对象）')} name="headersText">
                <Input.TextArea rows={2} style={JSON_TEXT_STYLE} />
              </Form.Item>
              <Form.Item label={t('查询参数（JSON 对象）')} name="queryText">
                <Input.TextArea rows={2} style={JSON_TEXT_STYLE} />
              </Form.Item>
              <Form.Item label={t('请求体（JSON）')} name="bodyText">
                <Input.TextArea rows={3} style={JSON_TEXT_STYLE} />
              </Form.Item>
            </>
          )}

          <Space size={16} wrap style={{ width: '100%' }}>
            <Form.Item label={t('缓存 TTL（秒）')} name="cacheTtlSeconds">
              <InputNumber style={{ width: 140 }} min={0} max={86400} />
            </Form.Item>
            <Form.Item label={t('敏感值（脱敏展示）')} name="sensitive" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label={t('启用')} name="enabled" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <Card size="small" title={t('值校验（可选）')} style={{ marginBottom: 12 }}>
            <Space size={16} wrap>
              <Form.Item
                label={t('非空')}
                name="validationNonEmpty"
                valuePropName="checked"
                style={{ marginBottom: 0 }}
              >
                <Switch />
              </Form.Item>
              <Form.Item label={t('类型')} name="validationType" style={{ marginBottom: 0 }}>
                <Select
                  allowClear
                  style={{ width: 120 }}
                  options={[
                    { value: 'string', label: 'string' },
                    { value: 'number', label: 'number' },
                  ]}
                />
              </Form.Item>
              <Form.Item
                label={t('最大长度')}
                name="validationMaxLength"
                style={{ marginBottom: 0 }}
              >
                <InputNumber style={{ width: 120 }} min={1} max={100000} />
              </Form.Item>
              <Form.Item label={t('正则表达式')} name="validationRegex" style={{ marginBottom: 0 }}>
                <Input style={{ width: 220 }} placeholder="^[0-9]+$" />
              </Form.Item>
            </Space>
          </Card>
        </Form>
      </Modal>

      <Modal
        title={editingTemplate ? t('编辑资源模板') : t('新建资源模板')}
        open={templateModalOpen}
        onCancel={() => setTemplateModalOpen(false)}
        onOk={() => templateForm.submit()}
        confirmLoading={templateSaveMutation.isPending}
        width={560}
        destroyOnHidden
      >
        <Form
          form={templateForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => templateSaveMutation.mutate(values)}
        >
          <Form.Item
            label={t('模板 Key')}
            name="key"
            rules={[{ required: true, message: t('请输入模板 Key') }]}
          >
            <Input maxLength={150} disabled={Boolean(editingTemplate)} placeholder="memberId" />
          </Form.Item>
          <Form.Item label={t('类型')} name="type" rules={[{ required: true }]}>
            <Select options={typeOptions} />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>
          <Form.Item label={t('敏感值（脱敏展示）')} name="sensitive" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('数据资源预览 — {name}', { name: preview?.resource.name ?? '' })}
        open={Boolean(preview)}
        onCancel={() => setPreview(null)}
        footer={<Button onClick={() => setPreview(null)}>{t('关闭')}</Button>}
        destroyOnHidden
      >
        {preview && (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {preview.result.status === 'ok' ? (
              <Alert
                type="success"
                showIcon
                message={t('解析成功（耗时 {ms}ms）', { ms: preview.result.durationMs })}
                description={
                  <div>
                    <Tag color={preview.result.sensitive ? 'orange' : 'green'}>
                      {preview.result.sensitive ? t('敏感值（已脱敏）') : t('解析值')}
                    </Tag>
                    <span style={{ wordBreak: 'break-all' }}>
                      {preview.result.valueMasked ?? ''}
                    </span>
                  </div>
                }
              />
            ) : (
              <Alert
                type="error"
                showIcon
                message={t('解析失败')}
                description={
                  <div>
                    {preview.result.code && <Tag color="red">{preview.result.code}</Tag>}
                    <span>{preview.result.message}</span>
                  </div>
                }
              />
            )}
            <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
              {t('预览结果会按敏感配置脱敏，不会输出密钥与凭证。')}
            </div>
          </Space>
        )}
      </Modal>
    </div>
  );
}
