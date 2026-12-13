import React from 'react';

export interface SectionHeaderProps {
  title: string;
  description?: string;
  badgeText?: string;
  actions?: React.ReactNode;
  className?: string;
  id?: string;
}

export const SectionHeader: React.FC<SectionHeaderProps> = ({
  title,
  description,
  badgeText,
  actions,
  className = '',
  id,
}) => {
  return (
    <div
      className={`flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-outline-variant ${className}`}
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2.5">
          <h2 id={id} className="text-section sm:text-page font-bold tracking-tight text-on-surface">{title}</h2>
          {badgeText && (
            <span className="px-2.5 py-0.5 rounded-full text-caption font-semibold bg-primary/10 text-primary border border-primary/20">
              {badgeText}
            </span>
          )}
        </div>
        {description && <p className="text-body text-on-surface-variant">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-3 shrink-0">{actions}</div>}
    </div>
  );
};
