import {
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  SettingOutlined,
  SunOutlined,
} from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Dropdown, Tooltip } from 'antd';
import { useI18n } from '@/i18n';
import { authApi } from '@/services/api';
import { clearSession, getStoredUser } from '@/services/http';
import { isDarkMode, useThemeMode } from '@/theme';

export function LayoutRight({
  collapsed = false,
  onToggleCollapse,
}: {
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const { t } = useI18n();
  const { mode, toggle } = useThemeMode();
  const dark = isDarkMode(mode);
  const queryClient = useQueryClient();
  const user = getStoredUser();
  const displayName = user?.name ?? t('未登录');
  const initial = displayName.trim().slice(0, 1).toUpperCase() || 'T';
  const roleLabel = user?.role === 'admin' ? t('实例管理员') : t('团队成员');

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
    <div className={`tm-sider-dock${collapsed ? ' tm-sider-dock-collapsed' : ''}`}>
      <Dropdown
        trigger={['click']}
        placement="topRight"
        menu={{
          items: [
            {
              key: 'settings',
              icon: <SettingOutlined />,
              label: t('设置'),
              onClick: () => history.push('/settings'),
            },
            {
              key: 'logout',
              icon: <LogoutOutlined />,
              label: t('退出登录'),
              danger: true,
              onClick: () => void handleLogout(),
            },
          ],
        }}
      >
        <button type="button" className="tm-sider-user" title={displayName}>
          <span className="tm-sider-avatar" aria-hidden="true">
            {initial}
          </span>
          {!collapsed && (
            <span className="tm-sider-user-meta">
              <span className="tm-sider-user-name">{displayName}</span>
              <span className="tm-sider-user-role">{roleLabel}</span>
            </span>
          )}
        </button>
      </Dropdown>
      <div className="tm-sider-dock-actions">
        <Tooltip title={dark ? t('切换到浅色模式') : t('切换到深色模式')}>
          <button
            type="button"
            className="tm-theme-toggle"
            aria-label={t('切换主题')}
            onClick={toggle}
          >
            {dark ? <SunOutlined /> : <MoonOutlined />}
          </button>
        </Tooltip>
        {onToggleCollapse && (
          <Tooltip title={collapsed ? t('展开侧边栏') : t('收起侧边栏')}>
            <button
              type="button"
              className="tm-collapse-toggle"
              aria-label={collapsed ? t('展开侧边栏') : t('收起侧边栏')}
              onClick={onToggleCollapse}
            >
              {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
