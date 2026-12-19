import { type CSSProperties, type ReactNode } from 'react';
import { usePaintReady } from '../lib/usePaintReady';

type Props = {
  children: ReactNode;
  className?: string;
  /** Stagger direct children via --reveal-i (set on children) or nth-child fallback. */
  cascade?: boolean;
  /** When false, stay hidden (e.g. wait for data). */
  when?: boolean;
  style?: CSSProperties;
};

/** Fades content in after paint; optional cascade for hub-style grids. */
export default function Reveal({
  children,
  className = '',
  cascade = false,
  when = true,
  style,
}: Props) {
  const painted = usePaintReady(when);
  const ready = when && painted;
  const classes = [
    'reveal',
    cascade ? 'reveal--cascade' : '',
    ready ? 'reveal--ready' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} style={style} data-reveal={ready ? 'ready' : 'pending'}>
      {children}
    </div>
  );
}
