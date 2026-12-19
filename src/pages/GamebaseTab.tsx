import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Button from '../components/Button';
import Loader from '../components/Loader';
import PlatformIcon from '../components/PlatformIcon';
import { uniqueMainPlatforms } from '../lib/platformIcons';
import Reveal from '../components/Reveal';
import ScrollJumpPane from '../components/ScrollJumpPane';
import { api } from '../lib/api';
import { DetailCache } from '../lib/detailCache';
import { proxyMediaUrl } from '../lib/mediaUrl';
import {
  gamebaseFilterFromPath,
  pathForGamebaseFilter,
  type GamebaseFilter,
} from '../lib/mediaRoutes';
import { preloadImages } from '../lib/preloadImages';
import ResponsiveImg from '../components/ResponsiveImg';
import { themeFromPoster, themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import {
  useGatedDetailLoad,
  useInteractionPause,
  useLatePosterShellTheme,
  useMountAfterInteraction,
} from '../lib/interactionPriority';
import { useListDetailStage } from '../lib/useListDetailStage';
import { useDetailFabDock } from '../lib/useDetailFabDock';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';
import { useShellTheme } from '../lib/shellTheme';
import { useGamebaseLiveSync } from '../lib/gamebaseLiveSync';

type GamebaseItem = {
  id: string;
  igdbId: number | null;
  title: string;
  year?: number | null;
  overview?: string;
  coverUrl?: string | null;
  platforms: string[];
  genres: string[];
  priority: number;
  completed: boolean;
  forceQueue?: boolean;
  forceComingSoon?: boolean;
  releaseDate?: string | null;
  nextDate?: string | null;
  rating?: number | null;
  hoursPlayed?: number | null;
};

type SearchHit = {
  igdbId: number;
  title: string;
  year: number | null;
  overview: string;
  coverUrl: string | null;
  platforms: string[];
  genres: string[];
  releaseDate: string | null;
};

type GameMeta = {
  coverUrl: string | null;
  genres: string[];
  platforms: string[];
  overview: string | null;
  releaseDate: string | null;
};

type DetailBundle = { meta: GameMeta; theme: PosterTheme | null };
const detailCache = new DetailCache<DetailBundle>({ maxEntries: 80 });

async function fetchDetail(item: GamebaseItem): Promise<DetailBundle> {
  return detailCache.getOrFetch(item.id, async () => {
    const meta = item.igdbId
      ? await api<GameMeta>(`/api/gamebase/${encodeURIComponent(item.id)}/meta`).catch(() => ({
          coverUrl: item.coverUrl || null,
          genres: item.genres || [],
          platforms: item.platforms || [],
          overview: item.overview || null,
          releaseDate: item.releaseDate || null,
        }))
      : {
          coverUrl: item.coverUrl || null,
          genres: item.genres || [],
          platforms: item.platforms || [],
          overview: item.overview || null,
          releaseDate: item.releaseDate || null,
        };
    const prev = detailCache.get(item.id);
    const bundle: DetailBundle = { meta, theme: prev?.theme ?? null };
    void preloadImages([meta.coverUrl || item.coverUrl], 1800);
    return bundle;
  });
}

async function ensureGameTheme(item: GamebaseItem): Promise<PosterTheme | null> {
  const cached = detailCache.get(item.id);
  if (cached?.theme) return cached.theme;
  if (!item.coverUrl) return null;
  const theme = await themeFromPoster(item.coverUrl).catch(() => null);
  const prev = detailCache.get(item.id);
  if (prev) {
    detailCache.set(item.id, { ...prev, theme });
  } else {
    detailCache.set(item.id, {
      meta: {
        coverUrl: item.coverUrl || null,
        genres: item.genres || [],
        platforms: item.platforms || [],
        overview: item.overview || null,
        releaseDate: item.releaseDate || null,
      },
      theme,
    });
  }
  return theme;
}

function StarRating({
  value,
  onChange,
}: {
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="gamebase-stars" role="group" aria-label="Star rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className={`gamebase-stars__btn${n <= value ? ' gamebase-stars__btn--on' : ''}`}
          aria-label={`${n} star${n === 1 ? '' : 's'}`}
          aria-pressed={n <= value}
          onClick={() => onChange(n)}
        >
          ★
        </button>
      ))}
    </div>
  );
}

export default function GamebaseTab() {
  const location = useLocation();
  const navigate = useNavigate();
  const filter = gamebaseFilterFromPath(location.pathname);
  const setFilter = (next: GamebaseFilter) => navigate(pathForGamebaseFilter(next));

  const isMobile = useMediaQuery(MOBILE_MQ) && !useMediaQuery(KIOSK_MQ);
  const { setContentTheme } = useShellTheme();

  const [active, setActive] = useState<GamebaseItem[]>([]);
  const [comingSoon, setComingSoon] = useState<GamebaseItem[]>([]);
  const [completed, setCompleted] = useState<GamebaseItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const { contentId, showStageLoader } = useListDetailStage(selectedId, {
    isMobile,
    listLoading,
    detailLoading,
  });
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [igdbOk, setIgdbOk] = useState(true);
  const [reorderMode, setReorderMode] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailSettleGen, setDetailSettleGen] = useState(0);
  const [meta, setMeta] = useState<GameMeta | null>(null);
  const [posterTheme, setPosterTheme] = useState<PosterTheme | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const [doneRating, setDoneRating] = useState(5);
  const [doneHours, setDoneHours] = useState('0');

  const movedRef = useRef(false);
  const dragId = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const lastRevisionRef = useRef(0);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const loadGenRef = useRef(0);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overviewSlotRef = useRef<HTMLDivElement | null>(null);
  const overviewRef = useRef<HTMLParagraphElement | null>(null);

  const load = async (_opts?: { silent?: boolean }) => {
    const gen = ++loadGenRef.current;
    const data = await api<{
      active: GamebaseItem[];
      comingSoon?: GamebaseItem[];
      completed: GamebaseItem[];
      revision?: number;
      igdbConfigured?: boolean;
    }>('/api/gamebase');
    if (gen !== loadGenRef.current) return;
    if (typeof data.revision === 'number') lastRevisionRef.current = data.revision;
    if (typeof data.igdbConfigured === 'boolean') setIgdbOk(data.igdbConfigured);
    setActive(data.active);
    setComingSoon(data.comingSoon || []);
    setCompleted(data.completed);
    const currentFilter = filterRef.current;
    setSelectedId((prev) => {
      const pool =
        currentFilter === 'done'
          ? data.completed
          : currentFilter === 'coming'
            ? data.comingSoon || []
            : data.active;
      if (prev && pool.some((i) => i.id === prev)) return prev;
      return pool[0]?.id || '';
    });
    setError('');
  };

  useGamebaseLiveSync({
    onRevision: (revision) => {
      if (revision <= lastRevisionRef.current) return;
      lastRevisionRef.current = revision;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        void load({ silent: true }).catch(() => undefined);
      }, 120);
    },
  });

  useMountAfterInteraction(() => {
    setListLoading(true);
    void load()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setListLoading(false));
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  });

  useEffect(() => {
    setDetailOpen(false);
    setReorderMode(false);
    setDoneOpen(false);
  }, [filter]);

  useEffect(() => {
    if (!isMobile) setDetailOpen(false);
  }, [isMobile]);

  const listItems = useMemo(() => {
    if (filter === 'done') return completed;
    if (filter === 'coming') return comingSoon;
    return active;
  }, [active, comingSoon, completed, filter]);

  const canReorderList = filter === 'games';
  const showPriority = canReorderList || filter === 'done';
  const priorityEditable = canReorderList && !reorderMode;

  const detailFabDock = useDetailFabDock({
    enabled: isMobile && !reorderMode,
    open: detailOpen,
    selectedId,
    settleGen: detailSettleGen,
    rowAttr: 'data-gamebase-id',
  });

  useEffect(() => {
    if (!listItems.length) {
      setSelectedId('');
      return;
    }
    if (!listItems.some((i) => i.id === selectedId)) setSelectedId(listItems[0].id);
  }, [listItems, selectedId]);

  const selected = listItems.find((i) => i.id === selectedId) || null;
  const contentItem = listItems.find((i) => i.id === contentId) || null;
  const overviewText = meta?.overview?.trim() || contentItem?.overview?.trim() || '';
  const platformChips = useMemo(
    () =>
      uniqueMainPlatforms(
        meta?.platforms?.length ? meta.platforms : contentItem?.platforms || []
      ),
    [meta?.platforms, contentItem?.platforms]
  );
  const genres = meta?.genres?.length ? meta.genres : contentItem?.genres || [];

  useLayoutEffect(() => {
    if (isMobile && !detailOpen) return;
    const slot = overviewSlotRef.current;
    const el = overviewRef.current;
    if (!slot || !el || detailLoading) return;
    const syncClamp = () => {
      const style = getComputedStyle(el);
      const parsedLh = parseFloat(style.lineHeight);
      const lineHeight =
        Number.isFinite(parsedLh) && parsedLh > 0
          ? parsedLh
          : (parseFloat(style.fontSize) || 13) * 1.35;
      const lines = Math.max(1, Math.floor((slot.clientHeight - 1) / lineHeight));
      el.style.setProperty('-webkit-line-clamp', String(lines));
      el.style.setProperty('line-clamp', String(lines));
      el.style.maxHeight = `${lines * lineHeight}px`;
    };
    const ro = new ResizeObserver(() => syncClamp());
    ro.observe(slot);
    syncClamp();
    return () => ro.disconnect();
  }, [contentItem?.id, overviewText, detailOpen, detailLoading, posterTheme, isMobile]);

  const contentItemRef = useRef(contentItem);
  contentItemRef.current = contentItem;
  const paintUi = !isMobile || detailOpen;

  useGatedDetailLoad<DetailBundle>({
    contentId,
    paintUi,
    getCached: (id) => detailCache.get(id),
    fetchBundle: async (id) => {
      const item = contentItemRef.current;
      if (!item || item.id !== id) {
        const fallback = listItems.find((i) => i.id === id);
        if (!fallback) throw new Error('Missing gamebase item');
        return fetchDetail(fallback);
      }
      return fetchDetail(item);
    },
    commitUi: (bundle) => setMeta(bundle.meta),
    clearUi: () => {
      setMeta(null);
      setDetailLoading(false);
    },
    onSettle: () => setDetailSettleGen((g) => g + 1),
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
    setLoading: setDetailLoading,
  });

  useInteractionPause(Boolean(selectedId && selectedId !== contentId));

  // Step 5: poster → shell theme after content+fab settle (list + detail).
  useLatePosterShellTheme({
    settleGen: detailSettleGen,
    itemId: contentItem?.id,
    ensureTheme: () =>
      contentItem ? ensureGameTheme(contentItem) : Promise.resolve(null),
    setPosterTheme,
    setContentTheme,
  });

  const stageStyle = useMemo(
    () => (posterTheme ? (themeToStageCssVars(posterTheme) as CSSProperties) : undefined),
    [posterTheme]
  );


  const showStageDetail = Boolean(contentItem) && !(!isMobile && listLoading);

  const search = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setMsg('');
    try {
      const data = await api<{ results: SearchHit[] }>(
        `/api/gamebase/search?q=${encodeURIComponent(query.trim())}`
      );
      setHits(data.results || []);
      setSearchOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addHit = async (hit: SearchHit) => {
    setBusy(true);
    try {
      await api('/api/gamebase', {
        method: 'POST',
        body: JSON.stringify({
          title: hit.title,
          igdbId: hit.igdbId,
          year: hit.year,
          overview: hit.overview,
          coverUrl: hit.coverUrl,
          platforms: hit.platforms,
          genres: hit.genres,
          releaseDate: hit.releaseDate,
        }),
      });
      setSearchOpen(false);
      setQuery('');
      await load();
      setMsg(`Added ${hit.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    await api(`/api/gamebase/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (isMobile) setDetailOpen(false);
    await load();
  };

  const moveToGames = async (id: string) => {
    setBusy(true);
    try {
      await api(`/api/gamebase/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ forceQueue: true, forceComingSoon: false }),
      });
      setFilter('games');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const moveToComingSoon = async (id: string) => {
    setBusy(true);
    try {
      await api(`/api/gamebase/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ forceComingSoon: true, forceQueue: false }),
      });
      setFilter('coming');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const submitDone = async () => {
    if (!selected) return;
    const hours = Number(doneHours);
    if (!Number.isFinite(hours) || hours < 0) {
      setMsg('Enter hours played (0 or more)');
      return;
    }
    setBusy(true);
    try {
      await api(`/api/gamebase/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          completed: true,
          rating: doneRating,
          hoursPlayed: hours,
        }),
      });
      setDoneOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (id: string) => {
    setBusy(true);
    try {
      await api(`/api/gamebase/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ completed: false }),
      });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const persistOrder = async (ordered: GamebaseItem[]) => {
    setActive(ordered.map((item, idx) => ({ ...item, priority: idx + 1 })));
    try {
      await api('/api/gamebase/reorder', {
        method: 'PUT',
        body: JSON.stringify({ ids: ordered.map((i) => i.id) }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await load();
    }
  };

  const reorderByIds = (fromId: string, overId: string) => {
    if (!reorderMode || fromId === overId || !canReorderList) return;
    setActive((prev) => {
      const from = prev.findIndex((i) => i.id === fromId);
      const to = prev.findIndex((i) => i.id === overId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next.map((item, idx) => ({ ...item, priority: idx + 1 }));
    });
  };

  const finishDrag = () => {
    const id = dragId.current;
    dragId.current = null;
    setDraggingId(null);
    if (!id) return;
    void persistOrder(active);
  };

  const setItemPriority = async (id: string, raw: string) => {
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 1) {
      await load();
      return;
    }
    // Optimistic splice so 10→5 visibly takes slot 5 before the round-trip.
    if (filter === 'games') {
      setActive((prev) => {
        const from = prev.findIndex((i) => i.id === id);
        if (from < 0) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        if (!moved) return prev;
        const to = Math.min(Math.max(1, n), next.length + 1) - 1;
        next.splice(to, 0, moved);
        return next.map((item, idx) => ({ ...item, priority: idx + 1 }));
      });
    }
    try {
      await api(`/api/gamebase/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ priority: n }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await load();
    }
  };

  return (
    <div className="corkboard corkboard--split">
      {error ? <p className="error">{error}</p> : null}
      {msg ? <p className="muted">{msg}</p> : null}
      {!igdbOk ? (
        <p className="muted">Set IGDB_CLIENT_ID and IGDB_CLIENT_SECRET in .env to search games.</p>
      ) : null}
      <div className="chrome-toolbar upnext-toolbar">
        <div className="chrome-toolbar__tabs upnext-toolbar__tabs row">
          <Button size="small" variant={filter === 'games' ? 'gold' : 'default'} onClick={() => setFilter('games')}>
            Games
          </Button>
          <Button
            size="small"
            variant={filter === 'coming' ? 'gold' : 'default'}
            onClick={() => setFilter('coming')}
          >
            Coming Soon{comingSoon.length ? ` (${comingSoon.length})` : ''}
          </Button>
          <Button size="small" variant={filter === 'done' ? 'gold' : 'default'} onClick={() => setFilter('done')}>
            Done
          </Button>
        </div>
        <div className="chrome-toolbar__trailing upnext-toolbar__search row">
          <input
            className="cork-input cork-input--compact"
            value={query}
            placeholder="Search IGDB…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void search();
            }}
          />
          <Button size="small" variant="gold" disabled={busy || !igdbOk} onClick={() => void search()}>
            {busy ? '…' : 'Add'}
          </Button>
        </div>
      </div>

      <div
        className={`upnext-layout${isMobile ? ' upnext-layout--drawer' : ''}${reorderMode ? ' upnext-layout--reorder' : ''}`}
      >
        <aside className="upnext-rail">
          <ScrollJumpPane className="scroll-jump--fill upnext-rail__pane">
            <div className="upnext-rail__list">
              {isMobile && listLoading ? (
                <Loader label="Loading games…" />
              ) : (
                <>
                  {listItems.map((item) => (
                    <div
                      key={item.id}
                      className={[
                        'upnext-rail__item',
                        selectedId === item.id && !reorderMode ? 'upnext-rail__item--active' : '',
                        draggingId === item.id ? 'upnext-rail__item--dragging' : '',
                        reorderMode ? 'upnext-rail__item--reorder' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-gamebase-id={item.id}
                    >
                      {reorderMode && canReorderList ? (
                        <button
                          type="button"
                          className="upnext-rail__main upnext-rail__main--drag"
                          onPointerDown={(e) => {
                            movedRef.current = false;
                            dragId.current = item.id;
                            setDraggingId(item.id);
                            (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
                          }}
                          onPointerMove={(e) => {
                            if (!dragId.current || e.buttons === 0) return;
                            movedRef.current = true;
                            const el = document.elementFromPoint(e.clientX, e.clientY);
                            const row = el?.closest('[data-gamebase-id]') as HTMLElement | null;
                            const overId = row?.dataset.gamebaseId;
                            if (overId) reorderByIds(dragId.current, overId);
                          }}
                          onPointerUp={() => {
                            if (movedRef.current) finishDrag();
                            else {
                              dragId.current = null;
                              setDraggingId(null);
                            }
                          }}
                          onPointerCancel={() => {
                            dragId.current = null;
                            setDraggingId(null);
                            movedRef.current = false;
                          }}
                        >
                          <span className="upnext-rail__num upnext-rail__num--static">{item.priority}</span>
                          <span className="upnext-rail__text">
                            <span className="upnext-rail__title">{item.title}</span>
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="upnext-rail__main"
                          onClick={() => {
                            setSelectedId(item.id);
                          }}
                        >
                          {showPriority ? (
                            priorityEditable ? (
                              <input
                                className="upnext-rail__priority"
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                aria-label={`Priority for ${item.title}`}
                                defaultValue={item.priority}
                                key={`${item.id}-${item.priority}`}
                                onClick={(e) => e.stopPropagation()}
                                onPointerDown={(e) => e.stopPropagation()}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void setItemPriority(item.id, (e.target as HTMLInputElement).value);
                                    (e.target as HTMLInputElement).blur();
                                  }
                                }}
                                onBlur={(e) => {
                                  if (String(item.priority) !== e.target.value.trim()) {
                                    void setItemPriority(item.id, e.target.value);
                                  }
                                }}
                              />
                            ) : (
                              <span className="upnext-rail__num">{item.priority}</span>
                            )
                          ) : (
                            <span className="upnext-rail__num upnext-rail__num--date" aria-hidden>
                              ·
                            </span>
                          )}
                          <span className="upnext-rail__text">
                            <span className="upnext-rail__title">{item.title}</span>
                            {filter === 'coming' && (item.nextDate || item.releaseDate) ? (
                              <span className="upnext-rail__focus">
                                {item.nextDate || item.releaseDate}
                              </span>
                            ) : filter === 'done' && item.rating != null ? (
                              <span className="upnext-rail__focus">
                                {'★'.repeat(Math.round(item.rating))}
                                {item.hoursPlayed != null ? ` · ${item.hoursPlayed}h` : ''}
                              </span>
                            ) : null}
                          </span>
                        </button>
                      )}
                      {!reorderMode ? (
                        <button
                          type="button"
                          className="upnext-rail__remove"
                          aria-label={`Remove ${item.title}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void remove(item.id);
                          }}
                        >
                          ×
                        </button>
                      ) : (
                        <span className="upnext-rail__drag-hint" aria-hidden>
                          ⇅
                        </span>
                      )}
                    </div>
                  ))}
                  {!listItems.length ? <p className="muted">Nothing here yet.</p> : null}
                  {reorderMode ? (
                    <p className="upnext-rail__hint">Drag items to set order</p>
                  ) : filter === 'coming' ? (
                    <p className="upnext-rail__hint">Sorted by release date</p>
                  ) : canReorderList ? (
                    <p className="upnext-rail__hint">Edit # or tap Reorder to drag</p>
                  ) : null}
                </>
              )}
            </div>
          </ScrollJumpPane>
          {canReorderList ? (
            <div className="upnext-rail__footer">
              <Button
                size="small"
                variant={reorderMode ? 'gold' : 'default'}
                className="upnext-rail__reorder"
                onClick={() => setReorderMode((v) => !v)}
              >
                {reorderMode ? 'Done' : 'Reorder'}
              </Button>
            </div>
          ) : null}
        </aside>

        {isMobile ? (
          <button
            type="button"
            className={[
              'detail-fab',
              'upnext-detail-fab',
              detailOpen ? 'detail-fab--open upnext-detail-fab--open' : 'upnext-detail-fab--docked',
              detailFabDock.phaseClass,
            ]
              .filter(Boolean)
              .join(' ')}
            style={detailOpen ? undefined : detailFabDock.style}
            aria-label={detailOpen ? 'Close details' : 'Open details'}
            aria-expanded={detailOpen}
            disabled={!listItems.length}
            onClick={() => setDetailOpen((v) => !v)}
          >
            <span className="detail-fab__chevron upnext-detail-fab__chevron" aria-hidden />
          </button>
        ) : null}

        <div
          className={[
            'upnext-stage-wrap',
            isMobile ? 'upnext-stage-wrap--drawer' : '',
            isMobile && detailOpen ? 'upnext-stage-wrap--open' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-hidden={isMobile && !detailOpen}
        >
          {!listLoading && !detailLoading && contentItem && showPriority && !reorderMode && (!isMobile || detailOpen) ? (
            <div className="upnext-rank-badge" aria-label={`Priority ${contentItem.priority}`}>
              {contentItem.priority}
            </div>
          ) : null}
          <div className={`upnext-stage${posterTheme ? ' upnext-stage--themed' : ''}`} style={stageStyle}>
            <ScrollJumpPane className="scroll-jump--fill">
              {showStageLoader ? (
                <Loader overlay label={listLoading && !isMobile ? 'Loading games…' : 'Loading…'} />
              ) : null}
              {showStageDetail && contentItem ? (
                <Reveal key={contentItem.id} className="upnext-detail">
                  {contentItem.coverUrl || meta?.coverUrl ? (
                    <ResponsiveImg
                      className="upnext-detail__poster"
                      src={
                        proxyMediaUrl(meta?.coverUrl || contentItem.coverUrl) ||
                        meta?.coverUrl ||
                        contentItem.coverUrl ||
                        ''
                      }
                      preset="posterDetail"
                      alt=""
                      loading="eager"
                    />
                  ) : (
                    <div className="upnext-detail__poster upnext-detail__poster--ph" />
                  )}
                  <div className="upnext-detail__body">
                    <h3>
                      {contentItem.title}
                      {contentItem.year ? ` (${contentItem.year})` : ''}
                    </h3>
                    <div className="muted">
                      Game
                      {contentItem.releaseDate || meta?.releaseDate
                        ? ` · ${contentItem.releaseDate || meta?.releaseDate}`
                        : ''}
                      {filter === 'done' && contentItem.rating != null
                        ? ` · ${contentItem.rating}★`
                        : ''}
                      {filter === 'done' && contentItem.hoursPlayed != null
                        ? ` · ${contentItem.hoursPlayed}h`
                        : ''}
                    </div>
                    {genres.length ? (
                      <div className="upnext-detail__genres">{genres.join(' · ')}</div>
                    ) : null}

                    {platformChips.length ? (
                      <div className="provider-row" aria-label="Platforms">
                        {platformChips.map((chip) => (
                          <span
                            key={chip.slug}
                            className="provider-chip provider-chip--disabled"
                            title={chip.names.join(' · ')}
                            aria-label={chip.label}
                          >
                            <PlatformIcon def={chip} size={30} />
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <div ref={overviewSlotRef} className="upnext-detail__overview-slot">
                      <p ref={overviewRef} className="upnext-detail__overview">
                        {overviewText || 'No synopsis.'}
                      </p>
                    </div>

                    <div className="upnext-actions">
                      {filter === 'done' ? (
                        <Button size="small" onClick={() => void restore(contentItem.id)}>
                          Restore
                        </Button>
                      ) : filter === 'coming' ? (
                        <Button
                          size="small"
                          variant="gold"
                          disabled={busy}
                          onClick={() => void moveToGames(contentItem.id)}
                        >
                          Move to Games
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="small"
                            variant="gold"
                            onClick={() => {
                              setDoneRating(5);
                              setDoneHours('0');
                              setDoneOpen(true);
                            }}
                          >
                            Done
                          </Button>
                          <Button
                            size="small"
                            disabled={busy}
                            onClick={() => void moveToComingSoon(contentItem.id)}
                          >
                            Move to Coming Soon
                          </Button>
                        </>
                      )}
                      <Button size="small" variant="danger" onClick={() => void remove(contentItem.id)}>
                        Remove
                      </Button>
                    </div>
                  </div>
                </Reveal>
              ) : !showStageLoader ? (
                <p className="muted">Select a game from the list.</p>
              ) : null}
            </ScrollJumpPane>
          </div>
        </div>
      </div>

      {searchOpen ? (
        <div className="modal-backdrop">
          <div className="modal modal--wide">
            <h3>Pick a game</h3>
            <ScrollJumpPane className="scroll-jump--modal" style={{ maxHeight: 280 }}>
              <div className="cork-grid">
                {hits.map((hit) => (
                  <button
                    key={hit.igdbId}
                    type="button"
                    className="cork-card cork-card--pick"
                    onClick={() => void addHit(hit)}
                  >
                    {hit.coverUrl ? (
                      <ResponsiveImg
                        src={proxyMediaUrl(hit.coverUrl) || hit.coverUrl}
                        preset="searchPoster"
                        alt=""
                      />
                    ) : (
                      <div className="cork-card__ph" />
                    )}
                    <span>
                      {hit.title}
                      {hit.year ? ` (${hit.year})` : ''}
                    </span>
                  </button>
                ))}
                {!hits.length ? <p className="muted">No results.</p> : null}
              </div>
            </ScrollJumpPane>
            <div className="row" style={{ marginTop: 10 }}>
              <Button size="small" onClick={() => setSearchOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {doneOpen && selected ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Mark done</h3>
            <p className="muted">{selected.title}</p>
            <label className="gamebase-done-label">Rating</label>
            <StarRating value={doneRating} onChange={setDoneRating} />
            <label className="gamebase-done-label" htmlFor="gamebase-hours">
              Hours played
            </label>
            <input
              id="gamebase-hours"
              className="cork-input"
              type="number"
              inputMode="decimal"
              min={0}
              step={0.5}
              value={doneHours}
              onChange={(e) => setDoneHours(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submitDone();
                }
              }}
            />
            <div className="row" style={{ marginTop: 12 }}>
              <Button size="small" variant="gold" disabled={busy} onClick={() => void submitDone()}>
                Confirm
              </Button>
              <Button size="small" onClick={() => setDoneOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
