import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import Button from '../../components/Button';
import Reveal from '../../components/Reveal';
import RelaxWizard from '../../components/RelaxWizard';
import { appPath } from '../../lib/trailingSlash';
import AutomationPresetsPanel from './AutomationPresetsPanel';
import SyncTab from './SyncTab';

export default function AutomationTab() {
  const location = useLocation();
  const navigate = useNavigate();
  const [relaxOpen, setRelaxOpen] = useState(false);
  const path = location.pathname;
  const sub = path.includes('/sync') ? 'sync' : 'automations';

  if (path.endsWith('/automation') || path.endsWith('/automation/')) {
    return <Navigate to={appPath('/smart/automation/automations')} replace />;
  }

  if (path.includes('/relax') && !path.includes('/automations')) {
    return <Navigate to={appPath('/smart/automation/automations')} replace />;
  }

  return (
    <div className="automation-tab">
      <div className="subtabs automation-tab__subtabs">
        <Button
          size="small"
          variant={sub === 'automations' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/smart/automation/automations'))}
        >
          Automations
        </Button>
        <Button
          size="small"
          variant={sub === 'sync' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/smart/automation/sync'))}
        >
          Sync
        </Button>
      </div>
      <Reveal key={sub} className="automation-tab__panel">
        {sub === 'automations' ? (
          <AutomationPresetsPanel onOpenRelax={() => setRelaxOpen(true)} />
        ) : (
          <SyncTab />
        )}
      </Reveal>
      {relaxOpen ? (
        <RelaxWizard
          onClose={() => setRelaxOpen(false)}
          onStarted={() => {
            setRelaxOpen(false);
            navigate(appPath('/smart/automation/sync'));
          }}
        />
      ) : null}
    </div>
  );
}
