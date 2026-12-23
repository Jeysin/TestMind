import { history } from '@umijs/max';
import { Button, Result } from 'antd';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '@/i18n';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  message?: string;
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { hasError: true, message: error.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[TestMind] render error', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--tm-page-bg)',
        }}
      >
        <div style={{ maxWidth: 640, textAlign: 'center' }}>
          <Result
            status="500"
            title={t('页面渲染出错')}
            subTitle={
              this.state.message ||
              t('发生了意外错误，请刷新页面重试；若问题持续存在，请查看服务端日志。')
            }
            extra={
              <Button
                type="primary"
                onClick={() => {
                  window.location.reload();
                }}
              >
                {t('刷新页面')}
              </Button>
            }
          />
          <Button
            type="link"
            onClick={() => {
              this.setState({ hasError: false, message: undefined });
              history.replace('/projects');
            }}
          >
            {t('返回项目管理')}
          </Button>
        </div>
      </div>
    );
  }
}
