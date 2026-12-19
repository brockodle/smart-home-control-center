import { useMemo } from 'react';
import Button from '../../components/Button';
import NowPlayingTitle from '../../components/NowPlayingTitle';
import ResponsiveImg from '../../components/ResponsiveImg';
import { PlayPauseIcon } from '../../components/MediaIcons';
import { api } from '../../lib/api';
import {
  entityPictureUrl,
  estimatedMediaPosition,
  formatAppLabel,
  formatMediaTime,
  mediaDeviceLabel,
  mediaDisplaySubtitle,
  mediaDisplayTitle,
  mediaSubtitle,
  selectNowPlaying,
  useNowPlaying,
} from '../../lib/nowPlaying';
import {
  categorizeMediaPlayer,
  type MediaPlayerCategory,
} from '../../lib/mediaPlayerSpeakers';
import { DOMAIN_GROUPS, isUnavailable, type HaEntity } from './haTypes';

export default function ControlsTab({
  entities,
  preferredMediaPlayer,
  mediaAllowlist,
  error,
  hint,
  query,
  onQuery,
  onRefresh,
}: {
  entities: HaEntity[];
  preferredMediaPlayer?: string | null;
  mediaAllowlist?: string[] | null;
  error: string;
  hint: string;
  query: string;
  onQuery: (q: string) => void;
  onRefresh: () => void;
}) {
  const { meta, nowPlaying, nowPlayingOverrideId, setNowPlayingOverride, networkAllowed } =
    useNowPlaying();
  const callService = async (domain: string, service: string, body: Record<string, unknown>) => {
    await api(`/api/ha/services/${domain}/${service}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    onRefresh();
  };

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    const list = entities.filter((e) => e.domain !== 'camera');
    if (!q) return list;
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.entity_id.toLowerCase().includes(q) ||
        e.domain.toLowerCase().includes(q)
    );
  }, [entities, q]);

  const byDomain = useMemo(() => {
    const map = new Map<string, HaEntity[]>();
    for (const e of filtered) {
      const list = map.get(e.domain) || [];
      list.push(e);
      map.set(e.domain, list);
    }
    return map;
  }, [filtered]);

  // Local preview when global NP is idle — still respect allowlist + auto tiers.
  const preferredId = preferredMediaPlayer || 'media_player.game_room_rivendell';
  const localNowPlaying =
    nowPlaying ||
    selectNowPlaying(byDomain.get('media_player') || [], {
      preferredId,
      allowlist: mediaAllowlist?.length ? mediaAllowlist : null,
      overrideId: nowPlayingOverrideId,
    });

  const renderToggle = (e: HaEntity) => {
    const dead = isUnavailable(e);
    const on = !dead && (e.state === 'on' || e.state === 'unlocked' || e.state === 'open');
    return (
      <button
        key={e.entity_id}
        type="button"
        className={`entity-btn ${on ? 'entity-btn--on' : ''}${dead ? ' entity-btn--unavailable' : ''}`}
        disabled={dead}
        title={dead ? `${e.entity_id} is ${e.state}` : e.entity_id}
        onClick={() => {
          if (dead) return;
          callService(e.domain, 'toggle', { entity_id: e.entity_id });
        }}
      >
        <strong>{e.name}</strong>
        <div className="muted">{e.state}</div>
      </button>
    );
  };

  const renderCover = (e: HaEntity) => (
    <div key={e.entity_id} className="entity-btn">
      <strong>{e.name}</strong>
      <div className="muted">{e.state}{typeof e.attributes?.current_position === 'number' ? ` · ${e.attributes.current_position}%` : ''}</div>
      <div className="row" style={{ marginTop: 8 }}>
        <Button size="small" onClick={() => callService('cover', 'open_cover', { entity_id: e.entity_id })}>Open</Button>
        <Button size="small" onClick={() => callService('cover', 'stop_cover', { entity_id: e.entity_id })}>Stop</Button>
        <Button size="small" onClick={() => callService('cover', 'close_cover', { entity_id: e.entity_id })}>Close</Button>
      </div>
    </div>
  );

  const renderClimate = (e: HaEntity) => {
    const temp = e.attributes?.temperature ?? e.attributes?.current_temperature;
    const modes = (e.attributes?.hvac_modes || []).filter((m) => m !== 'off').slice(0, 4);
    return (
      <div key={e.entity_id} className="entity-btn">
        <strong>{e.name}</strong>
        <div className="muted">
          {e.state}
          {typeof temp === 'number' ? ` · ${temp}°` : ''}
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <Button
            size="small"
            onClick={() =>
              callService('climate', 'set_temperature', {
                entity_id: e.entity_id,
                temperature: Number(temp || 70) - 1,
              })
            }
          >
            −
          </Button>
          <Button
            size="small"
            onClick={() =>
              callService('climate', 'set_temperature', {
                entity_id: e.entity_id,
                temperature: Number(temp || 70) + 1,
              })
            }
          >
            +
          </Button>
          {modes.slice(0, 2).map((mode) => (
            <Button
              key={mode}
              size="small"
              onClick={() => callService('climate', 'set_hvac_mode', { entity_id: e.entity_id, hvac_mode: mode })}
            >
              {mode}
            </Button>
          ))}
        </div>
      </div>
    );
  };

  const renderMedia = (e: HaEntity) => {
    const attrs = e.attributes;
    const title = attrs?.media_title || '';
    const sub = mediaSubtitle(attrs);
    const duration = Number(attrs?.media_duration || 0);
    const pos = estimatedMediaPosition(attrs, e.state);
    const pct = duration > 0 ? Math.min(100, (pos / duration) * 100) : 0;
    const vol = typeof attrs?.volume_level === 'number' ? attrs.volume_level : null;
    const art = attrs?.entity_picture
      ? entityPictureUrl(e.entity_id, `${e.entity_id}|${attrs.media_title || ''}|${attrs.entity_picture}`)
      : null;

    const isHomeCinema = e.entity_id.startsWith('home_cinema:');
    const lastTitle = isHomeCinema && e.state === 'idle' ? attrs?.hc_last_title : null;
    const pinned = nowPlayingOverrideId === e.entity_id;
    const isActiveNp = localNowPlaying?.entity_id === e.entity_id;
    const cardClass = [
      'entity-btn',
      'media-card',
      pinned ? 'media-card--np-override' : '',
      isActiveNp ? 'media-card--np-active' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div key={e.entity_id} className={cardClass}>
        <div className="media-card__top">
          {art ? (
            <ResponsiveImg className="media-card__art" src={art} preset="cardArt" alt="" />
          ) : (
            <div className="media-card__art media-card__art--ph" />
          )}
          <div className="media-card__meta">
            <strong>
              {mediaDeviceLabel({
                entity_id: e.entity_id,
                domain: 'media_player',
                state: e.state,
                name: e.name,
                attributes: e.attributes,
              })}
            </strong>
            <div className="muted">
              {e.state}
              {attrs?.app_name || attrs?.source
                ? ` · ${formatAppLabel(attrs.app_name || attrs.source)}`
                : ''}
              {pinned ? ' · Pinned' : isActiveNp ? ' · Now Playing' : ''}
            </div>
            {title ? <div className="media-card__title">{title}</div> : null}
            {lastTitle && !title ? <div className="muted">Last: {String(lastTitle)}</div> : null}
            {isHomeCinema && (attrs?.media_season != null || attrs?.media_episode_title) ? (
              <div className="muted">
                {attrs?.media_season != null && attrs?.media_episode != null
                  ? `S${String(attrs.media_season).padStart(2, '0')}E${String(attrs.media_episode).padStart(2, '0')}`
                  : ''}
                {attrs?.media_episode_title
                  ? `${attrs?.media_season != null ? ' · ' : ''}${attrs.media_episode_title}`
                  : ''}
                {attrs?.hc_ending ? ' · ending' : ''}
              </div>
            ) : null}
            {sub ? <div className="muted">{formatAppLabel(sub)}</div> : null}
          </div>
        </div>
        {(!isHomeCinema || e.state === 'playing' || e.state === 'paused') && (duration > 0 || title) ? (
          <div className="media-progress">
            <div className="media-progress__bar">
              <div className="media-progress__fill" style={{ width: `${pct}%` }} />
            </div>
            <div className="media-progress__times">
              <span>{formatMediaTime(pos)}</span>
              <span>{duration > 0 ? formatMediaTime(duration) : ''}</span>
            </div>
          </div>
        ) : null}
        <div className="row" style={{ marginTop: 8 }}>
          {isHomeCinema ? null : (
            <>
              <Button size="small" onClick={() => callService('media_player', 'turn_on', { entity_id: e.entity_id })}>On</Button>
              <Button size="small" onClick={() => callService('media_player', 'turn_off', { entity_id: e.entity_id })}>Off</Button>
              <Button
                size="small"
                className="btn--icon"
                aria-label={e.state === 'playing' ? 'Pause' : 'Play'}
                onClick={() => callService('media_player', 'media_play_pause', { entity_id: e.entity_id })}
              >
                <PlayPauseIcon playing={e.state === 'playing'} />
              </Button>
              <Button
                size="small"
                onClick={() =>
                  callService('media_player', 'volume_set', {
                    entity_id: e.entity_id,
                    volume_level: Math.max(0, (vol ?? 0.5) - 0.05),
                  })
                }
              >
                Vol−
              </Button>
              <Button
                size="small"
                onClick={() =>
                  callService('media_player', 'volume_set', {
                    entity_id: e.entity_id,
                    volume_level: Math.min(1, (vol ?? 0.5) + 0.05),
                  })
                }
              >
                Vol+
              </Button>
            </>
          )}
          <Button
            size="small"
            variant={pinned ? 'gold' : 'default'}
            onClick={() => setNowPlayingOverride(pinned ? null : e.entity_id)}
          >
            {pinned ? 'Auto' : 'Now Playing'}
          </Button>
        </div>
      </div>
    );
  };

  const empty = filtered.length === 0;

  return (
    <>
      {error ? <p className="error">{error}</p> : null}
      {hint ? <p className="error">{hint}</p> : null}
      <div className="chrome-toolbar smart-toolbar">
        <div className="chrome-toolbar__trailing smart-toolbar__row row">
          <input
            className="cork-input cork-input--compact"
            value={query}
            placeholder="Search devices…"
            onChange={(e) => onQuery(e.target.value)}
          />
          <span className="muted">{filtered.length} devices</span>
        </div>
      </div>

      {networkAllowed && localNowPlaying ? (
        <div className="now-playing">
          {localNowPlaying.attributes?.entity_picture ? (
            <ResponsiveImg
              className="now-playing__art"
              src={entityPictureUrl(
                localNowPlaying.entity_id,
                `${localNowPlaying.entity_id}|${localNowPlaying.attributes?.media_title || ''}|${localNowPlaying.attributes?.entity_picture || ''}`
              )}
              preset="cardArt"
              alt=""
            />
          ) : (
            <div className="now-playing__art now-playing__art--ph" />
          )}
          <div className="now-playing__body">
            <div className="muted">
              Now playing · {mediaDeviceLabel(localNowPlaying)}
              {nowPlayingOverrideId === localNowPlaying.entity_id ? ' · Pinned' : ''}
            </div>
            <NowPlayingTitle title={mediaDisplayTitle(localNowPlaying)} meta={meta} as="strong" />
            <div className="muted">{mediaDisplaySubtitle(localNowPlaying)}</div>
            {Number(localNowPlaying.attributes?.media_duration || 0) > 0 ? (
              <div className="media-progress" style={{ marginTop: 6 }}>
                <div className="media-progress__bar">
                  <div
                    className="media-progress__fill"
                    style={{
                      width: `${Math.min(
                        100,
                        (estimatedMediaPosition(localNowPlaying.attributes, localNowPlaying.state) /
                          Number(localNowPlaying.attributes?.media_duration || 1)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
          <Button
            size="small"
            variant="gold"
            className="btn--icon"
            aria-label={localNowPlaying.state === 'paused' ? 'Play' : 'Pause'}
            onClick={() =>
              callService('media_player', 'media_play_pause', {
                entity_id: localNowPlaying.entity_id,
              })
            }
          >
            <PlayPauseIcon playing={localNowPlaying.state !== 'paused'} />
          </Button>
          {nowPlayingOverrideId ? (
            <Button size="small" onClick={() => setNowPlayingOverride(null)}>
              Auto
            </Button>
          ) : null}
        </div>
      ) : null}

      {empty && !hint ? <p className="muted">No devices found from Home Assistant.</p> : null}

      <div className="stack">
        {DOMAIN_GROUPS.map((group) => {
          const items = group.domains.flatMap((d) => byDomain.get(d) || []);
          if (!items.length) return null;

          if (group.key === 'media') {
            const MEDIA_CATS: Array<{ key: MediaPlayerCategory; label: string }> = [
              { key: 'tv', label: 'TVs' },
              { key: 'smart_display', label: 'Displays' },
              { key: 'speaker', label: 'Speakers' },
              { key: 'other', label: 'Other players' },
            ];
            const byCat = new Map<MediaPlayerCategory, typeof items>();
            for (const e of items) {
              const cat = categorizeMediaPlayer(
                e.entity_id,
                e.name || '',
                e.attributes?.device_class
              );
              if (cat === 'junk') continue;
              const list = byCat.get(cat) || [];
              list.push(e);
              byCat.set(cat, list);
            }
            return (
              <section key={group.key} className="entity-section">
                <h3 className="entity-section__title">{group.label}</h3>
                <div className="stack">
                  {MEDIA_CATS.map((cat) => {
                    const catItems = byCat.get(cat.key);
                    if (!catItems?.length) return null;
                    return (
                      <div key={cat.key}>
                        <h4 className="entity-section__subtitle muted">{cat.label}</h4>
                        <div className="entity-grid">{catItems.map((e) => renderMedia(e))}</div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          }

          return (
            <section key={group.key} className="entity-section">
              <h3 className="entity-section__title">{group.label}</h3>
              {group.key === 'scenes' ? (
                <div className="row">
                  {items.map((e) => (
                    <Button key={e.entity_id} variant="gold" onClick={() => callService('scene', 'turn_on', { entity_id: e.entity_id })}>
                      {e.name}
                    </Button>
                  ))}
                </div>
              ) : (
                <div className="entity-grid">
                  {items.map((e) => {
                    if (e.domain === 'media_player') return renderMedia(e);
                    if (e.domain === 'cover' || e.domain === 'valve') return renderCover(e);
                    if (e.domain === 'climate') return renderClimate(e);
                    if (e.domain === 'fan') {
                      const on = e.state === 'on';
                      return (
                        <button
                          key={e.entity_id}
                          type="button"
                          className={`entity-btn ${on ? 'entity-btn--on' : ''}`}
                          onClick={() => callService('fan', 'toggle', { entity_id: e.entity_id })}
                        >
                          <strong>{e.name}</strong>
                          <div className="muted">{e.state}</div>
                        </button>
                      );
                    }
                    if (e.domain === 'lock') {
                      const locked = e.state === 'locked';
                      return (
                        <div key={e.entity_id} className="entity-btn">
                          <strong>{e.name}</strong>
                          <div className="muted">{e.state}</div>
                          <div className="row" style={{ marginTop: 8 }}>
                            <Button size="small" onClick={() => callService('lock', locked ? 'unlock' : 'lock', { entity_id: e.entity_id })}>
                              {locked ? 'Unlock' : 'Lock'}
                            </Button>
                          </div>
                        </div>
                      );
                    }
                    return renderToggle(e);
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
