import React from 'react';

/** The one panel for a page's loading and empty states, and for a card grid's failed load. */
export const NOTICE_PANEL = 'mx-auto max-w-lg space-y-4 rounded-xl border border-outline-variant bg-surface-container-low p-8 py-16 text-center shadow-xl';
/** The panel's one way forward. */
export const NOTICE_PRIMARY_BUTTON = 'rounded-xl bg-primary-container px-5 py-2.5 text-caption font-bold text-on-primary-container shadow-lg transition hover:bg-primary cursor-pointer';

export interface StatusBannerProps {
  variant: 'loading' | 'empty' | 'error' | 'warning';
  message: string;
  title?: string;
  action?: {
    label: string;
    onClick?: () => void;
    /** A link instead of a button, for an action that leaves the page (for example Sign in). */
    href?: string;
  };
  onDismiss?: () => void;
  className?: string;
}

export const StatusBanner: React.FC<StatusBannerProps> = ({
  variant,
  message,
  title,
  action,
  onDismiss,
  className = '',
}) => {
  if (variant === 'loading') {
    return (
      <div
        role="status"
        className={`${NOTICE_PANEL} ${className}`}
      >
        <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto" />
        {title && <h3 className="text-section font-bold text-on-surface">{title}</h3>}
        <p className="text-on-surface-variant font-medium text-body">{message}</p>
      </div>
    );
  }

  if (variant === 'empty') {
    return (
      <div
        className={`${NOTICE_PANEL} ${className}`}
      >
        {title && <h3 className="text-section font-bold text-on-surface">{title}</h3>}
        <p className="text-on-surface-variant font-medium text-body">{message}</p>
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            className={NOTICE_PRIMARY_BUTTON}
          >
            {action.label}
          </button>
        )}
      </div>
    );
  }

  if (variant === 'warning') {
    return (
      <div
        role="status"
        className={`rounded-2xl border border-amber-900/60 bg-amber-950/30 p-6 text-amber-200 space-y-3 shadow-xl ${className}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            {title && <h3 className="text-emphasis font-bold text-amber-100">{title}</h3>}
            <p className="text-body leading-relaxed">{message}</p>
          </div>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss banner"
              className="text-amber-400 hover:text-amber-200 text-caption font-semibold px-2 py-1 rounded transition cursor-pointer"
            >
              Dismiss
            </button>
          )}
        </div>
        {action && (
          action.href ? (
            <a
              href={action.href}
              className="inline-block px-4 py-2 bg-amber-800/80 hover:bg-amber-700 text-amber-100 text-caption font-semibold rounded-lg transition cursor-pointer"
            >
              {action.label}
            </a>
          ) : (
            <button
              type="button"
              onClick={action.onClick}
              className="px-4 py-2 bg-amber-800/80 hover:bg-amber-700 text-amber-100 text-caption font-semibold rounded-lg transition cursor-pointer"
            >
              {action.label}
            </button>
          )
        )}
      </div>
    );
  }

  // error variant
  return (
    <div
      role="alert"
      className={`rounded-2xl border border-rose-900/60 bg-rose-950/30 p-6 text-rose-200 space-y-3 shadow-xl ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          {title && <h3 className="text-emphasis font-bold text-rose-100">{title}</h3>}
          <p className="text-body leading-relaxed">{message}</p>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss banner"
            className="text-rose-400 hover:text-rose-200 text-caption font-semibold px-2 py-1 rounded transition cursor-pointer"
          >
            Dismiss
          </button>
        )}
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="px-4 py-2 bg-rose-800/80 hover:bg-rose-700 text-rose-100 text-caption font-semibold rounded-lg transition cursor-pointer"
        >
          {action.label}
        </button>
      )}
    </div>
  );
};
