type Props = {
  label?: string;
  /** Fill parent and center (overlays). */
  overlay?: boolean;
  className?: string;
};

export default function Loader({ label = 'Loading…', overlay = false, className = '' }: Props) {
  return (
    <div
      className={['loader', overlay ? 'loader--overlay' : '', className].filter(Boolean).join(' ')}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <span className="loader__ring" aria-hidden />
      {label ? <span className="loader__label">{label}</span> : null}
    </div>
  );
}
