import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .get('/auth/me')
      .then((response) => setProfile(response.profile))
      .catch((error) => {
        if (!(error instanceof ApiError) || error.status !== 401) console.error(error);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!profile) return undefined;
    const interval = window.setInterval(
      () => {
        api.post('/auth/refresh', {}).catch(() => setProfile(null));
      },
      10 * 60 * 1000
    );
    return () => window.clearInterval(interval);
  }, [profile]);

  const value = useMemo(
    () => ({
      profile,
      loading,
      async login(credentials) {
        const response = await api.post('/auth/login', credentials);
        setProfile(response.profile);
      },
      async logout() {
        await api.post('/auth/logout', {});
        setProfile(null);
      }
    }),
    [profile, loading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
