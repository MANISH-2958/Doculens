'use client';

import { useEffect, useState } from 'react';
import type { SystemStatusDTO, UserDTO } from '@doculens/shared';
import { api } from '@/lib/api';
import { AuthView } from '@/components/AuthView';
import { Workspace } from '@/components/Workspace';

export default function HomePage() {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatusDTO | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const [statusRes, meRes] = await Promise.allSettled([
          api.getSystemStatus(),
          api.me(),
        ]);
        if (statusRes.status === 'fulfilled') {
          setSystemStatus(statusRes.value);
        }
        if (meRes.status === 'fulfilled') {
          setUser(meRes.value.user);
        }
      } finally {
        setChecking(false);
      }
    })();
  }, []);

  if (checking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Loading DocuLens...
      </div>
    );
  }

  if (!user) {
    return <AuthView onAuthenticated={(u) => setUser(u)} />;
  }

  return (
    <Workspace
      user={user}
      systemStatus={systemStatus}
      onLogout={() => setUser(null)}
    />
  );
}
