export type UiPlatform = 'web' | 'electron' | 'windows';

export type UiLocatorStrategy =
  | 'role'
  | 'label'
  | 'placeholder'
  | 'text'
  | 'testid'
  | 'altText'
  | 'title'
  | 'automationId'
  | 'name'
  | 'css';

/** Semantic locator strategies recommended for Web / Electron UI test cases (CSS/XPath is not stored by default). */
export const SEMANTIC_LOCATOR_STRATEGIES: UiLocatorStrategy[] = [
  'role',
  'label',
  'placeholder',
  'testid',
  'text',
  'altText',
  'title',
];

/** Semantic locator strategies for Windows native desktop controls (UIA control tree). */
export const DESKTOP_LOCATOR_STRATEGIES: UiLocatorStrategy[] = [
  'role',
  'name',
  'automationId',
  'text',
];

export const ALL_LOCATOR_STRATEGIES: UiLocatorStrategy[] = [
  ...new Set<UiLocatorStrategy>([
    ...SEMANTIC_LOCATOR_STRATEGIES,
    ...DESKTOP_LOCATOR_STRATEGIES,
    'css',
  ]),
];

export interface UiLocator {
  strategy: UiLocatorStrategy;
  /** ARIA role for strategy=role, e.g. button / link / textbox / heading */
  role?: string;
  /** Accessible name for strategy=role */
  name?: string;
  /** Value for label / placeholder / text / testid / altText / title / css */
  value?: string;
  /** Exact match flag, default true */
  exact?: boolean;
  /** Heading level for role=heading */
  level?: number;
  /** Optional index when multiple matches are intentionally allowed */
  nth?: number;
}

export type UiStepAction =
  | 'goto'
  | 'click'
  | 'fill'
  | 'select'
  | 'press'
  | 'check'
  | 'uncheck'
  | 'hover'
  | 'waitFor'
  | 'switchWindow'
  | 'assertWindow'
  | 'assertVisible'
  | 'assertHidden'
  | 'assertText'
  | 'assertValue'
  | 'assertUrl'
  | 'assertEnabled';

export const UI_STEP_ACTIONS: UiStepAction[] = [
  'goto',
  'click',
  'fill',
  'select',
  'press',
  'check',
  'uncheck',
  'hover',
  'waitFor',
  'switchWindow',
  'assertWindow',
  'assertVisible',
  'assertHidden',
  'assertText',
  'assertValue',
  'assertUrl',
  'assertEnabled',
];

export const UI_ASSERTION_ACTIONS: UiStepAction[] = [
  'assertVisible',
  'assertHidden',
  'assertText',
  'assertValue',
  'assertUrl',
  'assertEnabled',
  'assertWindow',
];

/** Actions only available to desktop platforms (electron / windows). */
export const UI_DESKTOP_ONLY_ACTIONS: UiStepAction[] = ['switchWindow', 'assertWindow'];

export interface UiStep {
  id?: string;
  action: UiStepAction;
  description?: string;
  /** Target path for goto (relative to environment baseUrl, or absolute http(s)/data URL). */
  path?: string;
  target?: UiLocator;
  /** Optional explicit fallback locators tried in layer 1 before heuristic healing. */
  fallbacks?: UiLocator[];
  /** Input value / option / key for fill / select / press. Supports {{variable}} templates. */
  value?: string;
  /** Expected value for assertions. Supports {{variable}} templates. */
  expected?: string;
  match?: 'exact' | 'contains';
  timeoutMs?: number;
}

export interface UiCaseDefinition {
  name: string;
  description?: string;
  /** Start path used by generation and as default goto path. */
  path?: string;
  scenario?: string;
  platform: UiPlatform;
  steps: UiStep[];
  variables?: Record<string, string>;
  tags?: string[];
}

export interface UiValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface UiHealVerification {
  unique: boolean;
  visible: boolean;
  actionable: boolean;
  actionSucceeded: boolean;
}

export interface UiHealAttempt {
  layer: 0 | 1 | 2 | 3;
  status: 'healed' | 'failed' | 'blocked';
  locator?: UiLocator | null;
  confidence?: number;
  reason?: string;
  detail?: string;
}

export interface UiHealEventRecord {
  stepIndex: number;
  stepAction: UiStepAction;
  /** 0 means guardrail / non-healing record */
  layer: 0 | 1 | 2 | 3;
  status: 'healed' | 'failed' | 'blocked';
  kind?: 'locator' | 'assertion' | 'step';
  oldLocator?: UiLocator | null;
  newLocator?: UiLocator | null;
  confidence: number;
  reason?: string;
  guardrail?: string;
  strategyDetail?: string;
  verification?: UiHealVerification;
  durationMs: number;
  /** Local snapshot files captured for evidence (uploaded by the server). */
  snapshotPath?: string;
  ariaPath?: string;
  domPath?: string;
  screenshotPath?: string;
  /** RustFS object keys, filled by the server after upload. */
  snapshotKey?: string;
  ariaKey?: string;
  domKey?: string;
  screenshotKey?: string;
  /** All layers tried during this healing episode. */
  attempts?: UiHealAttempt[];
  provider?: string;
  model?: string;
  promptVersion?: string;
}

export interface UiStepResult {
  index: number;
  action: UiStepAction;
  description?: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  target?: UiLocator | null;
  effectiveLocator?: UiLocator | null;
  value?: string;
  expected?: string;
  actual?: string;
  healed?: boolean;
  healLayer?: 1 | 2 | 3;
  error?: string;
  screenshotPath?: string;
  snapshotPath?: string;
}

export interface UiReviewSuggestion {
  stepIndex: number;
  kind: 'assertion' | 'step';
  reason: string;
  detail?: string;
  currentValue?: string;
  suggestedValue?: string;
  locator?: UiLocator | null;
  confidence?: number;
  provider?: string;
  model?: string;
  promptVersion?: string;
}

export interface UiHealCandidate {
  locator: UiLocator;
  confidence: number;
  reason?: string;
}

export interface UiHealAiRequest {
  step: UiStep;
  pageUrl: string;
  pageTitle: string;
  ariaSnapshot: string;
  domSnippet: string;
  previousAttempts: UiHealAttempt[];
  action: UiStepAction;
  description?: string;
  platform?: UiPlatform;
}

export interface UiHealAiResponse {
  candidates: UiHealCandidate[];
  requiresAssertionChange?: boolean;
  requiresStepChange?: boolean;
  note?: string;
  provider?: string;
  model?: string;
  promptVersion?: string;
}

export type UiHealAiProvider = (request: UiHealAiRequest) => Promise<UiHealAiResponse>;

export interface UiArtifactFile {
  name: string;
  path: string;
  contentType: string;
}

export interface UiSnapshotInfo {
  url: string;
  title: string;
  aria: string;
  dom: string;
  screenshotPath?: string;
  ariaPath?: string;
  domPath?: string;
  windowTitle?: string;
  platform?: UiPlatform;
}

export interface UiCaseResult {
  status: 'passed' | 'failed' | 'error';
  durationMs: number;
  finalUrl: string;
  pageTitle: string;
  steps: UiStepResult[];
  assertions: Array<Record<string, unknown>>;
  healed: boolean;
  healRecords: UiHealEventRecord[];
  reviewSuggestions: UiReviewSuggestion[];
  error?: string;
  artifacts: UiArtifactFile[];
  snapshot?: UiSnapshotInfo;
  platform?: UiPlatform;
  windowTitle?: string;
  appTitle?: string;
  windows?: string[];
}

export interface UiRunOptions {
  baseUrl: string;
  artifactsDir: string;
  variables?: Record<string, string>;
  stepTimeoutMs?: number;
  caseTimeoutMs?: number;
  headless?: boolean;
  recordVideo?: boolean;
  trace?: boolean;
  aiHeal?: UiHealAiProvider;
  aiHealMinConfidence?: number;
  shouldCancel?: () => Promise<boolean>;
  platform?: UiPlatform;
  /** Optional transform applied to aria/DOM snapshot text before persisting evidence (e.g. masking). */
  maskSnapshotText?: (text: string) => string;
}

export interface UiPageContext {
  url: string;
  title: string;
  ariaSnapshot: string;
  domSnippet: string;
}
