import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Button from './Button';
import ScrollJumpPane from './ScrollJumpPane';
import ResponsiveImg from './ResponsiveImg';
import { proxyMediaUrl } from '../lib/mediaUrl';
import { MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';

export type TitleSearchHit = {
  title: string;
  year?: number | string | null;
  overview?: string | null;
  posterUrl?: string | null;
  type?: string;
  source?: string;
  subtitle?: string | null;
  matchedAs?: string | null;
  nextAir?: { label?: string; airDate?: string } | null;
  streaming?: { label?: string; releaseDate?: string } | null;
  key: string;
};

type Props = {
  title?: string;
  hits: TitleSearchHit[];
  searching?: boolean;
  busy?: boolean;
  emptyLabel?: string;
  onClose: () => void;
  onPick: (key: string) => void;
  footer?: ReactNode;
};

/** Shared Up Next–style cork-grid search modal (portaled to document.body). */
export default function TitleSearchModal({
  title = 'Pick a title',
  hits,
  searching,
  busy,
  emptyLabel = 'No results',
  onClose,
  onPick,
  footer,
}: Props) {
  const isMobile = useMediaQuery(MOBILE_MQ);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;

  return createPortal(
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal modal--wide modal--title-search"
        role="dialog"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <h3>{title}</h3>
        {searching ? <p className="muted">Searching…</p> : null}
        <ScrollJumpPane
          className="scroll-jump--modal title-search__scroll"
          style={{ maxHeight: isMobile ? undefined : 280 }}
          disableJumps={isMobile}
        >
          <div className="cork-grid">
            {hits.map((hit) => (
              <button
                key={hit.key}
                type="button"
                className="cork-card cork-card--pick"
                disabled={busy}
                onClick={() => onPick(hit.key)}
              >
                {hit.posterUrl ? (
                  <ResponsiveImg
                    src={proxyMediaUrl(hit.posterUrl) || hit.posterUrl}
                    preset="searchPoster"
                    alt=""
                  />
                ) : (
                  <div className="cork-card__ph" />
                )}
                <div className="cork-card__body">
                  <strong>
                    {hit.title}
                    {hit.year ? ` (${hit.year})` : ''}
                  </strong>
                  <div className="cork-card__meta">
                    {hit.type === 'tv'
                      ? 'TV'
                      : hit.type === 'movie'
                        ? 'Movie'
                        : hit.type === 'youtube'
                          ? 'YouTube'
                          : hit.type === 'audiobook'
                            ? 'Audiobook'
                            : hit.type === 'music'
                              ? 'Music'
                              : hit.type || ''}
                    {hit.source ? ` · ${hit.source}` : ''}
                    {hit.subtitle ? ` · ${hit.subtitle}` : ''}
                    {hit.matchedAs ? ` · matched “${hit.matchedAs}”` : ''}
                  </div>
                  {hit.nextAir?.label ? (
                    <div className="cork-card__next" title={hit.nextAir.airDate}>
                      Next: {hit.nextAir.label}
                    </div>
                  ) : hit.streaming?.label ? (
                    <div className="cork-card__next" title={hit.streaming.releaseDate}>
                      {hit.streaming.label}
                    </div>
                  ) : null}
                  {hit.overview ? <p>{hit.overview}</p> : null}
                </div>
              </button>
            ))}
            {!searching && !hits.length ? <p>{emptyLabel}</p> : null}
          </div>
        </ScrollJumpPane>
        <div className="row title-search__footer">
          {footer}
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
