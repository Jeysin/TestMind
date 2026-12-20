import { PageContainer } from '@ant-design/pro-components';
import { Card, Radio, Space, Tabs, Typography } from 'antd';
import { ModelConfigManager } from '@/components/ModelConfigManager';
import { useThemeMode } from '@/theme';

export default function SettingsPage() {
  const { mode, setMode } = useThemeMode();
  return (
    <PageContainer title="设置" subTitle="实例级共享配置与界面偏好">
      <Card>
        <Tabs
          items={[
            {
              key: 'models',
              label: '模型配置',
              children: <ModelConfigManager />,
            },
            {
              key: 'appearance',
              label: '外观',
              children: (
                <Space direction="vertical" size={12}>
                  <Typography.Text strong>界面主题</Typography.Text>
                  <Radio.Group
                    value={mode}
                    onChange={(event) => setMode(event.target.value)}
                    optionType="button"
                    buttonStyle="solid"
                    options={[
                      { label: '浅色模式', value: 'light' },
                      { label: '深色模式', value: 'dark' },
                    ]}
                  />
                  <Typography.Text type="secondary">
                    主题偏好保存在当前浏览器中；也可以在页面右上角快速切换。
                  </Typography.Text>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </PageContainer>
  );
}
