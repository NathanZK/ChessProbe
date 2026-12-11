import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';

export interface LicencesContext {
  packaged: boolean;
  /** `process.resourcesPath` of the packaged app. */
  resourcesPath: string;
  /** `desktop/build/stage`, used when not packaged. */
  stageDir: string;
}

/** Where staging puts the licence texts and notices (`desktop/scripts/stage.mjs`): the same place on every OS. */
export function licencesDir(ctx: LicencesContext): string {
  return join(ctx.packaged ? ctx.resourcesPath : ctx.stageDir, 'licenses');
}

/**
 * The Help menu: one entry that opens the folder with ChessProbe's licence and the third-party notices.
 * `openPath` is Electron's `shell.openPath`, which resolves to an error message, or '' on success.
 */
export const REQUIRED_NOTICES = ['ChessProbe-LICENSE.txt', 'THIRD-PARTY-NOTICES.md', 'Copying.txt'];

export function helpMenu(
  dir: () => string,
  openPath: (path: string) => Promise<string>,
  onError: (message: string) => void,
  exists: (path: string) => boolean = existsSync,
): MenuItemConstructorOptions {
  return {
    role: 'help',
    submenu: [
      {
        label: 'Licences and Notices',
        click: () => {
          const target = dir();
          const missing = REQUIRED_NOTICES.filter((file) => !exists(join(target, file)));
          if (missing.length > 0) {
            onError(`The licence files are missing from ${target}: ${missing.join(', ')}. Reinstall ChessProbe.`);
            return;
          }
          void openPath(target).then((error) => {
            if (error) onError(`ChessProbe cannot open ${target}: ${error}`);
          });
        },
      },
    ],
  };
}
