import { useEffect, useRef, useState } from 'react';
import Button from './Button';
import NowPlayingAddToUpNext from './NowPlayingAddToUpNext';
import NowPlayingEpisodePicker from './NowPlayingEpisodePicker';
import TitleSearchModal, { type TitleSearchHit } from './TitleSearchModal';
import { api } from '../lib/api';
import { useMountAfterInteraction } from '../lib/interactionPriority';
import {
  formatAppLabel,
  formatEpisodeCode,
  formatRemainingLeftPhrase,
  haSeasonEpisode,
  hasUsableCastMeta,
  castLooksLikeAudiobook,
  mediaDeviceLabel,
  mediaDisplayTitle,
  trustedMeta,
  useNowPlaying,
  type AudiobookShelfCandidate,
  type NowPlayingSearchHit,
} from '../lib/nowPlaying';
import { MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';
import { looksLikeMusicCast } from './NowPlayingControls';
import { audiobookSearchSeed } from '../lib/audiobookChapter';

type Props = {
  compact?: boolean;
};

type Suggestion = {
  tmdbId?: number;
  youtubeVideoId?: string;
  type: 'tv' | 'movie' | 'youtube' | 'audiobook' | string;
  title: string;
  posterUrl?: string | null;
  seasonNumber?: number;
  episodeNumber?: number;
  source?: string;
};

export default function NowPlayingCorrectPanel({ compact }: Props) {
  const {
    nowPlaying,
    meta,
    metaLoading,
    castPlaylist,
    dismissEnrichment,
    overrideEnrichment,
    setEpisodeEnrichment,
    resetEnrichment,
    searchEnrichment,
    launchExpectation,
    confirmLaunchExpectation,
    dismissLaunchExpectation,
    bingeAssumption,
    confirmBingeAssumption,
    dismissBingeAssumption,
    position,
    duration,
  } = useNowPlaying();
  const isMobile = useMediaQuery(MOBILE_MQ);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMode, setSearchMode] = useState<'default' | 'episode'>('default');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<NowPlayingSearchHit[]>([]);
  const [searchError, setSearchError] = useState('');
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [episodePicker, setEpisodePicker] = useState<{
    tmdbId: number;
    title: string;
    season?: number | null;
    episode?: number | null;
  } | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [suggestionsSource, setSuggestionsSource] = useState<'history' | 'upnext' | null>(null);
  const [forceIdentify, setForceIdentify] = useState(false);
  const [suggestDismissed, setSuggestDismissed] = useState(false);
  const [shelfConfirm, setShelfConfirm] = useState<{
    candidate: AudiobookShelfCandidate;
    pendingHit: NowPlayingSearchHit;
  } | null>(null);
  const searchGen = useRef(0);

  const enrich = trustedMeta(meta);
  const castTitle = nowPlaying ? mediaDisplayTitle(nowPlaying) : '';
  const castSe = nowPlaying ? haSeasonEpisode(nowPlaying.attributes) : { season: null, episode: null };
  const hasCorrection = Boolean(meta?.correction?.hasOverride || (meta?.correction?.dismissedCount || 0) > 0);
  const appLabel = nowPlaying
    ? formatAppLabel(
        nowPlaying.attributes?.app_name ||
          nowPlaying.attributes?.app_id ||
          nowPlaying.attributes?.source
      )
    : '';
  const appRaw =
    nowPlaying?.attributes?.app_name ||
    nowPlaying?.attributes?.app_id ||
    nowPlaying?.attributes?.source ||
    '';

  const castHasMeta = nowPlaying ? hasUsableCastMeta(nowPlaying.attributes) : false;
  const attrs = nowPlaying?.attributes;
  const castLooksAudiobook = nowPlaying
    ? castLooksLikeAudiobook({
        appName: attrs?.app_name || attrs?.app_id || attrs?.source,
        contentType: attrs?.media_content_type ? String(attrs.media_content_type) : null,
        mediaContentId: attrs?.media_content_id ? String(attrs.media_content_id) : null,
        source: attrs?.source,
        enrichType: enrich?.type,
        title: attrs?.media_title ? String(attrs.media_title) : null,
        artist: attrs?.media_artist
          ? String(attrs.media_artist)
          : attrs?.media_album_artist
            ? String(attrs.media_album_artist)
            : null,
        album: attrs?.media_album_name ? String(attrs.media_album_name) : null,
        durationSec:
          typeof attrs?.media_duration === 'number' && attrs.media_duration > 0
            ? attrs.media_duration
            : null,
        deviceName: mediaDeviceLabel(nowPlaying),
      })
    : false;
  const appIsAudibleApp = /audible|com\.audible/i.test(String(appRaw));
  // Broader heuristic for search seed / enrichment only — not for auto cold prompt.
  const appLooksAudible = appIsAudibleApp || castLooksAudiobook;
  const appLooksYoutube =
    /youtube|com\.google\.android\.youtube/i.test(String(appRaw)) ||
    String(appRaw).trim() === '837';
  const looksLikeMusic =
    Boolean(castPlaylist) || looksLikeMusicCast(nowPlaying, meta);
  const identitySeed = appLooksAudible
    ? audiobookSearchSeed(castTitle) || castTitle || enrich?.title || ''
    : '';
  const hasHubMusicQueue = Boolean(castPlaylist && castPlaylist.tracks.length >= 2);
  // Ignore stale film/TV enrichment when the cast is clearly music.
  const enrichForUi =
    looksLikeMusic && enrich && enrich.type !== 'music' && enrich.type !== 'audiobook'
      ? null
      : enrich;
  const showKnown = Boolean(
    enrichForUi &&
      ((enrichForUi.tmdbId && (enrichForUi.type === 'tv' || enrichForUi.type === 'movie')) ||
        enrichForUi.youtubeVideoId ||
        enrichForUi.openLibraryKey ||
        enrichForUi.audibleAsin ||
        enrichForUi.absItemId ||
        enrichForUi.musicBrainzId ||
        enrichForUi.type === 'youtube' ||
        enrichForUi.type === 'audiobook' ||
        enrichForUi.type === 'music')
  );
  const hasGuaranteedEpisode = Boolean(
    enrichForUi?.type === 'tv' && enrichForUi.seasonNumber && enrichForUi.episodeNumber
  );
  const needsEpisodeOnly =
    showKnown && enrichForUi?.type === 'tv' && !hasGuaranteedEpisode;
  // Known streaming app (Max / Netflix / …) with episode title but no confident match —
  // keep Correct open even when cast already has a usable media_title.
  const knownVideoUnmatched = Boolean(
    appRaw &&
      castHasMeta &&
      meta &&
      meta.matched === false &&
      !looksLikeMusic &&
      !appLooksAudible &&
      !appLooksYoutube &&
      !showKnown
  );
  // Identify for blank casts, post-dismiss corrections, failed Audible enrichment,
  // or known video app with unmatched meta (episode-only Max titles, etc.).
  // Usable cast meta (Spotify/etc.) never auto-nags — only forceIdentify / correction.
  // Hub album queues already expose title/artist/playlist — don't nag with TV history.
  const needsIdentity =
    !showKnown &&
    !metaLoading &&
    !hasHubMusicQueue &&
    !looksLikeMusic &&
    (!castHasMeta ||
      hasCorrection ||
      forceIdentify ||
      knownVideoUnmatched ||
      (appIsAudibleApp && !enrichForUi && !castHasMeta));
  const launchPrompt = Boolean(launchExpectation && needsIdentity && launchExpectation.tmdbId);
  const coldPrompt =
    needsIdentity &&
    !launchPrompt &&
    !hasGuaranteedEpisode &&
    !looksLikeMusic &&
    !suggestDismissed;
  // Hide when NP already knows a later episode than the suggestion (stale S27 while on S28).
  // Keep near-end “next episode?” prompts where the guess is ahead of the current S/E.
  const bingeIsStaleBehind = Boolean(
    bingeAssumption &&
      enrichForUi?.type === 'tv' &&
      enrichForUi.matched &&
      enrichForUi.confident !== false &&
      enrichForUi.seasonNumber &&
      enrichForUi.episodeNumber &&
      (enrichForUi.seasonNumber > bingeAssumption.seasonNumber ||
        (enrichForUi.seasonNumber === bingeAssumption.seasonNumber &&
          enrichForUi.episodeNumber > bingeAssumption.episodeNumber))
  );
  const bingePrompt = Boolean(
    bingeAssumption && !launchPrompt && !looksLikeMusic && !bingeIsStaleBehind
  );
  const musicMayCorrect =
    looksLikeMusic && castHasMeta && !enrichForUi && !needsIdentity && !hasHubMusicQueue;
  const smartPrompt =
    needsIdentity ||
    needsEpisodeOnly ||
    Boolean(episodePicker) ||
    launchPrompt ||
    bingePrompt ||
    Boolean(shelfConfirm);
  const showSearchCta = !showKnown && !metaLoading && !looksLikeMusic && !hasHubMusicQueue;

  useEffect(() => {
    setForceIdentify(false);
    setSuggestDismissed(false);
    setSearchOpen(false);
  }, [nowPlaying?.entity_id]);

  useEffect(() => {
    if (showKnown) setForceIdentify(false);
  }, [showKnown]);

  useEffect(() => {
    if (forceIdentify) setSuggestDismissed(false);
  }, [forceIdentify]);

  useEffect(() => {
    const cand = enrichForUi?.shelfCandidate;
    if (!cand || enrichForUi?.absItemId) return;
    setShelfConfirm((prev) => {
      if (prev?.candidate.absItemId === cand.absItemId) return prev;
      return {
        candidate: cand,
        pendingHit: {
          type: 'audiobook',
          title: enrichForUi?.title || '',
          audibleAsin: enrichForUi?.audibleAsin,
          posterUrl: enrichForUi?.posterUrl || cand.posterUrl,
        },
      };
    });
  }, [
    enrichForUi?.shelfCandidate,
    enrichForUi?.absItemId,
    enrichForUi?.title,
    enrichForUi?.audibleAsin,
    enrichForUi?.posterUrl,
  ]);

  useEffect(() => {
    if (hasGuaranteedEpisode || looksLikeMusic) {
      setEpisodePicker(null);
      return;
    }
    if (needsEpisodeOnly && enrichForUi?.tmdbId && enrichForUi.type === 'tv') {
      setEpisodePicker({
        tmdbId: enrichForUi.tmdbId,
        title: enrichForUi.title || castTitle || 'Show',
        season: enrichForUi.seasonNumber || castSe.season,
        episode: enrichForUi.episodeNumber || castSe.episode,
      });
    }
  }, [
    hasGuaranteedEpisode,
    looksLikeMusic,
    needsEpisodeOnly,
    enrichForUi?.tmdbId,
    enrichForUi?.type,
    enrichForUi?.title,
    enrichForUi?.seasonNumber,
    enrichForUi?.episodeNumber,
    castTitle,
    castSe.season,
    castSe.episode,
    nowPlaying?.entity_id,
  ]);

  useEffect(() => {
    if (!coldPrompt) return;
    const fromMeta = (meta?.suggestions || []).filter((s) => s.title);
    if (!fromMeta.length) return;
    setSuggestions(
      fromMeta.map((s) => ({
        tmdbId: s.tmdbId,
        type: s.type,
        title: s.title,
        posterUrl: s.posterUrl,
        seasonNumber: s.seasonNumber ?? undefined,
        episodeNumber: s.episodeNumber ?? undefined,
        source: s.source || 'meta',
      }))
    );
    setSuggestionsSource('upnext');
  }, [coldPrompt, meta?.suggestions]);

  useMountAfterInteraction(
    () => {
      if (!coldPrompt || !appRaw) {
        setSuggestions([]);
        setSuggestionsSource(null);
        return;
      }
      if ((meta?.suggestions || []).some((s) => s.title)) return;
      let cancelled = false;
      void api<{ source: 'history' | 'upnext'; suggestions: Suggestion[] }>(
        `/api/ha/now-playing/suggestions?app=${encodeURIComponent(String(appRaw))}`
      )
        .then((data) => {
          if (cancelled) return;
          if ((meta?.suggestions || []).some((s) => s.title)) return;
          setSuggestions(data.suggestions || []);
          setSuggestionsSource(data.source);
        })
        .catch(() => {
          if (!cancelled) {
            setSuggestions([]);
            setSuggestionsSource(null);
          }
        });
      return () => {
        cancelled = true;
      };
    },
    { enabled: coldPrompt }
  );

  useEffect(() => {
    if (!searchOpen) return;
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setSearchError('');
      return;
    }
    const gen = ++searchGen.current;
    const t = window.setTimeout(() => {
      setSearching(true);
      void searchEnrichment(q, { mode: searchMode })
        .then((out) => {
          if (gen !== searchGen.current) return;
          setHits(out.results);
          setSearchError(out.error || '');
        })
        .catch(() => {
          if (gen !== searchGen.current) return;
          setHits([]);
          setSearchError('');
        })
        .finally(() => {
          if (gen === searchGen.current) setSearching(false);
        });
    }, 280);
    return () => window.clearTimeout(t);
  }, [searchOpen, query, searchMode, searchEnrichment]);

  if (!nowPlaying) return null;

  if (hasHubMusicQueue) return null;

  if (meta?.source === 'jellyfin') {
    return enrichForUi ? <NowPlayingAddToUpNext /> : null;
  }

  // Cast already has title/artist — no Identify / suggestions chrome
  // (except known video app unmatched — Correct stays visible).
  // Music may still offer a quiet Correct… without the cold suggestion panel.
  if (
    !enrichForUi &&
    !needsIdentity &&
    !launchPrompt &&
    !bingePrompt &&
    !needsEpisodeOnly &&
    !episodePicker &&
    !hasCorrection &&
    !musicMayCorrect &&
    !shelfConfirm &&
    !knownVideoUnmatched
  ) {
    return null;
  }

  const canSearchEpisodes = !appLooksYoutube && !appLooksAudible && !looksLikeMusic;
  const maxSuggestChips = compact || isMobile ? 3 : 5;

  const openSearchSeeded = (seed: string, mode: 'default' | 'episode' = 'default') => {
    setSearchMode(mode);
    setQuery(seed);
    setSearchOpen(true);
  };

  const markInaccurate = async () => {
    setBusy(true);
    try {
      await dismissEnrichment();
      setForceIdentify(true);
      const seed = identitySeed || castTitle || enrichForUi?.title || '';
      openSearchSeeded(seed);
    } finally {
      setBusy(false);
    }
  };

  const openCorrect = () => {
    if (enrichForUi?.type === 'tv' && enrichForUi.tmdbId) {
      setEpisodePicker({
        tmdbId: enrichForUi.tmdbId,
        title: enrichForUi.title || castTitle || 'Show',
        season: enrichForUi.seasonNumber || castSe.season,
        episode: enrichForUi.episodeNumber || castSe.episode,
      });
      return;
    }
    const album = (nowPlaying.attributes?.media_album_name || '').trim();
    const artist = (
      nowPlaying.attributes?.media_artist ||
      nowPlaying.attributes?.media_album_artist ||
      ''
    ).trim();
    const musicSeed =
      looksLikeMusic || enrichForUi?.type === 'music'
        ? [album || enrichForUi?.title, artist || enrichForUi?.artist].filter(Boolean).join(' ')
        : '';
    openSearchSeeded(musicSeed || identitySeed || castTitle || enrichForUi?.title || '');
  };

  const pick = async (hit: NowPlayingSearchHit) => {
    setBusy(true);
    try {
      if (hit.type === 'youtube' || hit.type === 'audiobook' || hit.type === 'music') {
        const result = await overrideEnrichment(hit);
        if (hit.type === 'audiobook' && result.needsConfirm && result.shelfCandidate) {
          setShelfConfirm({ candidate: result.shelfCandidate, pendingHit: hit });
          setSearchOpen(false);
          return;
        }
        setSearchOpen(false);
        return;
      }
      const hitSeason = hit.seasonNumber && hit.seasonNumber > 0 ? hit.seasonNumber : null;
      const hitEpisode = hit.episodeNumber && hit.episodeNumber > 0 ? hit.episodeNumber : null;
      if (hit.type === 'tv' && hit.tmdbId && !(hitSeason && hitEpisode)) {
        await overrideEnrichment(hit);
        setSearchOpen(false);
        setEpisodePicker({
          tmdbId: hit.tmdbId,
          title: hit.title,
          season: hitSeason,
          episode: hitEpisode,
        });
        return;
      }
      await overrideEnrichment({
        ...hit,
        season: hit.type === 'tv' ? hitSeason : null,
        episode: hit.type === 'tv' ? hitEpisode : null,
      });
      setSearchOpen(false);
      setEpisodePicker(null);
    } finally {
      setBusy(false);
    }
  };

  const saveEpisode = async (progress: { seasonNumber: number; episodeNumber: number }) => {
    const target = episodePicker || (enrichForUi?.type === 'tv' && enrichForUi.tmdbId
      ? { tmdbId: enrichForUi.tmdbId, title: enrichForUi.title || 'Show' }
      : null);
    if (!target?.tmdbId) return;
    setBusy(true);
    try {
      await setEpisodeEnrichment({
        tmdbId: target.tmdbId,
        title: target.title,
        season: progress.seasonNumber,
        episode: progress.episodeNumber,
      });
      setEpisodePicker(null);
    } finally {
      setBusy(false);
    }
  };

  const pickSuggestion = async (s: Suggestion) => {
    if (s.type === 'youtube' && s.youtubeVideoId) {
      setBusy(true);
      try {
        await overrideEnrichment({
          youtubeVideoId: s.youtubeVideoId,
          type: 'youtube',
          title: s.title,
          posterUrl: s.posterUrl || null,
        });
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!s.tmdbId || (s.type !== 'tv' && s.type !== 'movie')) {
      openSearchSeeded(s.title);
      return;
    }
    setBusy(true);
    try {
      const hit: NowPlayingSearchHit = {
        tmdbId: s.tmdbId,
        type: s.type as 'tv' | 'movie',
        title: s.title,
        year: null,
        posterUrl: s.posterUrl || null,
        overview: null,
        seasonNumber: s.seasonNumber,
        episodeNumber: s.episodeNumber,
      };
      if (s.type === 'tv' && !(s.seasonNumber && s.episodeNumber)) {
        await overrideEnrichment(hit);
        setEpisodePicker({
          tmdbId: s.tmdbId,
          title: s.title,
          season: s.seasonNumber,
          episode: s.episodeNumber,
        });
      } else {
        await overrideEnrichment({
          ...hit,
          season: s.type === 'tv' ? s.seasonNumber || null : null,
          episode: s.type === 'tv' ? s.episodeNumber || null : null,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmShelfMatch = async () => {
    if (!shelfConfirm) return;
    setBusy(true);
    try {
      await overrideEnrichment(
        {
          ...shelfConfirm.pendingHit,
          absItemId: shelfConfirm.candidate.absItemId,
          title: shelfConfirm.candidate.title,
          posterUrl: shelfConfirm.candidate.posterUrl,
        },
        { confirmShelf: true }
      );
      setShelfConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const skipShelfMatch = async () => {
    if (!shelfConfirm) return;
    setBusy(true);
    try {
      await overrideEnrichment(shelfConfirm.pendingHit, { skipShelfMatch: true });
      setShelfConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const confirmLaunch = async () => {
    setBusy(true);
    try {
      await confirmLaunchExpectation();
    } finally {
      setBusy(false);
    }
  };

  const dismissLaunch = async () => {
    setBusy(true);
    try {
      await dismissLaunchExpectation();
      setForceIdentify(true);
      openSearchSeeded(castTitle || launchExpectation?.title || identitySeed || '');
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true);
    try {
      await resetEnrichment();
      setEpisodePicker(null);
      setSearchOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const audiobookHitKey = (hit: NowPlayingSearchHit) =>
    hit.absItemId
      ? `ab-abs-${hit.absItemId}`
      : hit.audibleAsin
        ? `ab-asin-${hit.audibleAsin}`
        : hit.openLibraryKey
          ? `ab-ol-${hit.openLibraryKey}`
          : `ab-${hit.title}`;

  const musicHitKey = (hit: NowPlayingSearchHit) =>
    hit.musicBrainzId ? `mb-${hit.musicBrainzId}` : `mu-${hit.title}`;

  const hitKey = (hit: NowPlayingSearchHit) =>
    hit.type === 'youtube'
      ? `yt-${hit.youtubeVideoId}`
      : hit.type === 'audiobook'
        ? audiobookHitKey(hit)
        : hit.type === 'music'
          ? musicHitKey(hit)
          : hit.type === 'tv' && hit.seasonNumber && hit.episodeNumber
            ? // Keep each fuzzy episode row selectable (Ghost Adventures vs Simpsons, etc.).
              `tv-${hit.tmdbId}-s${hit.seasonNumber}e${hit.episodeNumber}`
            : `${hit.type}-${hit.tmdbId}`;

  const modalHits: TitleSearchHit[] = hits.map((hit) => ({
    key: hitKey(hit),
    title: hit.title,
    year: hit.year,
    overview: hit.overview,
    posterUrl: hit.posterUrl,
    type: hit.type,
    source:
      hit.source === 'tvdb'
        ? 'TVDB'
        : hit.source === 'both'
          ? 'TMDB+TVDB'
          : hit.source === 'youtube'
            ? 'YouTube'
            : hit.source === 'audible'
              ? 'Audible'
              : hit.source === 'audiobookshelf'
                ? 'Bookshelf'
                : hit.source === 'audiobook'
                ? 'Open Library'
                : hit.source === 'musicbrainz'
                  ? 'MusicBrainz'
                  : hit.source,
    subtitle: hit.subtitle,
    matchedAs: hit.matchedAs,
  }));

  const hitByKey = (key: string) => hits.find((hit) => hitKey(hit) === key);

  const epCode =
    launchExpectation?.seasonNumber && launchExpectation?.episodeNumber
      ? formatEpisodeCode(launchExpectation.seasonNumber, launchExpectation.episodeNumber)
      : '';

  const hint = launchPrompt
    ? `You just opened ${launchExpectation!.title}${epCode ? ` ${epCode}` : ''} from Up Next${
        appLabel ? ` on ${appLabel}` : ''
      }. Is that what’s playing now?`
    : bingePrompt && bingeAssumption?.kind === 'near_end'
      ? `${bingeAssumption.seriesTitle} ${
          duration > 0
            ? formatRemainingLeftPhrase(duration - position)
            : 'is almost over'
        }. Switch Now Playing to ${formatEpisodeCode(
          bingeAssumption.seasonNumber,
          bingeAssumption.episodeNumber
        )}?`
      : bingePrompt
        ? `Is ${bingeAssumption!.seriesTitle} ${formatEpisodeCode(
            bingeAssumption!.seasonNumber,
            bingeAssumption!.episodeNumber
          )} now playing?`
      : coldPrompt
        ? appIsAudibleApp
          ? 'Audible book wasn’t matched. Search the book title or a chapter name.'
          : looksLikeMusic
            ? 'Music wasn’t matched. Search MusicBrainz for the album.'
            : appLabel
              ? `What’s playing on ${appLabel}? Pick a recent title or search.`
              : 'Cast title isn’t a confident match. Pick a show, movie, or album.'
        : needsEpisodeOnly
          ? `Show matched${enrichForUi?.title ? ` (${enrichForUi.title})` : ''}, but episode is unknown — set it.`
          : 'Pick the correct title, or leave cast-only info.';

  return (
    <div
      className={`now-playing-correct${compact ? ' now-playing-correct--compact' : ''}${
        smartPrompt ? ' now-playing-correct--smart' : ''
      }`}
    >
      {(bingePrompt || launchPrompt) ? null : (
      <div className="now-playing-correct__actions">
        {launchPrompt ? (
          <span className="muted now-playing-correct__badge">From Up Next</span>
        ) : enrichForUi ? (
          <Button size="small" disabled={busy || metaLoading} onClick={() => void markInaccurate()}>
            Inaccurate
          </Button>
        ) : needsIdentity ? (
          <Button
            size="small"
            disabled={busy || metaLoading}
            onClick={() => openSearchSeeded(identitySeed || castTitle || query || '')}
          >
            Identify
          </Button>
        ) : musicMayCorrect ? (
          <Button size="small" disabled={busy || metaLoading} onClick={openCorrect}>
            Correct…
          </Button>
        ) : null}
        {needsEpisodeOnly ? (
          <span className="muted now-playing-correct__badge">Set episode</span>
        ) : null}
        {hasCorrection && !launchPrompt ? (
          <Button size="small" disabled={busy || metaLoading} onClick={() => void reset()}>
            Reset lookup
          </Button>
        ) : null}
        {showSearchCta && !coldPrompt && !launchPrompt && !bingePrompt ? (
          <Button
            size="small"
            variant="gold"
            disabled={busy || metaLoading}
            onClick={() => {
              setForceIdentify(true);
              openSearchSeeded(identitySeed || castTitle || '', 'default');
            }}
          >
            Search…
          </Button>
        ) : null}
        {showSearchCta &&
        canSearchEpisodes &&
        !coldPrompt &&
        !launchPrompt &&
        !bingePrompt ? (
          <Button
            size="small"
            disabled={busy || metaLoading}
            onClick={() => {
              setForceIdentify(true);
              openSearchSeeded(castTitle || identitySeed || '', 'episode');
            }}
          >
            Episodes…
          </Button>
        ) : null}
        {enrichForUi && !needsEpisodeOnly && !launchPrompt ? (
          <Button size="small" disabled={busy || metaLoading} onClick={openCorrect}>
            Correct…
          </Button>
        ) : null}
        {enrichForUi && !launchPrompt ? <NowPlayingAddToUpNext /> : null}
      </div>
      )}

      {shelfConfirm ? (
        <div className="now-playing-correct__panel now-playing-correct__panel--launch">
          <p className="muted now-playing-correct__hint">
            “{shelfConfirm.pendingHit.title}” looks like your bookshelf copy
            of <strong>{shelfConfirm.candidate.title}</strong>
            {shelfConfirm.candidate.author ? ` by ${shelfConfirm.candidate.author}` : ''}.
            Use that copy for Now Playing and Audible → Bookshelf sync?
          </p>
          <div className="row now-playing-correct__launch-actions">
            <Button
              size="small"
              variant="gold"
              disabled={busy || metaLoading}
              onClick={() => void confirmShelfMatch()}
            >
              Yes — sync this book
            </Button>
            <Button size="small" disabled={busy || metaLoading} onClick={() => void skipShelfMatch()}>
              Keep search pick
            </Button>
          </div>
        </div>
      ) : launchPrompt ? (
        <div className="now-playing-correct__panel now-playing-correct__panel--launch">
          <p className="muted now-playing-correct__hint">{hint}</p>
          <div className="row now-playing-correct__launch-actions">
            <Button
              size="small"
              variant="gold"
              disabled={busy || metaLoading}
              onClick={() => void confirmLaunch()}
            >
              Yes — {launchExpectation!.title}
              {epCode ? ` ${epCode}` : ''}
            </Button>
            <Button size="small" disabled={busy || metaLoading} onClick={() => void dismissLaunch()}>
              No
            </Button>
            <Button
              size="small"
              disabled={busy || metaLoading}
              onClick={() => {
                void dismissLaunch();
              }}
            >
              Find other…
            </Button>
          </div>
        </div>
      ) : bingePrompt ? (
        <div className="now-playing-correct__panel now-playing-correct__panel--launch">
          <p className="muted now-playing-correct__hint">{hint}</p>
          <div className="row now-playing-correct__launch-actions">
            <Button
              size="small"
              variant="gold"
              disabled={busy || metaLoading}
              onClick={() => {
                setBusy(true);
                void confirmBingeAssumption().finally(() => setBusy(false));
              }}
            >
              Yes —{' '}
              {formatEpisodeCode(bingeAssumption!.seasonNumber, bingeAssumption!.episodeNumber)}
            </Button>
            <Button
              size="small"
              disabled={busy || metaLoading}
              onClick={() => {
                setBusy(true);
                void dismissBingeAssumption().finally(() => setBusy(false));
              }}
            >
              No
            </Button>
          </div>
        </div>
      ) : coldPrompt ? (
        <>
          <div className="now-playing-correct__panel now-playing-correct__panel--suggest">
            <p className="muted now-playing-correct__hint">{hint}</p>
            {suggestions.length ? (
              <div className="now-playing-correct__suggestions">
                {suggestions.slice(0, maxSuggestChips).map((s) => (
                  <Button
                    key={`${s.source}-${s.type}-${s.tmdbId || s.title}-${s.seasonNumber || ''}-${s.episodeNumber || ''}`}
                    size="small"
                    disabled={busy || metaLoading}
                    onClick={() => void pickSuggestion(s)}
                  >
                    {s.title}
                    {s.seasonNumber && s.episodeNumber
                      ? ` ${formatEpisodeCode(s.seasonNumber, s.episodeNumber)}`
                      : ''}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="muted">
                {suggestionsSource === null
                  ? 'Loading suggestions…'
                  : 'No recent titles — search instead.'}
              </p>
            )}
          </div>
          <div className="row now-playing-correct__launch-actions">
            <Button
              size="small"
              variant="gold"
              disabled={busy || metaLoading}
              onClick={() => openSearchSeeded(identitySeed || castTitle || '', 'default')}
            >
              Search…
            </Button>
            {canSearchEpisodes ? (
              <Button
                size="small"
                disabled={busy || metaLoading}
                onClick={() => openSearchSeeded(castTitle || identitySeed || '', 'episode')}
              >
                Episodes…
              </Button>
            ) : null}
            <Button
              size="small"
              disabled={busy || metaLoading}
              onClick={() => setSuggestDismissed(true)}
            >
              Close
            </Button>
          </div>
        </>
      ) : null}

      {searchOpen ? (
        <TitleSearchModal
          title={
            searchMode === 'episode' ? 'Search by episode title' : 'Identify what’s playing'
          }
          hits={modalHits}
          searching={searching}
          busy={busy}
          emptyLabel={
            query.trim().length < 2
              ? 'Type at least 2 characters'
              : searchError === 'youtube_unconfigured'
                ? 'Set YOUTUBE_API_KEY in .env (YouTube Data API v3)'
                : 'No matches.'
          }
          onClose={() => {
            setSearchOpen(false);
            setSearchMode('default');
          }}
          onPick={(key) => {
            const hit = hitByKey(key);
            if (hit) void pick(hit);
          }}
          footer={
            <>
              {canSearchEpisodes ? (
                <div className="now-playing-correct__search-modes" role="group" aria-label="Search mode">
                  <Button
                    size="small"
                    variant={searchMode === 'default' ? 'gold' : undefined}
                    disabled={busy || searching}
                    onClick={() => setSearchMode('default')}
                  >
                    Titles
                  </Button>
                  <Button
                    size="small"
                    variant={searchMode === 'episode' ? 'gold' : undefined}
                    disabled={busy || searching}
                    onClick={() => setSearchMode('episode')}
                  >
                    Episodes
                  </Button>
                </div>
              ) : null}
              <input
                className="cork-input cork-input--compact"
                value={query}
                placeholder={
                  searchMode === 'episode'
                    ? 'Episode title…'
                    : appLooksYoutube
                      ? 'Search YouTube…'
                      : appLooksAudible
                        ? 'Search books or chapters…'
                        : looksLikeMusic
                          ? 'Search music…'
                          : 'Search shows, movies…'
                }
                onChange={(e) => setQuery(e.target.value)}
                style={{ flex: 1, minWidth: 0 }}
                autoFocus
              />
            </>
          }
        />
      ) : null}

      {episodePicker ? (
        <NowPlayingEpisodePicker
          tmdbId={episodePicker.tmdbId}
          title={episodePicker.title}
          initialSeason={episodePicker.season}
          initialEpisode={episodePicker.episode}
          busy={busy}
          onClose={() => setEpisodePicker(null)}
          onSelect={(progress) => void saveEpisode(progress)}
        />
      ) : null}
    </div>
  );
}
