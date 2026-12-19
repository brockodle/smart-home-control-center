import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { appPath } from '../lib/trailingSlash';
import { useModules } from '../lib/useModules';
import type { ModuleFlags } from '../lib/types';
import Loader from './Loader';

type ModuleGateProps = {
  allow: (modules: ModuleFlags) => boolean;
  children: ReactNode;
};

export default function ModuleGate({ allow, children }: ModuleGateProps) {
  const { modules, ready } = useModules();
  if (!ready) {
    return (
      <div className="app-route-fallback" role="status" aria-live="polite">
        <Loader />
      </div>
    );
  }
  if (!allow(modules)) {
    return <Navigate to={appPath('/')} replace />;
  }
  return <>{children}</>;
}
