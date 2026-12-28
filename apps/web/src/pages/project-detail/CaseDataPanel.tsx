import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  message,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
} from 'antd';
import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n';
import { enumLabel, enumOptions, enumTagMeta } from '@/i18n/enums';
import {
  type CaseVariableDefinition,
  type DataFixtureItem,
  type DataRequirement,
  dataFixturesApi,
  dataResourcesApi,
  dataSetsApi,
  environmentsApi,
  type PreflightRequirement,
  testCasesApi,
  type VariableBinding,
  type VariableBindingType,
} from '@/services/api';
import { suggestionText } from './data-helpers';

const BUILTIN_NAMES = ['__run_id', '__run_suffix', '__iteration', '__uuid', '__timestamp'];

const REQUIREMENT_KIND_OPTIONS = [
  { value: 'entity', label: '实体' },
  { value: 'state', label: '状态' },
  { value: 'scalar', label: '标量' },
  { value: 'boundary', label: '边界' },
];

export function CaseDataPanel({
  projectId,
  caseId,
  canEdit,
  requirements,
  onRequirementsChange,
  variables,
  onVariablesChange,
  fixtureIds,
  onFixtureIdsChange,
}: {
  projectId: string;
  caseId?: string;
  canEdit: boolean;
  requirements: DataRequirement[];
  onRequirementsChange: (next: DataRequirement[]) => void;
  variables: CaseVariableDefinition[];
  onVariablesChange: (next: CaseVariableDefinition[]) => void;
  fixtureIds: string[];
  onFixtureIdsChange: (next: string[]) => void;
}) {
  const { t } = useI18n();
  const [environmentId, setEnvironmentId] = useState<string | undefined>();
  const [dataSetId, setDataSetId] = useState<string | undefined>();

  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const dataSetsQuery = useQuery({
    queryKey: ['project', projectId, 'data-sets'],
    queryFn: () => dataSetsApi.list(projectId),
  });
  const fixturesQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures', 'approved'],
    queryFn: () => dataFixturesApi.list(projectId, { status: 'approved' }),
  });
  const resourcesQuery = useQuery({
    queryKey: ['project', projectId, 'data-resources', environmentId],
    queryFn: () => dataResourcesApi.list(projectId, environmentId as string),
    enabled: Boolean(environmentId),
  });
  const readinessQuery = useQuery({
    queryKey: [
      'project',
      projectId,
      'test-cases',
      caseId,
      'data-readiness',
      environmentId,
      dataSetId,
    ],
    queryFn: () =>
      testCasesApi.dataReadiness(projectId, caseId as string, {
        ...(environmentId ? { environmentId } : {}),
        ...(dataSetId ? { dataSetId } : {}),
      }),
    enabled: Boolean(caseId && environmentId),
    retry: false,
  });

  const environments = environmentsQuery.data?.items ?? [];
  const dataSets = dataSetsQuery.data?.items ?? [];
  const approvedFixtures = fixturesQuery.data?.items ?? [];
  const resources = resourcesQuery.data?.items ?? [];

  useEffect(() => {
    if (!environmentId && environments.length > 0) {
      setEnvironmentId(environments[0].id);
    }
  }, [environmentId, environments]);

  const selectedEnvironment = environments.find((env) => env.id === environmentId);
  const selectedDataSet = dataSets.find((item) => item.id === dataSetId);
  const environmentReadOnly = selectedEnvironment?.dataPolicy?.provisioningMode === 'read_only';

  const bindingTypeOptions = enumOptions('bindingType', t);
  const generatorOptions = enumOptions('generatorKind', t);

  const updateRequirement = (index: number, patch: Partial<DataRequirement>) => {
    onRequirementsChange(
      requirements.map((item, current) => (current === index ? { ...item, ...patch } : item)),
    );
  };

  const updateVariable = (index: number, patch: Partial<CaseVariableDefinition>) => {
    onVariablesChange(
      variables.map((item, current) => (current === index ? { ...item, ...patch } : item)),
    );
  };

  const updateBinding = (index: number, binding: VariableBinding | undefined) => {
    onVariablesChange(
      variables.map((item, current) => {
        if (current !== index) return item;
        if (!binding) {
          const { binding: _removed, ...rest } = item;
          return rest;
        }
        return { ...item, binding };
      }),
    );
  };

  const changeBindingType = (index: number, type: string) => {
    const variableName = variables[index]?.name ?? '';
    if (!type) {
      updateBinding(index, undefined);
      return;
    }
    let binding: VariableBinding;
    switch (type) {
      case 'literal':
        binding = { type: 'literal', value: '' };
        break;
      case 'fixture':
        binding = { type: 'fixture', ...(variableName ? { variable: variableName } : {}) };
        break;
      case 'extraction':
        binding = { type: 'extraction', variable: variableName };
        break;
      case 'generator':
        binding = { type: 'generator', generator: 'uuid' };
        break;
      case 'builtin':
        binding = { type: 'builtin', key: variableName };
        break;
      default:
        binding = { type: type as VariableBindingType, key: variableName };
    }
    updateBinding(index, binding);
  };

  const syncVariablesFromRequirements = () => {
    const next = [...variables];
    let added = 0;
    for (const requirement of requirements) {
      const name = requirement.variable?.trim();
      if (!name) continue;
      if (next.some((item) => item.name === name)) continue;
      next.push({ name });
      added += 1;
    }
    onVariablesChange(next);
    if (added > 0) {
      message.success(t('已从数据需求补充 {count} 个变量定义', { count: added }));
    } else {
      message.info(t('数据需求中的变量均已存在'));
    }
  };

  const autoMatch = () => {
    const nextVariables = variables.map((item) => ({ ...item }));
    const ensureVariable = (name: string): CaseVariableDefinition => {
      let entry = nextVariables.find((item) => item.name === name);
      if (!entry) {
        entry = { name };
        nextVariables.push(entry);
      }
      return entry;
    };
    const envKeys = new Set(Object.keys(selectedEnvironment?.variables ?? {}));
    const datasetFields = new Set<string>();
    for (const row of selectedDataSet?.rows ?? []) {
      for (const key of Object.keys(row ?? {})) datasetFields.add(key);
    }
    const enabledResourceNames = new Set(
      resources.filter((item) => item.enabled).map((item) => item.name),
    );
    const names = [
      ...new Set([
        ...requirements.map((item) => item.variable?.trim()).filter(Boolean),
        ...variables.map((item) => item.name?.trim()).filter(Boolean),
      ]),
    ];
    const attachedFixtures = new Set(fixtureIds);
    let matched = 0;
    for (const name of names) {
      const existing = nextVariables.find((item) => item.name === name);
      if (existing?.binding) continue;
      let binding: VariableBinding | undefined;
      if (envKeys.has(name)) {
        binding = { type: 'env', key: name };
      } else if (datasetFields.has(name)) {
        binding = { type: 'dataset', key: name };
      } else if (enabledResourceNames.has(name)) {
        binding = { type: 'data_resource', key: name };
      } else {
        const fixture = approvedFixtures.find((item) => (item.provides ?? []).includes(name));
        if (fixture) {
          binding = { type: 'fixture', fixtureId: fixture.id, variable: name };
          attachedFixtures.add(fixture.id);
        } else if (BUILTIN_NAMES.includes(name)) {
          binding = { type: 'builtin', key: name };
        }
      }
      if (binding) {
        ensureVariable(name).binding = binding;
        matched += 1;
      }
    }
    onVariablesChange(nextVariables);
    if (attachedFixtures.size !== fixtureIds.length) {
      onFixtureIdsChange([...attachedFixtures]);
    }
    if (matched > 0) {
      message.success(t('已按同名自动匹配 {count} 个数据绑定', { count: matched }));
    } else {
      message.info(t('未找到可同名匹配的环境变量、数据集字段、数据资源或夹具'));
    }
  };

  const fixtureOptions = [
    ...approvedFixtures.map((fixture: DataFixtureItem) => ({
      value: fixture.id,
      label:
        (fixture.provides ?? []).length > 0
          ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
          : fixture.name,
    })),
    ...fixtureIds
      .filter((id) => !approvedFixtures.some((fixture) => fixture.id === id))
      .map((id) => ({ value: id, label: t('{id}（未批准或已归档）', { id }) })),
  ];

  const readiness = readinessQuery.data;
  const readinessMeta = readiness ? enumTagMeta('dataReadiness', readiness.readiness, t) : null;

  return (
    <div>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button
          size="small"
          disabled={!canEdit}
          onClick={() =>
            onRequirementsChange([
              ...requirements,
              { variable: '', description: '', kind: 'entity', required: true },
            ])
          }
        >
          {t('添加数据需求')}
        </Button>
        <Button size="small" disabled={!canEdit} onClick={syncVariablesFromRequirements}>
          {t('从数据需求同步变量')}
        </Button>
        <Button
          size="small"
          disabled={!canEdit}
          onClick={() => onVariablesChange([...variables, { name: '' }])}
        >
          {t('添加变量')}
        </Button>
        <Button size="small" type="primary" ghost disabled={!canEdit} onClick={autoMatch}>
          {t('同名自动匹配')}
        </Button>
        <span style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
          {t('自动匹配会按当前环境变量、所选数据集字段、数据资源与已批准夹具补齐未绑定的变量')}
        </span>
      </Space>

      <Card size="small" title={t('数据需求')} style={{ marginBottom: 12 }}>
        <Table<DataRequirement>
          rowKey={(_, index) => `requirement-${index ?? 0}`}
          size="small"
          pagination={false}
          dataSource={requirements}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('暂无数据需求')} />
            ),
          }}
          scroll={{ x: 780 }}
          columns={[
            {
              title: t('变量名'),
              width: 170,
              render: (_, record, index) => (
                <Input
                  size="small"
                  value={record.variable}
                  disabled={!canEdit}
                  placeholder="memberId"
                  onChange={(event) => updateRequirement(index, { variable: event.target.value })}
                />
              ),
            },
            {
              title: t('描述'),
              render: (_, record, index) => (
                <Input
                  size="small"
                  value={record.description ?? ''}
                  disabled={!canEdit}
                  placeholder={t('说明该变量的业务含义与约束')}
                  onChange={(event) =>
                    updateRequirement(index, { description: event.target.value })
                  }
                />
              ),
            },
            {
              title: t('类型'),
              width: 120,
              render: (_, record, index) => (
                <Select
                  size="small"
                  allowClear
                  style={{ width: '100%' }}
                  value={record.kind}
                  disabled={!canEdit}
                  onChange={(value) => updateRequirement(index, { kind: value })}
                  options={REQUIREMENT_KIND_OPTIONS.map((item) => ({
                    value: item.value,
                    label: t(item.label),
                  }))}
                />
              ),
            },
            {
              title: t('必填'),
              width: 70,
              render: (_, record, index) => (
                <Switch
                  size="small"
                  checked={record.required !== false}
                  disabled={!canEdit}
                  onChange={(checked) => updateRequirement(index, { required: checked })}
                />
              ),
            },
            {
              title: t('操作'),
              width: 70,
              render: (_, __, index) => (
                <Button
                  type="link"
                  danger
                  size="small"
                  disabled={!canEdit}
                  onClick={() =>
                    onRequirementsChange(requirements.filter((_, current) => current !== index))
                  }
                >
                  {t('删除')}
                </Button>
              ),
            },
          ]}
        />
      </Card>

      <Card size="small" title={t('变量与数据绑定')} style={{ marginBottom: 12 }}>
        <Table<CaseVariableDefinition>
          rowKey={(_, index) => `variable-${index ?? 0}`}
          size="small"
          pagination={false}
          dataSource={variables}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('暂无变量定义')} />
            ),
          }}
          scroll={{ x: 860 }}
          columns={[
            {
              title: t('变量名'),
              width: 160,
              render: (_, record, index) => (
                <Input
                  size="small"
                  value={record.name}
                  disabled={!canEdit}
                  placeholder="memberId"
                  onChange={(event) => updateVariable(index, { name: event.target.value })}
                />
              ),
            },
            {
              title: t('绑定类型'),
              width: 150,
              render: (_, record, index) => (
                <Select
                  size="small"
                  allowClear
                  style={{ width: '100%' }}
                  placeholder={t('未绑定')}
                  value={record.binding?.type}
                  disabled={!canEdit}
                  onChange={(value) => changeBindingType(index, value ?? '')}
                  options={bindingTypeOptions}
                />
              ),
            },
            {
              title: t('绑定配置'),
              render: (_, record, index) => {
                const binding = record.binding;
                if (!binding) {
                  return (
                    <span style={{ color: 'var(--tm-text-tertiary)' }}>
                      {record.example ? `${t('示例值')}: ${record.example}` : t('未配置绑定')}
                    </span>
                  );
                }
                if (binding.type === 'literal') {
                  return (
                    <Input
                      size="small"
                      value={binding.value ?? ''}
                      disabled={!canEdit}
                      placeholder={t('字面量值')}
                      onChange={(event) =>
                        updateBinding(index, { ...binding, value: event.target.value })
                      }
                    />
                  );
                }
                if (binding.type === 'fixture') {
                  return (
                    <Space size={4} wrap>
                      <Select
                        size="small"
                        allowClear
                        style={{ width: 240 }}
                        placeholder={t('选择已批准夹具')}
                        value={binding.fixtureId}
                        disabled={!canEdit}
                        loading={fixturesQuery.isLoading}
                        options={fixtureOptions}
                        onChange={(value) =>
                          updateBinding(index, {
                            ...binding,
                            fixtureId: value,
                            ...(record.name ? { variable: binding.variable ?? record.name } : {}),
                          })
                        }
                      />
                      <Input
                        size="small"
                        style={{ width: 130 }}
                        value={binding.variable ?? ''}
                        disabled={!canEdit}
                        placeholder={t('提供变量名')}
                        onChange={(event) =>
                          updateBinding(index, { ...binding, variable: event.target.value })
                        }
                      />
                    </Space>
                  );
                }
                if (binding.type === 'generator') {
                  return (
                    <Select
                      size="small"
                      style={{ width: 220 }}
                      value={binding.generator ?? 'uuid'}
                      disabled={!canEdit}
                      options={generatorOptions}
                      onChange={(value) => updateBinding(index, { ...binding, generator: value })}
                    />
                  );
                }
                if (binding.type === 'builtin') {
                  return (
                    <Select
                      size="small"
                      style={{ width: 200 }}
                      value={binding.generator ?? binding.key ?? ''}
                      disabled={!canEdit}
                      options={BUILTIN_NAMES.map((name) => ({ value: name, label: name }))}
                      onChange={(value) => updateBinding(index, { ...binding, key: value })}
                    />
                  );
                }
                if (binding.type === 'extraction') {
                  return (
                    <Input
                      size="small"
                      value={binding.variable ?? ''}
                      disabled={!canEdit}
                      placeholder={t('前置提取变量名')}
                      onChange={(event) =>
                        updateBinding(index, { ...binding, variable: event.target.value })
                      }
                    />
                  );
                }
                return (
                  <Input
                    size="small"
                    value={binding.key ?? ''}
                    disabled={!canEdit}
                    placeholder={
                      binding.type === 'env'
                        ? t('环境变量名')
                        : binding.type === 'dataset'
                          ? t('数据集字段名')
                          : t('数据资源名')
                    }
                    onChange={(event) =>
                      updateBinding(index, { ...binding, key: event.target.value })
                    }
                  />
                );
              },
            },
            {
              title: t('操作'),
              width: 70,
              render: (_, __, index) => (
                <Button
                  type="link"
                  danger
                  size="small"
                  disabled={!canEdit}
                  onClick={() =>
                    onVariablesChange(variables.filter((_, current) => current !== index))
                  }
                >
                  {t('删除')}
                </Button>
              ),
            },
          ]}
        />
      </Card>

      <Card size="small" title={t('前置造数夹具')} style={{ marginBottom: 12 }}>
        <Select
          mode="multiple"
          allowClear
          style={{ width: '100%' }}
          disabled={!canEdit}
          loading={fixturesQuery.isLoading}
          placeholder={t('选择已批准的数据夹具（随用例执行 Setup / Teardown）')}
          value={fixtureIds}
          onChange={(value) => onFixtureIdsChange(value)}
          options={fixtureOptions}
        />
        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          {t('仅已批准夹具可绑定；只读环境禁止执行造数夹具，绑定后相关用例会被阻塞。')}
        </div>
      </Card>

      <Card
        size="small"
        title={t('数据就绪检查')}
        extra={
          <Button
            size="small"
            loading={readinessQuery.isFetching}
            disabled={!caseId || !environmentId}
            onClick={() => void readinessQuery.refetch()}
          >
            {t('刷新就绪状态')}
          </Button>
        }
      >
        <Space wrap size={12} style={{ marginBottom: 12 }}>
          <div>
            <div style={{ marginBottom: 4, fontSize: 12 }}>{t('检查环境')}</div>
            <Select
              style={{ width: 240 }}
              value={environmentId}
              onChange={(value) => setEnvironmentId(value)}
              placeholder={t('选择环境')}
              options={environments.map((env) => ({
                value: env.id,
                label: `${env.name}${env.dataPolicy?.provisioningMode === 'read_only' ? t('（只读）') : ''}`,
              }))}
            />
          </div>
          <div>
            <div style={{ marginBottom: 4, fontSize: 12 }}>{t('检查数据集（可选）')}</div>
            <Select
              allowClear
              style={{ width: 260 }}
              value={dataSetId}
              onChange={(value) => setDataSetId(value)}
              placeholder={t('选择数据集')}
              options={dataSets.map((item) => ({
                value: item.id,
                label: `${item.name}（${item.rows?.length ?? 0} ${t('行')}）`,
              }))}
            />
          </div>
          {environmentReadOnly && <Tag color="orange">{t('当前环境为只读模式')}</Tag>}
        </Space>

        {!caseId ? (
          <Alert
            type="info"
            showIcon
            message={t('保存用例后可检查数据就绪状态并提出绑定建议')}
            description={t(
              '编辑数据需求、变量绑定与夹具后可先保存；保存后系统会按当前环境与数据集评估每个变量的就绪情况。',
            )}
          />
        ) : !environmentId ? (
          <Alert
            type="warning"
            showIcon
            message={t('暂无可检查的环境，请先在「环境与密钥」中创建环境')}
          />
        ) : readinessQuery.isLoading ? (
          <div style={{ padding: 12 }}>
            <Spin size="small" />
          </div>
        ) : readinessQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('获取数据就绪状态失败')}
            description={(readinessQuery.error as Error).message}
          />
        ) : readiness ? (
          <div>
            <Space wrap size={6} style={{ marginBottom: 8 }}>
              <span>{t('整体状态')}:</span>
              {readinessMeta && <Tag color={readinessMeta.color}>{readinessMeta.label}</Tag>}
              {readiness.environmentPolicy === 'read_only' && (
                <Tag color="orange">{t('只读环境（禁止执行造数夹具）')}</Tag>
              )}
              {readiness.warnings.map((warning) => (
                <Tag key={warning} color="orange">
                  {warning}
                </Tag>
              ))}
            </Space>
            <Table<PreflightRequirement>
              rowKey="variable"
              size="small"
              pagination={false}
              dataSource={readiness.requirements}
              locale={{ emptyText: t('该用例没有数据依赖') }}
              scroll={{ x: 760 }}
              columns={[
                {
                  title: t('变量'),
                  dataIndex: 'variable',
                  width: 140,
                  render: (value: string, record) => (
                    <div>
                      <Tag color="geekblue">{value}</Tag>
                      {record.required === false && <Tag>{t('可选')}</Tag>}
                    </div>
                  ),
                },
                {
                  title: t('来源'),
                  width: 160,
                  render: (_, record) =>
                    record.provider?.type ? (
                      <Tag>
                        {enumLabel('bindingType', record.provider.type, t)}
                        {record.provider.key ? `: ${record.provider.key}` : ''}
                      </Tag>
                    ) : (
                      '-'
                    ),
                },
                {
                  title: t('状态'),
                  dataIndex: 'status',
                  width: 120,
                  render: (value: string) => {
                    const meta = enumTagMeta('requirementStatus', value, t);
                    return <Tag color={meta.color}>{meta.label}</Tag>;
                  },
                },
                {
                  title: t('说明与建议'),
                  render: (_, record) => (
                    <Space direction="vertical" size={2}>
                      {record.code && (
                        <Tag color={record.status === 'resolved_static' ? 'green' : 'orange'}>
                          {enumLabel('blockedReason', record.code, t)}
                        </Tag>
                      )}
                      {record.message && <span style={{ fontSize: 12 }}>{record.message}</span>}
                      {record.description && (
                        <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                          {record.description}
                        </span>
                      )}
                      {(record.suggestions ?? []).length > 0 && (
                        <Space wrap size={4}>
                          {(record.suggestions ?? []).map((suggestion) => (
                            <Tag
                              key={[
                                suggestion.action,
                                suggestion.key ?? '',
                                suggestion.resourceName ?? '',
                                suggestion.fixtureId ?? '',
                                suggestion.datasetId ?? '',
                                suggestion.label,
                              ].join('|')}
                              color="blue"
                            >
                              {suggestionText(suggestion, t)}
                            </Tag>
                          ))}
                        </Space>
                      )}
                    </Space>
                  ),
                },
              ]}
            />
          </div>
        ) : null}
      </Card>
    </div>
  );
}
