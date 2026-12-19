import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import Panel from '../components/Panel';
import { appPath } from '../lib/trailingSlash';
import HealthPage from './HealthPage';
import NetworkPage from './NetworkPage';

type SettingsTab = 'devices' | 'network' | 'server';

const SETTINGS_TABS: { id: SettingsTab; label: string; path: string }[] = [
  { id: 'devices', label: 'Devices', path: '/settings/devices/display' },
  { id: 'network', label: 'Network', path: '/settings/network' },
  { id: 'server', label: 'Server', path: '/settings/server/resources' },
];

function tabFromPath(pathname: string): SettingsTab {
  if (pathname.includes('/network')) return 'network';
  if (pathname.includes('/server')) return 'server';
  return 'devices';
}

export default function SettingsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname;

  if (path === '/settings' || path === '/settings/') {
    return <Navigate to={appPath('/settings/devices/display')} replace />;
  }
  if (path === '/settings/devices' || path === '/settings/devices/') {
    return <Navigate to={appPath('/settings/devices/display')} replace />;
  }
  if (path === '/settings/server' || path === '/settings/server/') {
    return <Navigate to={appPath('/settings/server/resources')} replace />;
  }

  const tab = tabFromPath(path);

  return (
    <Panel title="Settings" flushBody disableScrollJump>
      <div className="settings-layout">
        <aside className="settings-rail" aria-label="Settings sections">
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`settings-rail__item${tab === item.id ? ' settings-rail__item--active' : ''}`}
              onClick={() => navigate(appPath(item.path))}
            >
              {item.label}
            </button>
          ))}
        </aside>
        <div className="settings-stage" key={tab}>
          {tab === 'network' ? (
            <NetworkPage embedded />
          ) : (
            <HealthPage embeddedTab={tab === 'server' ? 'server' : 'devices'} />
          )}
        </div>
      </div>
    </Panel>
  );
}
