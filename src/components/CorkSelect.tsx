import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type CorkSelectOption = { value: string; label: string };

type Props = {
  id?: string;
  value: string;
  options: CorkSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
};

/**
 * Themed select with a portaled menu.
 * Native <select> popups mis-position under CSS transform / overflow ancestors
 * (Reveal animations, Up Next drawers) on Chromium kiosk + mobile.
 */
export default function CorkSelect({
  id,
  value,
  options,
  onChange,
  className = '',
  disabled = false,
  'aria-label': ariaLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0, maxHeight: 220 });

  const selected = options.find((o) => o.value === value);

  const updatePos = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const gap = 4;
    const maxH = Math.min(220, window.innerHeight - 16);
    const spaceBelow = window.innerHeight - r.bottom - gap - 8;
    const spaceAbove = r.top - gap - 8;
    const openUp = spaceBelow < Math.min(maxH, options.length * 34 + 8) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(80, Math.min(maxH, openUp ? spaceAbove : spaceBelow));
    const width = Math.max(r.width, 140);
    let left = r.left;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    if (left < 8) left = 8;
    setPos({
      top: openUp ? Math.max(8, r.top - maxHeight - gap) : r.bottom + gap,
      left,
      width,
      maxHeight,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: Event) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onReposition = () => updatePos();
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('pointerdown', onDoc);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, options.length]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        id={id}
        className={`cork-select${open ? ' cork-select--open' : ''}${className ? ` ${className}` : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="cork-select__value">{selected?.label || '—'}</span>
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={listId}
              className="cork-select__menu"
              role="listbox"
              style={{
                top: pos.top,
                left: pos.left,
                minWidth: pos.width,
                maxHeight: pos.maxHeight,
              }}
            >
              {options.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={o.value === value}
                  className={`cork-select__option${o.value === value ? ' cork-select__option--active' : ''}`}
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
