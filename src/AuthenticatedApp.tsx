import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import PageTransition from './components/PageTransition';
import Button from './components/Button';
import KeyboardIcon from './components/KeyboardIcon';
import NowPlayingMini from './components/NowPlayingMini';
import HeaderClock from './components/HeaderClock';
import VoiceCommandPanel from './components/VoiceCommandPanel';
import Loader from './components/Loader';
import WeatherAmbientLayer from './components/weather/WeatherAmbientLayer';
import DevDebugHost from './components/DevDebugHost';
import { withAppBase } from './lib/appBase';
import { useAuth } from './lib/auth';
import { NowPlayingProvider, useNowPlayingShell } from './lib/nowPlaying';
import { useOsk } from './lib/osk';
import { PagePagerProvider, usePagePager } from './lib/pagePager';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from './lib/useMediaQuery';
import { sectionFromPath, ShellThemeProvider } from './lib/shellTheme';
import { appPath } from './lib/trailingSlash';
import { useHubWindowWallpaper } from './lib/hubWindowWallpaper';
import { useModules } from './lib/useModules';
import { mediaHomePath } from './lib/modules';
import ModuleGate from './components/ModuleGate';

const HomePage = lazy(() => import('./pages/HomePage'));
const SmartHomePage = lazy(() => import('./pages/SmartHomePage'));
const MediaPage = lazy(() => import('./pages/MediaPage'));
const PhotosPage = lazy(() => import('./pages/PhotosPage'));
const HealthPage = lazy(() => import('./pages/HealthPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const NowPlayingPage = lazy(() => import('./pages/NowPlayingPage'));
const NowPlayingSheet = lazy(() => import('./components/NowPlayingSheet'));

function RouteFallback() {
  return (
    <div className="app-route-fallback" role="status" aria-live="polite">
      <Loader />
    </div>
  );
}

const navTabs = [
  { to: '/', label: 'Hub', end: true, module: null },
  { to: '/smart/', label: 'Smart Home', module: 'homeAssistant' as const },
  { to: '/photos/', label: 'Photos', module: 'immich' as const },
  { to: '/media/', label: 'Media', module: null },
  { to: '/settings/', label: 'Settings', module: null },
];

function OskFab({ className = '' }: { className?: string }) {
  const { visible, toggle, showKeyboard } = useOsk();
  if (!showKeyboard) return null;
  return (
    <button
      type="button"
      className={`osk-fab${visible ? ' osk-fab--open' : ''}${className ? ` ${className}` : ''}`}
      aria-label={visible ? 'Hide keyboard' : 'Show keyboard'}
      aria-pressed={visible}
      onClick={() => toggle()}
    >
      <KeyboardIcon size={28} />
    </button>
  );
}

function AppShell() {
  const location = useLocation();
  const { user, logout, reconnecting } = useAuth();
  const {
    visible: oskVisible,
    toggle: toggleOsk,
    close: closeOsk,
    showKeyboard: oskKeyboard,
  } = useOsk();
  const { active: nowPlayingActive, sheetOpen, setSheetOpen } = useNowPlayingShell();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const isMobileWidth = useMediaQuery(MOBILE_MQ);
  const useHamburger = isMobileWidth && !isKiosk;
  const useTopNav = !isKiosk && !useHamburger;
  const [navOpen, setNavOpen] = useState(false);
  const { modules } = useModules();
  const section = useMemo(() => sectionFromPath(location.pathname), [location.pathname]);
  const onNowPlayingPage = location.pathname.startsWith('/now-playing');
  const onWeatherImmersive = /\/smart\/weather\/?/.test(location.pathname);
  const showMiniDock = nowPlayingActive && !onNowPlayingPage && !sheetOpen;
  useHubWindowWallpaper();

  useEffect(() => {
    setNavOpen(false);
    setSheetOpen(false);
  }, [location.pathname, setSheetOpen]);

  useEffect(() => {
    if (!isKiosk && !useHamburger) setNavOpen(false);
  }, [isKiosk, useHamburger]);

  useEffect(() => {
    if (oskVisible) {
      setNavOpen(false);
      setSheetOpen(false);
    }
  }, [oskVisible, setSheetOpen]);

  useEffect(() => {
    if (navOpen) setSheetOpen(false);
  }, [navOpen, setSheetOpen]);

  useEffect(() => {
    if (sheetOpen) setNavOpen(false);
  }, [sheetOpen]);

  useEffect(() => {
    if (onNowPlayingPage || onWeatherImmersive) setNavOpen(false);
  }, [onNowPlayingPage, onWeatherImmersive]);

  const shellClass = [
    'app',
    isKiosk ? 'app--drawer-nav' : useHamburger ? 'app--hamburger-nav' : 'app--top-nav',
    (isKiosk || useHamburger) && navOpen ? 'app--nav-open' : '',
    isKiosk && !navOpen ? 'app--nav-closed' : '',
    showMiniDock && (isKiosk || useHamburger) ? 'app--np-peek' : '',
    onNowPlayingPage ? 'app--now-playing' : '',
    onWeatherImmersive ? 'app--weather-immersive' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const menuHidden = (isKiosk || useHamburger) && !navOpen;

  const tabLinks = navTabs
    .filter((tab) => !tab.module || modules[tab.module])
    .map((tab) => (
    <NavLink
      key={tab.to}
      to={tab.to === '/media/' ? mediaHomePath(modules) : tab.to}
      end={tab.end}
      tabIndex={menuHidden ? -1 : 0}
      className={({ isActive }) => `nav__btn${isActive ? ' nav__btn--active' : ''}`}
    >
      {tab.label}
    </NavLink>
  ));

  const oskToggle =
    !useTopNav && oskKeyboard ? (
      <button
        type="button"
        className={`nav__osk-toggle nav__osk-toggle--icon${oskVisible ? ' nav__osk-toggle--on' : ''}`}
        tabIndex={menuHidden ? -1 : 0}
        aria-label={oskVisible ? 'Hide keyboard' : 'Show keyboard'}
        aria-pressed={oskVisible}
        title="Keyboard"
        onClick={() => {
          toggleOsk();
          setNavOpen(false);
        }}
      >
        <KeyboardIcon size={16} />
      </button>
    ) : null;

  const logoutButton = (
    <Button
      size="small"
      className="nav__logout"
      tabIndex={menuHidden ? -1 : 0}
      onClick={() => {
        closeOsk();
        void logout().then(() => {
          window.location.assign(withAppBase('/login'));
        });
      }}
    >
      Log out
    </Button>
  );

  const accountRow = user ? (
    <div className="nav__user nav__user--welcome">
      <span className="nav__user-name">Welcome, {user.username}!</span>
      {oskToggle}
      {logoutButton}
    </div>
  ) : null;

  const userRow = user ? (
    <div className="nav__user">
      {!useTopNav ? <VoiceCommandPanel /> : null}
      <span className="nav__user-name">{user.username}</span>
      {oskToggle}
      {logoutButton}
    </div>
  ) : null;

  const pagePager = usePagePager();
  const pagerChevron = (dir: 'prev' | 'next') => (
    <span
      className={`nav-pager-edge__chevron nav-pager-edge__chevron--${dir}`}
      aria-hidden
    />
  );
  const pagerPrevDrawer = pagePager ? (
    <button
      type="button"
      className="nav-pager-btn"
      aria-label="Previous page"
      title={pagePager.label || 'Previous page'}
      disabled={!pagePager.canPrev}
      onClick={() => pagePager.onPrev()}
    >
      Prev
    </button>
  ) : null;
  const pagerNextDrawer = pagePager ? (
    <button
      type="button"
      className="nav-pager-btn"
      aria-label="Next page"
      title={pagePager.label || 'Next page'}
      disabled={!pagePager.canNext}
      onClick={() => pagePager.onNext()}
    >
      Next
    </button>
  ) : null;
  const pagerPrevEdge = pagePager ? (
    <button
      type="button"
      className="nav-pager-edge nav-pager-edge--prev"
      aria-label="Previous page"
      title={pagePager.label || 'Previous page'}
      disabled={!pagePager.canPrev}
      onClick={() => pagePager.onPrev()}
    >
      {pagerChevron('prev')}
    </button>
  ) : null;
  const pagerNextEdge = pagePager ? (
    <button
      type="button"
      className="nav-pager-edge nav-pager-edge--next"
      aria-label="Next page"
      title={pagePager.label || 'Next page'}
      disabled={!pagePager.canNext}
      onClick={() => pagePager.onNext()}
    >
      {pagerChevron('next')}
    </button>
  ) : null;

  const drawerPeek = (
    <div className={`nav-fab-row${pagePager ? ' nav-fab-row--pager' : ''}`}>
      {pagerPrevDrawer}
      {!navOpen && showMiniDock ? <NowPlayingMini variant="peek" /> : null}
      <div className="nav-fab-row__controls">
        <OskFab />
        <button
          type="button"
          className={`nav-fab${navOpen ? ' nav-fab--open' : ''}`}
          aria-label={navOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={navOpen}
          onClick={() => {
            if (oskVisible) closeOsk();
            setSheetOpen(false);
            setNavOpen((v) => !v);
          }}
        >
          <span className="nav-fab__chevron" />
        </button>
      </div>
      {pagerNextDrawer}
    </div>
  );

  const drawerSubbar = (
    <div className={`nav__subbar${useHamburger ? ' nav__subbar--stacked' : ''}`}>
      {useHamburger && nowPlayingActive && !onNowPlayingPage ? (
        <NowPlayingMini
          variant="drawer"
          onExpand={() => {
            setNavOpen(false);
          }}
        />
      ) : null}
      {useHamburger && user ? <VoiceCommandPanel /> : null}
      {useHamburger ? accountRow : userRow}
    </div>
  );

  return (
    <ShellThemeProvider section={section}>
      <div className={shellClass} data-section={section}>
        <WeatherAmbientLayer />
        <DevDebugHost />
        {reconnecting ? (
          <div className="app-reconnect muted" role="status">
            Reconnecting…
          </div>
        ) : null}
        {useTopNav ? (
          <nav className="nav nav--top" aria-label="Main">
            {tabLinks}
            {oskKeyboard ? (
              <button
                type="button"
                className={`nav__btn nav__osk-toggle${oskVisible ? ' nav__btn--active' : ''}`}
                aria-pressed={oskVisible}
                onClick={() => toggleOsk()}
              >
                <KeyboardIcon size={15} />
                <span>Keyboard</span>
              </button>
            ) : null}
            <HeaderClock className="header-clock--nav" />
            {userRow}
          </nav>
        ) : null}

        {useHamburger ? (
          <header className="nav-bar">
            <button
              type="button"
              className={`nav-burger${navOpen ? ' nav-burger--open' : ''}`}
              aria-label={navOpen ? 'Close navigation' : 'Open navigation'}
              aria-expanded={navOpen}
              onClick={() => setNavOpen((v) => !v)}
            >
              <span className="nav-burger__lines" aria-hidden />
            </button>
            <HeaderClock className="header-clock--bar" />
          </header>
        ) : null}

        <main className="app__main">
          <Suspense fallback={<RouteFallback />}>
            <PageTransition>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route
                  path="/smart/*"
                  element={
                    <ModuleGate allow={(flags) => flags.homeAssistant || location.pathname.includes('/weather')}>
                      <SmartHomePage />
                    </ModuleGate>
                  }
                />
                <Route
                  path="/photos"
                  element={
                    <ModuleGate allow={(flags) => flags.immich}>
                      <PhotosPage />
                    </ModuleGate>
                  }
                />
                <Route path="/media/*" element={<MediaPage />} />
                <Route path="/network" element={<Navigate to={appPath('/settings/network')} replace />} />
                <Route path="/network/" element={<Navigate to={appPath('/settings/network')} replace />} />
                <Route path="/health/*" element={<HealthPage />} />
                <Route path="/settings/*" element={<SettingsPage />} />
                <Route path="/now-playing" element={<NowPlayingPage />} />
              </Routes>
            </PageTransition>
          </Suspense>
        </main>

        {useHamburger ? (
          <>
            {navOpen ? (
              <button
                type="button"
                className="nav-scrim"
                aria-label="Dismiss navigation"
                onClick={() => setNavOpen(false)}
              />
            ) : null}
            <nav
              className={`nav nav--menu${navOpen ? ' nav--open' : ''}`}
              aria-label="Main"
              aria-hidden={!navOpen}
            >
              <div className="nav__tabs">{tabLinks}</div>
              {drawerSubbar}
            </nav>
            {pagerPrevEdge}
            {pagerNextEdge}
            <div className={`nav-fab-row nav-fab-row--mobile${showMiniDock ? ' nav-fab-row--with-peek' : ''}`}>
              {showMiniDock ? <NowPlayingMini variant="peek" /> : null}
              <OskFab />
            </div>
          </>
        ) : null}

        {isKiosk ? (
          <>
            {navOpen ? (
              <button
                type="button"
                className="nav-scrim"
                aria-label="Dismiss navigation"
                onClick={() => setNavOpen(false)}
              />
            ) : null}

            <nav
              className={`nav nav--drawer${navOpen ? ' nav--open' : ''}`}
              aria-label="Main"
            >
              {drawerPeek}
              <div className="nav__panel" aria-hidden={!navOpen}>
                <div className="nav__tabs">{tabLinks}</div>
                {drawerSubbar}
              </div>
            </nav>
          </>
        ) : null}
      </div>
      <Suspense fallback={null}>
        <NowPlayingSheet />
      </Suspense>
    </ShellThemeProvider>
  );
}

/** Authenticated shell — lazy-loaded so login never downloads Now Playing / routes. */
export default function AuthenticatedApp() {
  return (
    <NowPlayingProvider>
      <PagePagerProvider>
        <AppShell />
      </PagePagerProvider>
    </NowPlayingProvider>
  );
}
