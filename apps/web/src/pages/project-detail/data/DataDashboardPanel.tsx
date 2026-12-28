import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Card, Col, Empty, Row, Space, Statistic, Table, Tag } from 'antd';
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel, enumTagMeta } from '@/i18n/enums';
import { type DataDashboard, dataDashboardApi } from '@/services/api';

export function DataDashboardPanel({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const dashboardQuery = useQuery({
    queryKey: ['project', projectId, 'data-dashboard'],
    queryFn: () => dataDashboardApi.get(projectId),
    refetchInterval: 30_000,
  });

  const data: DataDashboard | undefined = dashboardQuery.data;

  if (dashboardQuery.isLoading || !data) {
    return (
      <Card loading={dashboardQuery.isLoading}>
        {dashboardQuery.isError && (
          <Alert type="error" showIcon message={(dashboardQuery.error as Error).message} />
        )}
      </Card>
    );
  }

  const blockedReasons = Object.entries(data.readiness.blockedReasonDistribution ?? {});
  const fixtureRunStats = Object.entries(data.fixtureRuns.byPhaseAndStatus ?? {});
  const cleanupStats = Object.entries(data.cleanup.byStatus ?? {});
  const seedStats = Object.entries(data.seeds.byStatus ?? {});
  const fixtureStatusStats = Object.entries(data.fixtureStatus ?? {});
  const resourceEnvStats = Object.entries(data.resources.byEnvironment ?? {});

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button onClick={() => void dashboardQuery.refetch()}>{t('刷新')}</Button>
        {data.generatedAt && (
          <span style={{ color: 'var(--tm-text-tertiary)', fontSize: 12 }}>
            {t('生成时间：{time}', { time: formatDateTime(data.generatedAt) })}
          </span>
        )}
      </Space>

      {data.alerts.length > 0 && (
        <Space direction="vertical" size={8} style={{ width: '100%', marginBottom: 16 }}>
          {data.alerts.map((alert) => (
            <Alert
              key={`${alert.type}-${alert.id}`}
              type={alert.severity === 'high' ? 'error' : 'warning'}
              showIcon
              message={
                <Space wrap size={6}>
                  <Tag color={alert.severity === 'high' ? 'red' : 'orange'}>
                    {alert.severity === 'high' ? t('高优先级') : t('需关注')}
                  </Tag>
                  <span>{alert.name}</span>
                  {alert.environmentName && <Tag>{alert.environmentName}</Tag>}
                </Space>
              }
              description={
                <div>
                  <div>{alert.message}</div>
                  {alert.at && (
                    <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                      {formatDateTime(alert.at)}
                    </div>
                  )}
                </div>
              }
            />
          ))}
        </Space>
      )}

      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={8} md={6} lg={4}>
          <Card size="small">
            <Statistic title={t('最近结果数')} value={data.readiness.recentResults} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={6} lg={4}>
          <Card size="small">
            <Statistic title={t('就绪通过')} value={data.readiness.readyPassed} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={6} lg={4}>
          <Card size="small">
            <Statistic title={t('失败 / 错误')} value={data.readiness.failed} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={6} lg={4}>
          <Card size="small">
            <Statistic
              title={t('阻塞')}
              value={data.readiness.blocked}
              valueStyle={{ color: data.readiness.blocked > 0 ? '#d46b08' : undefined }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={6} lg={4}>
          <Card size="small">
            <Statistic
              title={t('阻塞率')}
              value={Math.round((data.readiness.blockedRate ?? 0) * 100)}
              suffix="%"
            />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={6} lg={4}>
          <Card size="small">
            <Statistic
              title={t('数据资产（数据集 / 夹具 / 资源）')}
              value={`${data.assets.datasets} / ${data.assets.fixtures} / ${data.assets.resources}`}
            />
          </Card>
        </Col>
      </Row>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('阻塞原因分布')} style={{ height: '100%' }}>
            {blockedReasons.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('暂无阻塞结果')} />
            ) : (
              <Space wrap size={6}>
                {blockedReasons.map(([code, count]) => (
                  <Tag key={code} color="gold">
                    {enumLabel('blockedReason', code, t)} × {count}
                  </Tag>
                ))}
              </Space>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('夹具执行概览')} style={{ height: '100%' }}>
            <Space wrap size={12}>
              <Statistic title={t('执行总数')} value={data.fixtureRuns.total} />
              <Statistic title={t('清理失败数')} value={data.fixtureRuns.teardownFailed} />
              <Statistic title={t('平均耗时')} value={data.fixtureRuns.avgDurationMs} suffix="ms" />
            </Space>
            {fixtureRunStats.length > 0 && (
              <Space wrap size={4} style={{ marginTop: 8 }}>
                {fixtureRunStats.map(([key, count]) => (
                  <Tag key={key} color="geekblue">
                    {key} × {count}
                  </Tag>
                ))}
              </Space>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('数据资源状态')} style={{ height: '100%' }}>
            <Space wrap size={12}>
              <Statistic title={t('资源总数')} value={data.resources.total} />
              <Statistic title={t('已启用')} value={data.resources.enabled} />
              <Statistic title={t('异常 / 空结果')} value={data.resources.unhealthy} />
            </Space>
            {resourceEnvStats.length > 0 && (
              <Space wrap size={4} style={{ marginTop: 8 }}>
                {resourceEnvStats.map(([env, count]) => (
                  <Tag key={env} color="blue">
                    {env}: {count}
                  </Tag>
                ))}
              </Space>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('夹具状态 / 清理 / 造数')} style={{ height: '100%' }}>
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Space wrap size={4}>
                <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {t('夹具状态：')}
                </span>
                {fixtureStatusStats.length === 0
                  ? '-'
                  : fixtureStatusStats.map(([status, count]) => (
                      <Tag key={status} color={enumTagMeta('fixtureStatus', status, t).color}>
                        {enumTagMeta('fixtureStatus', status, t).label} × {count}
                      </Tag>
                    ))}
              </Space>
              <Space wrap size={4}>
                <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {t('清理任务：')}
                </span>
                {cleanupStats.length === 0
                  ? '-'
                  : cleanupStats.map(([status, count]) => (
                      <Tag key={status} color={enumTagMeta('cleanupStatus', status, t).color}>
                        {enumTagMeta('cleanupStatus', status, t).label} × {count}
                      </Tag>
                    ))}
              </Space>
              <Space wrap size={4}>
                <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {t('数据准备：')}
                </span>
                {seedStats.length === 0
                  ? '-'
                  : seedStats.map(([status, count]) => (
                      <Tag key={status} color={enumTagMeta('resultStatus', status, t).color}>
                        {enumTagMeta('resultStatus', status, t).label} × {count}
                      </Tag>
                    ))}
                <Tag>{t('影响行数 {count}', { count: data.seeds.totalAffectedRows })}</Tag>
              </Space>
            </Space>
          </Card>
        </Col>
      </Row>

      <Row gutter={[12, 12]} style={{ marginTop: 4 }}>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('最近运行')}>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={data.recentRuns.slice(0, 10)}
              scroll={{ x: 480 }}
              columns={[
                {
                  title: t('运行 ID'),
                  dataIndex: 'id',
                  width: 120,
                  render: (value: string) => (
                    <span style={{ fontFamily: 'monospace', fontSize: 12 }}>
                      {value.slice(0, 8)}
                    </span>
                  ),
                },
                {
                  title: t('状态'),
                  dataIndex: 'status',
                  width: 100,
                  render: (value: string) => {
                    const meta = enumTagMeta('runStatus', value, t);
                    return <Tag color={meta.color}>{meta.label}</Tag>;
                  },
                },
                {
                  title: t('阻塞 / 完成'),
                  width: 120,
                  render: (_, record) => `${record.blocked} / ${record.completed}`,
                },
                {
                  title: t('创建时间'),
                  dataIndex: 'createdAt',
                  render: (value: string) => formatDateTime(value),
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('夹具引用排行')}>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={data.fixtureReferences}
              scroll={{ x: 480 }}
              columns={[
                { title: t('名称'), dataIndex: 'name', ellipsis: true },
                {
                  title: t('状态'),
                  dataIndex: 'status',
                  width: 100,
                  render: (value: string) => {
                    const meta = enumTagMeta('fixtureStatus', value, t);
                    return <Tag color={meta.color}>{meta.label}</Tag>;
                  },
                },
                {
                  title: t('来源'),
                  dataIndex: 'source',
                  width: 90,
                  render: (value: string) => (value === 'ai' ? t('AI 生成') : t('人工')),
                },
                {
                  title: t('引用数'),
                  dataIndex: 'references',
                  width: 80,
                },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </div>
  );
}
