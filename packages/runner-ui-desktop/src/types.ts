import type { UiHealAiProvider, UiLocator, UiStep, UiStepAction } from '@testmind/runner-ui-web';

export type DesktopPlatform = 'electron' | 'windows';

export interface DesktopWindowInfo {
  title: string;
  automationId?: string;
  handle?: string;
  isMain?: boolean;
}

export interface DesktopBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Serialized control-tree node (UIA control type / name / automation id / hierarchy). */
export interface DesktopTreeNode {
  controlType: string;
  name?: string;
  automationId?: string;
  value?: string;
  isPassword?: boolean;
  enabled?: boolean;
  visible?: boolean;
  focused?: boolean;
  checked?: boolean;
  selected?: boolean;
  bounds?: DesktopBounds;
  children?: DesktopTreeNode[];
}

export interface DesktopTreeSnapshotNode {
  depth: number;
  role: string;
  name: string;
  automationId?: string;
  value?: string;
  disabled?: boolean;
  offscreen?: boolean;
  focused?: boolean;
  password?: boolean;
  checked?: boolean;
  selected?: boolean;
  line: string;
}

export interface Layer2DesktopCandidate {
  locator: UiLocator;
  confidence: number;
  similarity: number;
  node: DesktopTreeSnapshotNode;
}

export interface DesktopRunOptions {
  platform: DesktopPlatform;
  artifactsDir: string;
  variables?: Record<string, string>;
  stepTimeoutMs?: number;
  caseTimeoutMs?: number;
  recordVideo?: boolean;
  trace?: boolean;
  aiHeal?: UiHealAiProvider;
  aiHealMinConfidence?: number;
  shouldCancel?: () => Promise<boolean>;
  /** Electron: app entry (main script or app directory). APP_PATH variable takes precedence. */
  appPath?: string;
  appArgs?: string[];
  cwd?: string;
  env?: Record<string, string>;
  executablePath?: string;
  /** Windows: local Windows Agent endpoint. */
  agentUrl?: string;
  agentToken?: string;
  /** Optional base URL (unused for desktop, kept for interface compatibility). */
  baseUrl?: string;
}

export interface AgentSessionInfo {
  sessionId: string;
  processId: number;
  windowTitle: string;
  windows: DesktopWindowInfo[];
}

export interface AgentResolveResult {
  count: number;
  unique: boolean;
  visible: boolean;
  enabled: boolean;
  actionable: boolean;
  error?: string;
  element?: {
    role?: string;
    name?: string;
    automationId?: string;
    value?: string;
    enabled?: boolean;
    visible?: boolean;
  };
}

export interface AgentActionResponse {
  ok: boolean;
  error?: string;
  actual?: string;
  verification?: {
    unique: boolean;
    visible: boolean;
    actionable: boolean;
    actionSucceeded: boolean;
  };
}

export interface AgentAssertResponse {
  ok: boolean;
  resolved?: boolean;
  stage?: 'resolve' | 'assert' | 'ok';
  actual?: string;
  error?: string;
  verification?: {
    unique: boolean;
    visible: boolean;
    actionable: boolean;
    actionSucceeded: boolean;
  };
}

export interface AgentSnapshotResponse {
  windowTitle: string;
  windows: DesktopWindowInfo[];
  nodes: DesktopTreeNode[];
}

export interface DesktopStepContext {
  variables: Record<string, string>;
  stepTimeoutMs: number;
  deadline: number;
  artifactsDir: string;
  artifacts: Array<{ name: string; path: string; contentType: string }>;
  healRecords: import('@testmind/runner-ui-web').UiHealEventRecord[];
  reviewSuggestions: import('@testmind/runner-ui-web').UiReviewSuggestion[];
}

export type DesktopStepAction = UiStepAction;

export interface DesktopCaseStepInput {
  step: UiStep;
  stepIndex: number;
  action: UiStepAction;
}
