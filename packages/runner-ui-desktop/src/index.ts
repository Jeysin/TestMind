import type { UiCaseDefinition, UiCaseResult } from '@testmind/runner-ui-web';
import { executeElectronCase } from './electron-runner';
import type { DesktopRunOptions } from './types';
import { executeWindowsCase } from './windows-runner';

export const RUNNER_TYPE = 'ui-desktop' as const;
export const DESKTOP_ENGINES = {
  electron: 'playwright-electron',
  windows: 'flaui',
} as const;

export * from './agent-client';
export * from './electron-runner';
export * from './simulator';
export * from './snapshot';
export * from './types';
export * from './windows-runner';

/** Executes a desktop UI case on the requested platform (Electron or Windows native via Agent). */
export async function executeDesktopCase(
  definition: UiCaseDefinition,
  options: DesktopRunOptions,
): Promise<UiCaseResult> {
  if (options.platform === 'electron') {
    return executeElectronCase(definition, options);
  }
  return executeWindowsCase(definition, options);
}
