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
            title={t('error.title')}
            subTitle={this.state.message || t('error.desc')}
            extra={
              <Button
                type="primary"
                onClick={() => {
                  window.location.reload();
                }}
              >
                {t('error.reload')}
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
            {t('notFound.back')}
          </Button>
        </div>
      </div>
    );
  }
}
