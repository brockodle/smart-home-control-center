import { useEffect, useState } from 'react';
import Button from './Button';
import { api } from '../lib/api';
import { trustedMeta, useNowPlaying } from '../lib/nowPlaying';

type UpNextListItem = {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  tmdbId?: number | null;
  watched?: boolean;
};

function normalizeTitle(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findExisting(
  items: UpNextListItem[],
  opts: { type: 'movie' | 'tv'; title: string; tmdbId?: number | null }
): UpNextListItem | null {
  if (opts.tmdbId && opts.tmdbId > 0) {
    const byId = items.find((i) => i.type === opts.type && i.tmdbId === opts.tmdbId);
    if (byId) return byId;
  }
  const needle = normalizeTitle(opts.title);
  if (!needle) return null;
  return (
    items.find((i) => i.type === opts.type && normalizeTitle(i.title) === needle) || null
  );
}

type Props = {
  compact?: boolean;
  className?: string;
};

/** Visible when Now Playing has a trusted auto/manual/Jellyfin match. */
export default function NowPlayingAddToUpNext({ compact, className = '' }: Props) {
  const { meta, metaLoading } = useNowPlaying();
  const enrich = trustedMeta(meta);
  const [busy, setBusy] = useState(false);
  const [existingId, setExistingId] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState(false);
  const [error, setError] = useState('');

  const type = enrich?.type === 'movie' || enrich?.type === 'tv' ? enrich.type : null;
  const title = (enrich?.title || '').trim();
  const tmdbId = enrich?.tmdbId && enrich.tmdbId > 0 ? enrich.tmdbId : null;
  const canOffer = Boolean(enrich && type && title);

  useEffect(() => {
    setJustAdded(false);
    setError('');
    if (!canOffer || !type || !title) {
      setExistingId(null);
      return;
    }
    let cancelled = false;
    void api<{
      active?: UpNextListItem[];
      comingSoon?: UpNextListItem[];
      completed?: UpNextListItem[];
    }>('/api/up-next')
      .then((data) => {
        if (cancelled) return;
        const items = [
          ...(data.active || []),
          ...(data.comingSoon || []),
          ...(data.completed || []),
        ];
        const hit = findExisting(items, { type, title, tmdbId });
        setExistingId(hit?.id || null);
      })
      .catch(() => {
        if (!cancelled) setExistingId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [canOffer, type, title, tmdbId, enrich?.seasonNumber, enrich?.episodeNumber]);

  if (!canOffer || !type || !title) return null;

  const alreadyIn = Boolean(existingId) || justAdded;

  const add = async () => {
    if (busy || alreadyIn) return;
    setBusy(true);
    setError('');
    try {
      const yearNum = enrich.year ? Number(enrich.year) : NaN;
      const created = await api<UpNextListItem>('/api/up-next', {
        method: 'POST',
        body: JSON.stringify({
          type,
          title,
          year: Number.isFinite(yearNum) && yearNum > 0 ? yearNum : null,
          overview: enrich.overview || '',
          posterUrl: enrich.posterUrl || null,
          tmdbId,
        }),
      });
      const season =
        enrich.type === 'tv' && enrich.seasonNumber && enrich.seasonNumber > 0
          ? enrich.seasonNumber
          : null;
      const episode =
        enrich.type === 'tv' && enrich.episodeNumber && enrich.episodeNumber > 0
          ? enrich.episodeNumber
          : null;
      if (created?.id && season && episode) {
        await api(`/api/up-next/${encodeURIComponent(created.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            progress: { seasonNumber: season, episodeNumber: episode },
          }),
        }).catch(() => undefined);
      }
      setExistingId(created?.id || 'added');
      setJustAdded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`now-playing-add-upnext${compact ? ' now-playing-add-upnext--compact' : ''} ${className}`.trim()}>
      <Button
        size="small"
        variant={alreadyIn ? 'default' : 'gold'}
        disabled={busy || metaLoading || alreadyIn}
        onClick={() => void add()}
        title={alreadyIn ? 'Already in Up Next' : 'Add to Up Next'}
        aria-label={alreadyIn ? 'Already in Up Next' : 'Add to Up Next'}
      >
        {alreadyIn ? 'In Up Next' : busy ? 'Adding…' : '+ Up Next'}
      </Button>
      {error ? <span className="error now-playing-add-upnext__error">{error}</span> : null}
    </div>
  );
}
