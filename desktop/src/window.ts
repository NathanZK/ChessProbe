// The narrowest supported layout (F174); below it the header's tabs collapse into a menu.
const MIN_WIDTH = 1280;

/** The window's preferred and minimum size: within the screen's work area, but never narrower than the layout supports. */
export function windowSize(workArea: { width: number; height: number }) {
  return {
    width: Math.max(MIN_WIDTH, Math.min(1440, workArea.width)),
    height: Math.min(900, workArea.height),
    minWidth: MIN_WIDTH,
    minHeight: Math.min(720, workArea.height),
  };
}
