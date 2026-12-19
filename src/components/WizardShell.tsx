import type { ReactNode } from 'react';
import Button from './Button';

type Props = {
  title: string;
  step: number;
  stepCount: number;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  busy?: boolean;
  onCancel?: () => void;
  cancelLabel?: string;
  showCancel?: boolean;
  className?: string;
  children: ReactNode;
};

export default function WizardShell({
  title,
  step,
  stepCount,
  onBack,
  onNext,
  nextLabel = 'Next',
  nextDisabled,
  busy,
  onCancel,
  cancelLabel = 'Cancel',
  showCancel = true,
  className = '',
  children,
}: Props) {
  return (
    <div className={['wizard-shell', className].filter(Boolean).join(' ')}>
      <div className="wizard-modal__head">
        <h3>{title}</h3>
        <div className="wizard-modal__dots" aria-hidden>
          {Array.from({ length: stepCount }, (_, i) => (
            <span
              key={i}
              className={`wizard-modal__dot${i === step ? ' wizard-modal__dot--active' : ''}${
                i < step ? ' wizard-modal__dot--done' : ''
              }`}
            />
          ))}
        </div>
      </div>
      <div className="wizard-modal__body">{children}</div>
      <div className="wizard-modal__foot row">
        {onBack && step > 0 ? (
          <Button disabled={busy} onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <div className="row" style={{ marginLeft: 'auto' }}>
          {showCancel && onCancel ? (
            <Button disabled={busy} onClick={onCancel}>
              {cancelLabel}
            </Button>
          ) : null}
          {onNext ? (
            <Button variant="gold" disabled={busy || nextDisabled} onClick={onNext}>
              {busy ? 'Working…' : nextLabel}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
