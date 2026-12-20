/**
 * Desktop UI runner skeleton (M0). Implemented in M8:
 * - Electron apps: Playwright Electron
 * - Windows native apps: FlaUI (tentative, wrapped as a Windows Agent; replaceable later)
 */
export const RUNNER_TYPE = 'ui-desktop' as const;
export const DESKTOP_ENGINES = {
  electron: 'playwright-electron',
  windows: 'flaui',
} as const;
