import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import WizardShell from './WizardShell';

type Props = {
  title: string;
  step: number;
  stepCount: number;
  onClose: () => void;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  busy?: boolean;
  children: ReactNode;
};

export default function WizardModal({
  title,
  step,
  stepCount,
  onClose,
  onBack,
  onNext,
  nextLabel = 'Next',
  nextDisabled,
  busy,
  children,
}: Props) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;

  return createPortal(
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal modal--wide wizard-modal"
        role="dialog"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <WizardShell
          title={title}
          step={step}
          stepCount={stepCount}
          onBack={onBack}
          onNext={onNext}
          nextLabel={nextLabel}
          nextDisabled={nextDisabled}
          busy={busy}
          onCancel={onClose}
        >
          {children}
        </WizardShell>
      </div>
    </div>,
    document.body
  );
}
