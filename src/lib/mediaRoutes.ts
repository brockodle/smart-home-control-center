import { appPath } from './trailingSlash';

export type UpNextFilter = 'movie' | 'tv' | 'coming' | 'done' | 'mine';
export type GamebaseFilter = 'games' | 'coming' | 'done';
export type JellyfinSection = 'home' | 'movies' | 'tvshows' | 'music';

export function upNextFilterFromPath(pathname: string): UpNextFilter {
  const seg = pathname.replace(/^\/media\/up-next\/?/, '').split('/')[0] || 'tv';
  if (seg === 'movies' || seg === 'movie') return 'movie';
  if (seg === 'coming-soon' || seg === 'coming') return 'coming';
  if (seg === 'done') return 'done';
  if (seg === 'my-list' || seg === 'mine' || seg === 'mylist') return 'mine';
  return 'tv';
}

export function pathForUpNextFilter(filter: UpNextFilter): string {
  if (filter === 'movie') return appPath('/media/up-next/movies/');
  if (filter === 'coming') return appPath('/media/up-next/coming-soon/');
  if (filter === 'done') return appPath('/media/up-next/done/');
  if (filter === 'mine') return appPath('/media/up-next/my-list/');
  return appPath('/media/up-next/tv/');
}

/** Deep-link into Up Next with an item pre-selected. */
export function pathForUpNextItem(item: { id: string; type: 'movie' | 'tv' }): string {
  const base = pathForUpNextFilter(item.type === 'movie' ? 'movie' : 'tv');
  const join = base.includes('?') ? '&' : '?';
  return `${base}${join}select=${encodeURIComponent(item.id)}`;
}

export function gamebaseFilterFromPath(pathname: string): GamebaseFilter {
  const seg = pathname.replace(/^\/media\/gamebase\/?/, '').split('/')[0] || 'games';
  if (seg === 'coming-soon' || seg === 'coming') return 'coming';
  if (seg === 'done') return 'done';
  return 'games';
}

export function pathForGamebaseFilter(filter: GamebaseFilter): string {
  if (filter === 'coming') return appPath('/media/gamebase/coming-soon/');
  if (filter === 'done') return appPath('/media/gamebase/done/');
  return appPath('/media/gamebase/games/');
}

export function jellyfinSectionFromPath(pathname: string): JellyfinSection {
  const seg = pathname.replace(/^\/media\/jellyfin\/?/, '').split('/')[0] || '';
  if (seg === 'movies' || seg === 'movie') return 'movies';
  if (seg === 'tv' || seg === 'tvshows' || seg === 'shows') return 'tvshows';
  if (seg === 'music') return 'music';
  return 'home';
}

export function pathForJellyfinSection(section: JellyfinSection): string {
  if (section === 'movies') return appPath('/media/jellyfin/movies/');
  if (section === 'tvshows') return appPath('/media/jellyfin/tv/');
  if (section === 'music') return appPath('/media/jellyfin/music/');
  return appPath('/media/jellyfin/');
}
