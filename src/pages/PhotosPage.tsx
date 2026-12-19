import { useEffect, useMemo, useState } from 'react';
import Panel from '../components/Panel';
import Button from '../components/Button';
import Loader from '../components/Loader';
import Reveal from '../components/Reveal';
import ResponsiveImg from '../components/ResponsiveImg';
import { withAppBase } from '../lib/appBase';
import { api } from '../lib/api';
import { useInteractionPause, useMountAfterInteraction } from '../lib/interactionPriority';
import { useSelectionContentGate } from '../lib/useSelectionContentGate';
import type { ServicesConfig } from '../lib/types';

type Asset = { id: string };
type Album = { id: string; albumName: string; assetCount?: number };
type SearchResult = { assets?: { items?: Asset[] } };

export default function PhotosPage() {
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [albumId, setAlbumId] = useState<string>('');
  /** Assets follow album highlight after the button transition. */
  const contentAlbumId = useSelectionContentGate(albumId);
  const [items, setItems] = useState<Asset[]>([]);
  const [error, setError] = useState('');
  const [slideshow, setSlideshow] = useState(false);
  const [slideIndex, setSlideIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [albumsReady, setAlbumsReady] = useState(false);

  const intervalMs = cfg?.immich?.slideshowIntervalMs || 8000;

  useInteractionPause(Boolean(albumsReady && albumId !== contentAlbumId));

  const refreshAlbums = async () => {
    const config = await api<ServicesConfig>('/api/health/config');
    setCfg(config);
    const list = await api<Album[]>('/api/immich/albums');
    setAlbums(Array.isArray(list) ? list : []);
    const preferred = config.immich?.defaultAlbumId || list[0]?.id || '';
    setAlbumId((prev) => prev || preferred);
  };

  const loadAssets = async (id: string) => {
    setAssetsLoading(true);
    try {
      if (!id) {
        const recent = await api<SearchResult>('/api/immich/assets/recent');
        setItems(recent.assets?.items || []);
        return;
      }
      const data = await api<{ assets: Asset[] }>(`/api/immich/albums/${encodeURIComponent(id)}/assets`);
      setItems((data.assets || []).map((a) => ({ id: a.id })));
    } finally {
      setAssetsLoading(false);
    }
  };

  useMountAfterInteraction(() => {
    setLoading(true);
    void refreshAlbums()
      .then(() => {
        setError('');
        setAlbumsReady(true);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  });

  useEffect(() => {
    if (loading || !albumsReady) return;
    if (!contentAlbumId && !albums.length) return;
    // Gate: empty contentAlbumId is valid ("Recent").
    if (albumId !== contentAlbumId) return;
    loadAssets(contentAlbumId)
      .then(() => setError(''))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [contentAlbumId, albumId, albums.length, loading, albumsReady]);

  useEffect(() => {
    if (!slideshow || !items.length) return;
    const id = setInterval(() => {
      setSlideIndex((i) => (i + 1) % items.length);
    }, intervalMs);
    return () => clearInterval(id);
  }, [slideshow, items, intervalMs]);

  const current = items[slideIndex];
  const albumName = useMemo(
    () => albums.find((a) => a.id === albumId)?.albumName || 'Recent',
    [albums, albumId]
  );

  const openImmich = (assetId?: string) => {
    const base = cfg?.urls.immich || 'http://nas.example:8787/photos';
    window.location.href = assetId ? `${base.replace(/\/photos.*/, '')}/photos/${assetId}` : base;
  };

  if (slideshow && current) {
    return (
      <div className="slideshow" onClick={() => setSlideshow(false)}>
        <ResponsiveImg
          src={withAppBase(`/api/immich/assets/${encodeURIComponent(current.id)}/thumbnail?size=fullsize`)}
          preset="photoFull"
          alt=""
          loading="eager"
        />
        <div className="slideshow__chrome">
          <span>{albumName}</span>
          <Button size="small" onClick={(e) => { e.stopPropagation(); setSlideshow(false); }}>Exit</Button>
        </div>
      </div>
    );
  }

  return (
    <Panel
      title="Photos"
      fallbackUrl={cfg?.urls.immich}
      actions={
        <div className="row">
          <Button size="small" disabled={!items.length} onClick={() => { setSlideIndex(0); setSlideshow(true); }}>
            Slideshow
          </Button>
          <Button size="small" onClick={() => refreshAlbums().then(() => loadAssets(albumId))}>Refresh</Button>
        </div>
      }
    >
      {error ? <p className="error">{error}</p> : null}
      {loading ? (
        <Loader label="Loading albums…" />
      ) : (
        <Reveal>
          <div className="chrome-toolbar photos-toolbar">
            <div className="chrome-toolbar__tabs photos-toolbar__tabs row">
              <Button
                size="small"
                variant={!albumId ? 'gold' : 'default'}
                onClick={() => setAlbumId('')}
              >
                Recent
              </Button>
              {albums.map((album) => (
                <Button
                  key={album.id}
                  size="small"
                  variant={albumId === album.id ? 'gold' : 'default'}
                  onClick={() => setAlbumId(album.id)}
                >
                  {album.albumName}
                  {album.assetCount != null ? ` (${album.assetCount})` : ''}
                </Button>
              ))}
            </div>
          </div>

          <div className="photos-stage">
            {assetsLoading ? <Loader overlay label="Loading photos…" /> : null}
            {!items.length && !error && !assetsLoading ? (
              <p className="muted">No photos in this view.</p>
            ) : null}
            <Reveal key={contentAlbumId || 'recent'} className="thumb-grid">
              {items.slice(0, 18).map((asset, index) => (
                <button
                  key={asset.id}
                  type="button"
                  className="thumb-btn"
                  onClick={() => openImmich(asset.id)}
                  onDoubleClick={() => { setSlideIndex(index); setSlideshow(true); }}
                >
                  <ResponsiveImg
                    className="thumb"
                    src={withAppBase(`/api/immich/assets/${encodeURIComponent(asset.id)}/thumbnail`)}
                    preset="photoThumb"
                    alt=""
                  />
                </button>
              ))}
            </Reveal>
          </div>
        </Reveal>
      )}
    </Panel>
  );
}
