import { ReactNode } from 'react';
import Button from './Button';
import HeaderClock from './HeaderClock';
import ScrollJumpPane from './ScrollJumpPane';
import { KIOSK_MQ, useMediaQuery } from '../lib/useMediaQuery';

type Props = {
  title: string;
  children: ReactNode;
  fallbackUrl?: string;
  fallbackLabel?: string;
  actions?: ReactNode;
  /** Content between header and body (pinned; not part of body scroll). */
  belowHeader?: ReactNode;
  /** Bleed body to panel edges (header stays padded). */
  flushBody?: boolean;
  /** Hide ▲/▼ jump buttons; keep the touch-scroll viewport (tap+drag). */
  disableScrollJump?: boolean;
  className?: string;
};

export default function Panel({
  title,
  children,
  fallbackUrl,
  fallbackLabel = 'Open full app',
  actions,
  belowHeader,
  flushBody = false,
  disableScrollJump = false,
  className = '',
}: Props) {
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const classes = [
    'panel',
    flushBody ? 'panel--flush-body' : '',
    belowHeader ? 'panel--with-below' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className={classes}>
      <header className="panel__header">
        <div className="panel__heading">
          <h2 className="panel__title">{title}</h2>
          {isKiosk ? <HeaderClock className="header-clock--panel" /> : null}
        </div>
        <div className="row">
          {actions}
          {fallbackUrl ? (
            <Button size="small" onClick={() => { window.location.href = fallbackUrl; }}>
              {fallbackLabel}
            </Button>
          ) : null}
        </div>
      </header>
      {belowHeader ? <div className="panel__below">{belowHeader}</div> : null}
      <div className={`panel__body${flushBody ? ' panel__body--flush' : ''}`}>
        {flushBody ? (
          children
        ) : (
          <ScrollJumpPane className="scroll-jump--fill" disableJumps={disableScrollJump}>
            {children}
          </ScrollJumpPane>
        )}
      </div>
    </section>
  );
}
