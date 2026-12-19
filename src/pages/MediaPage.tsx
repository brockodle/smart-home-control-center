import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import Panel from '../components/Panel';
import Button from '../components/Button';
import Reveal from '../components/Reveal';
import { appPath } from '../lib/trailingSlash';
import { api } from '../lib/api';
import type { ModuleFlags, ServicesConfig } from '../lib/types';
import { emptyModules, mediaHomePath } from '../lib/modules';
import GamebaseTab from './GamebaseTab';
import AudiobookshelfTab from './AudiobookshelfTab';
import JellyfinTab from './JellyfinTab';
import UpNextTab from './UpNextTab';

export default function MediaPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [fallback, setFallback] = useState('');
  const [absFallback, setAbsFallback] = useState('');
  const [modules, setModules] = useState<ModuleFlags>(emptyModules);
  const [modulesReady, setModulesReady] = useState(false);

  useEffect(() => {
    api<ServicesConfig>('/api/health/config')
      .then((c) => {
        setFallback(c.urls?.jellyfin || '');
        if (c.urls?.audiobookshelf) setAbsFallback(c.urls.audiobookshelf);
        setModules({ ...emptyModules, ...(c.modules || {}) });
      })
      .catch(() => undefined)
      .finally(() => setModulesReady(true));
  }, []);

  if (!modulesReady) {
    return null;
  }

  if (location.pathname === '/media' || location.pathname === '/media/') {
    return <Navigate to={appPath(mediaHomePath(modules))} replace />;
  }
  if (location.pathname.includes('/jellyfin') && !modules.jellyfin) {
    return <Navigate to={appPath(mediaHomePath(modules))} replace />;
  }
  if (location.pathname.includes('/audiobooks') && !modules.audiobookshelf) {
    return <Navigate to={appPath(mediaHomePath(modules))} replace />;
  }
  if (location.pathname === '/media/up-next' || location.pathname === '/media/up-next/') {
    return <Navigate to={appPath('/media/up-next/tv')} replace />;
  }
  if (location.pathname === '/media/gamebase' || location.pathname === '/media/gamebase/') {
    return <Navigate to={appPath('/media/gamebase/games')} replace />;
  }

  const tab = location.pathname.includes('/audiobooks')
    ? 'audiobooks'
    : location.pathname.includes('/gamebase')
      ? 'gamebase'
      : location.pathname.includes('/up-next')
        ? 'upnext'
        : 'jellyfin';

  return (
    <Panel
      title="Media"
      fallbackUrl={tab === 'audiobooks' ? absFallback : fallback}
      flushBody={tab === 'upnext' || tab === 'gamebase'}
      disableScrollJump={tab === 'jellyfin' || tab === 'audiobooks'}
      actions={
        <div className="subtabs">
          {modules.jellyfin ? (
          <Button
            size="small"
            variant={tab === 'jellyfin' ? 'gold' : 'default'}
            onClick={() => navigate(appPath('/media/jellyfin'))}
          >
            Jellyfin
          </Button>
          ) : null}
          {modules.audiobookshelf ? (
          <Button
            size="small"
            variant={tab === 'audiobooks' ? 'gold' : 'default'}
            onClick={() => navigate(appPath('/media/audiobooks'))}
          >
            Audiobooks
          </Button>
          ) : null}
          <Button
            size="small"
            variant={tab === 'upnext' ? 'gold' : 'default'}
            onClick={() => navigate(appPath('/media/up-next/tv'))}
          >
            Up Next
          </Button>
          <Button
            size="small"
            variant={tab === 'gamebase' ? 'gold' : 'default'}
            onClick={() => navigate(appPath('/media/gamebase/games'))}
          >
            Gamebase
          </Button>
        </div>
      }
    >
      <Reveal key={tab} className="tab-panel">
        {tab === 'jellyfin' ? (
          <JellyfinTab />
        ) : tab === 'audiobooks' ? (
          <AudiobookshelfTab />
        ) : tab === 'gamebase' ? (
          <GamebaseTab />
        ) : (
          <UpNextTab />
        )}
      </Reveal>
    </Panel>
  );
}
