import { MoonOutlined, SunOutlined, UserOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Avatar, Button, Dropdown, Space, Tooltip, Typography } from 'antd';
import { authApi } from '@/services/api';
import { clearSession, getStoredUser } from '@/services/http';
import { useThemeMode } from '@/theme';

export function LayoutRight() {
  const { mode, toggle } = useThemeMode();
  const queryClient = useQueryClient();
  const user = getStoredUser();

  const handleLogout = async () => {
    const refreshToken = window.localStorage.getItem('tm_refresh_token');
    if (refreshToken) {
      await authApi.logout(refreshToken).catch(() => undefined);
    }
    clearSession();
    queryClient.clear();
    history.replace('/login');
  };

  return (
    <div
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        padding: '4px 4px',
      }}
    >
      <Tooltip title={mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'}>
        <Button
          type="text"
          shape="circle"
          aria-label="切换主题"
          icon={mode === 'dark' ? <SunOutlined /> : <MoonOutlined />}
          onClick={toggle}
        />
      </Tooltip>
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            {
              key: 'settings',
              label: '设置',
              onClick: () => history.push('/settings'),
            },
            {
              key: 'logout',
              label: '退出登录',
              danger: true,
              onClick: () => void handleLogout(),
            },
          ],
        }}
      >
        <Space size={8} style={{ cursor: 'pointer', minWidth: 0 }}>
          <Avatar size="small" icon={<UserOutlined />} />
          <Typography.Text
            ellipsis
            style={{ maxWidth: 110, margin: 0 }}
            title={user?.name ?? '未登录'}
          >
            {user?.name ?? '未登录'}
          </Typography.Text>
        </Space>
      </Dropdown>
    </div>
  );
}
