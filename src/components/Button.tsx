import { ReactNode, ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'gold' | 'danger';
  size?: 'default' | 'small';
  children: ReactNode;
};

export default function Button({ variant = 'default', size = 'default', className = '', children, ...props }: Props) {
  const classes = [
    'btn',
    variant === 'gold' ? 'btn--gold' : '',
    variant === 'danger' ? 'btn--danger' : '',
    size === 'small' ? 'btn--small' : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <button type="button" className={classes} {...props}>
      {children}
    </button>
  );
}
