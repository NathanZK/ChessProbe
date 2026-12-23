import React, { FormEvent } from 'react';

/**
 * The card /login and /register share (findings F159, F71): the page shell, the card, the ChessProbe mark and the
 * page title with its one-line description. The fields, messages and actions are the children.
 */
export function AuthCard({
  title,
  description,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen bg-surface text-on-surface flex items-center justify-center px-4">
      <form noValidate onSubmit={onSubmit} className="w-full max-w-md space-y-5 rounded-2xl border border-outline-variant bg-surface-container-low p-8 shadow-2xl">
        <div>
          <div className="flex items-center space-x-2.5 mb-3 font-bold tracking-tight text-primary text-emphasis">
            <span className="w-7 h-7 rounded bg-surface-container-high border border-outline-variant flex items-center justify-center text-primary shadow-inner">
              <svg className="w-[18px] h-[18px] fill-current text-primary" viewBox="0 -960 960 960" aria-hidden="true">
                <path d="M180-140h600v-120H180v120Zm132-180h336l-24-170H336l-24 170ZM120-80v-180q0-24.75 17.63-42.38Q155.25-320 180-320h72l24-170H170v-60h620v60H684l24 170h72q24.75 0 42.38 17.62Q840-284.75 840-260v180H120Zm153-470-73-330q31 30 68 46.5t75.41 16.5q36.59 0 71.09-16t65.5-47q31 31 65.5 47t71.5 16q37 0 74.5-16.5T760-880l-73 330h-62l46-213q-16 3-30.5 5t-28.5 2q-36 0-69-10.5T480-797q-30 20-63 30.5T348-756q-14 0-28.5-2t-30.5-5l46 213h-62Zm207 60Zm0-60Zm0 410Z" />
              </svg>
            </span>
            <span className="font-sans font-extrabold tracking-wide text-primary">ChessProbe</span>
          </div>
          <h1 className="text-page font-bold text-on-surface">{title}</h1>
          <p className="mt-1 text-caption text-on-surface-variant">{description}</p>
        </div>
        {children}
      </form>
    </main>
  );
}

/** Shown while `GET /api/me` has not answered, so a signed-in user never sees the form flash. */
AuthCard.Checking = function AuthCardChecking() {
  return (
    <main className="min-h-screen bg-surface text-on-surface flex items-center justify-center px-4">
      <p role="status" className="text-caption text-on-surface-variant">Checking your session…</p>
    </main>
  );
};
