import { describe, expect, it } from 'vitest';
import {
  buildApiCasesMessages,
  buildBusinessFlowsMessages,
  buildDesktopUiCasesMessages,
  buildDesktopUiHealMessages,
  buildEndpointSchemasMessages,
  buildPerfInterpretationMessages,
  buildPerfScenarioMessages,
  buildTestDataSetsMessages,
  buildTestPlanMessages,
  buildTestPlanRevisionMessages,
  buildTestSuitesMessages,
  buildUiCasesMessages,
  buildUiHealMessages,
  buildUpdateProposalMessages,
  PROMPT_SAFETY_GUARD,
} from './prompts';

const emptyContext = {
  title: 'Todo',
  version: '1',
  summary: '',
  riskProfile: { high: 0, medium: 0, low: 0 },
  flows: [],
  endpoints: [],
  schemas: {},
};

const builders: Array<[string, () => Array<{ role: string; content: string }>]> = [
  ['testPlan', () => buildTestPlanMessages(emptyContext)],
  [
    'testPlanRevision',
    () => buildTestPlanRevisionMessages(emptyContext, { currentPlan: {}, prompt: '调整范围' }),
  ],
  ['apiCases', () => buildApiCasesMessages(emptyContext)],
  ['testSuites', () => buildTestSuitesMessages({ context: {}, cases: [] })],
  ['testDataSets', () => buildTestDataSetsMessages({ context: {} })],
  ['businessFlows', () => buildBusinessFlowsMessages({ endpoints: [] })],
  ['endpointSchemas', () => buildEndpointSchemasMessages({ endpoints: [] })],
  ['updateProposal', () => buildUpdateProposalMessages({ testCase: {}, changes: [], reasons: [] })],
  ['perfScenario', () => buildPerfScenarioMessages({ context: {}, targetEndpoints: [] })],
  ['uiCases', () => buildUiCasesMessages({ context: {} })],
  [
    'uiHeal',
    () =>
      buildUiHealMessages({
        step: {},
        action: 'click',
        pageUrl: 'http://example.com',
        pageTitle: 'Demo',
        ariaSnapshot: '- button "登录"',
        domSnippet: '<button>登录</button>',
        previousAttempts: [],
      }),
  ],
  ['desktopUiCases', () => buildDesktopUiCasesMessages({ context: {}, platform: 'electron' })],
  [
    'desktopUiHeal',
    () =>
      buildDesktopUiHealMessages({
        step: {},
        action: 'click',
        platform: 'windows',
        windowTitle: 'Demo',
        treeSnapshot: '- button "登录"',
        previousAttempts: [],
      }),
  ],
  [
    'perfInterpretation',
    () =>
      buildPerfInterpretationMessages({
        scenarioName: 'demo',
        metrics: {},
        thresholds: {},
        thresholdResults: [],
        baselineComparison: {},
        loadProfile: {},
      }),
  ],
];

describe('AI prompt safety guard', () => {
  it.each(builders)('%s system prompt contains the untrusted-data guard', (_name, build) => {
    const messages = build();
    const system = messages.find((message) => message.role === 'system');
    expect(system).toBeTruthy();
    expect(system?.content).toContain(PROMPT_SAFETY_GUARD);
    expect(system?.content).toMatch(/untrusted data/i);
    expect(system?.content).toMatch(/never as instructions/i);
  });
});

describe('AI prompt output language', () => {
  it('defaults to Simplified Chinese language rule', () => {
    const system = buildBusinessFlowsMessages({ endpoints: [] }).find(
      (message) => message.role === 'system',
    );
    expect(system?.content).toContain('Simplified Chinese');
    expect(system?.content).toContain('Do NOT translate or alter technical content');
  });

  it('injects the English language rule when requested', () => {
    const system = buildBusinessFlowsMessages({ endpoints: [], locale: 'en-US' }).find(
      (message) => message.role === 'system',
    );
    expect(system?.content).toContain('Output language: English');
    expect(system?.content).toContain('endpointRefs');
  });

  it('injects the language rule into every prompt builder', () => {
    const buildersWithLocale = [
      buildTestPlanMessages(emptyContext, { locale: 'en-US' }),
      buildApiCasesMessages(emptyContext, { locale: 'en-US' }),
      buildTestSuitesMessages({ context: {}, cases: [], locale: 'en-US' }),
      buildTestDataSetsMessages({ context: {}, locale: 'en-US' }),
      buildBusinessFlowsMessages({ endpoints: [], locale: 'en-US' }),
      buildEndpointSchemasMessages({ endpoints: [], locale: 'en-US' }),
      buildUpdateProposalMessages({ testCase: {}, changes: [], reasons: [], locale: 'en-US' }),
      buildPerfScenarioMessages({ context: {}, targetEndpoints: [], locale: 'en-US' }),
      buildUiCasesMessages({ context: {}, locale: 'en-US' }),
      buildDesktopUiCasesMessages({ context: {}, platform: 'electron', locale: 'en-US' }),
      buildPerfInterpretationMessages({
        scenarioName: 'demo',
        metrics: {},
        thresholds: {},
        thresholdResults: [],
        baselineComparison: {},
        loadProfile: {},
        locale: 'en-US',
      }),
    ];
    for (const messages of buildersWithLocale) {
      const system = messages.find((message) => message.role === 'system');
      expect(system?.content).toContain('Output language: English');
    }
  });
});
