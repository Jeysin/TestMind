import { history, Outlet } from '@umijs/max';
import { useEffect } from 'react';
import { getAccessToken } from '@/services/http';

export default function AuthGuard() {
  const token = getAccessToken();

  useEffect(() => {
    if (!token) {
      history.replace('/login');
    }
  }, [token]);

  if (!token) {
    return null;
  }
  return <Outlet />;
}
