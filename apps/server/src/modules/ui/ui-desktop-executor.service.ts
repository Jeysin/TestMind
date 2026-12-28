import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { PROMPT_VERSIONS } from '@testmind/ai';
import { collectTemplateVariables } from '@testmind/core';
import { type DesktopPlatform, executeDesktopCase } from '@testmind/runner-ui-desktop';
import {
  describeLocator,
  type UiCaseDefinition,
  type UiHealAiProvider,
  type UiStep,
} from '@testmind/runner-ui-web';
import { and, eq, isNull, or } from 'drizzle-orm';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { environments, secrets, testCases, testRuns } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { logger } from '../../logger';
import { AiService } from '../ai/ai.service';
import { type UiExecutionOutcome, UiExecutionRecorder } from './ui-execution-recorder.service';
import { buildDesktopUiHealMessagesInput, normalizeDesktopUiHealResponse } from './ui-heal-ai';

type CaseRow = typeof testCases.$inferSelect;
type EnvironmentRow = typeof environments.$inferSelect;

export interface UiDesktopExecutionInput {
  projectId: string;
  runId: string;
  resultId: string;
  caseRow: CaseRow;
  environment: EnvironmentRow;
  userId?: string | null;
  extraVariables?: Record<string, string>;
  explicitVariables?: Record<string, string>;
  builtins?: Record<string, string>;
}

@Injectable()
export class UiDesktopExecutorService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly ai: AiService,
    private readonly recorder: UiExecutionRecorder,
  ) {}

  private async loadSecrets(
    projectId: string,
    environmentId: string,
  ): Promise<Record<string, string>> {
    const rows = await this.db.db
      .select()
      .from(secrets)
      .where(
        and(
          eq(secrets.projectId, projectId),
          or(isNull(secrets.environmentId), eq(secrets.environmentId, environmentId)),
        ),
      );
    const result: Record<string, string> = {};
    const apply = (row: (typeof rows)[number]) => {
      try {
        result[row.key] = this.cipher.decrypt(row.valueEncrypted);
      } catch (error) {
        logger.warn({ err: error, key: row.key }, 'failed to decrypt secret for desktop UI run');
      }
    };
    for (const row of rows.filter((item) => item.environmentId === null)) apply(row);
    for (const row of rows.filter((item) => item.environmentId === environmentId)) apply(row);
    return result;
  }

  async executeCase(input: UiDesktopExecutionInput): Promise<UiExecutionOutcome> {
    const { projectId, runId, resultId, caseRow, environment } = input;
    const config = this.config;
    const platform: DesktopPlatform = caseRow.platform === 'electron' ? 'electron' : 'windows';
    const requestMeta = (caseRow.request ?? {}) as Record<string, unknown>;
    const caseVariables =
      requestMeta.variables && typeof requestMeta.variables === 'object'
        ? (requestMeta.variables as Record<string, string>)
        : {};
    const secretValues = await this.loadSecrets(projectId, environment.id);
    const variables: Record<string, string> = {
      ...((environment.variables ?? {}) as Record<string, string>),
      ...secretValues,
      ...caseVariables,
      ...(input.explicitVariables ?? {}),
      ...(input.extraVariables ?? {}),
      ...(input.builtins ?? {}),
    };
    const steps = Array.isArray(caseRow.steps) ? (caseRow.steps as UiStep[]) : [];
    const definition: UiCaseDefinition = {
      name: caseRow.name,
      description: caseRow.description,
      path: caseRow.path,
      scenario: caseRow.scenario,
      platform,
      steps,
      variables: caseVariables,
    };
    const appPath = variables.APP_PATH || caseRow.path || '';
    const requestSnapshot: Record<string, unknown> = {
      type: 'ui_desktop',
      platform,
      name: caseRow.name,
      path: caseRow.path,
      appPath,
      steps: steps.map((step) => ({
        action: step.action,
        description: step.description ?? '',
        target: step.target ? describeLocator(step.target) : null,
      })),
    };

    if (steps.length === 0) {
      return {
        status: 'error',
        durationMs: 0,
        request: requestSnapshot,
        response: { platform, error: '桌面 UI 用例没有步骤' },
        assertions: [],
        error: '桌面 UI 用例没有步骤',
        healed: false,
        healRecords: [],
        artifacts: {},
      };
    }
    const missingVariables = collectTemplateVariables(steps).filter(
      (name) => variables[name] === undefined && secretValues[name] === undefined,
    );
    if (missingVariables.length > 0) {
      const variable = missingVariables[0];
      return {
        status: 'blocked',
        durationMs: 0,
        request: requestSnapshot,
        response: { platform, error: `未解析变量：${variable}` },
        assertions: [],
        error: `Unresolved variable: ${variable}`,
        blockedReason: {
          code: 'unresolved_variable',
          variable,
          message: `桌面 UI 步骤引用的变量未解析：${variable}`,
        },
        healed: false,
        healRecords: [],
        artifacts: {},
      };
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'testmind-ui-desktop-'));
    const artifactsDir = join(tempDir, 'artifacts');
    try {
      let aiHeal: UiHealAiProvider | undefined;
      try {
        const ai = await this.ai.createGateway(projectId, runId);
        if (!ai.isFixture && ai.gateway) {
          const gateway = ai.gateway;
          aiHeal = async (request) => {
            const messages = buildDesktopUiHealMessagesInput({
              step: request.step,
              action: request.action,
              ...(request.description ? { description: request.description } : {}),
              platform,
              windowTitle: request.pageTitle,
              treeSnapshot: request.ariaSnapshot,
              previousAttempts: request.previousAttempts,
            });
            const response = await gateway.completeJson<Record<string, unknown>>({
              messages,
              purpose: 'desktop_ui_heal',
              temperature: 0.1,
            });
            return normalizeDesktopUiHealResponse(
              response.data,
              {
                provider: ai.provider,
                model: ai.model,
                promptVersion: PROMPT_VERSIONS.desktopUiHeal,
              },
              platform,
            );
          };
        }
      } catch (error) {
        logger.warn({ err: error, projectId }, 'failed to initialize desktop AI heal gateway');
      }

      const agentUrl = variables.AGENT_URL || config.windowsAgentUrl;
      const agentToken =
        variables.WINDOWS_AGENT_TOKEN || variables.AGENT_TOKEN || config.windowsAgentToken;
      const electronPath = variables.ELECTRON_PATH || config.electronPath;
      const result = await executeDesktopCase(definition, {
        platform,
        artifactsDir,
        variables,
        stepTimeoutMs: config.uiStepTimeoutMs,
        caseTimeoutMs: config.uiCaseTimeoutMs,
        recordVideo: config.uiRecordVideo,
        trace: config.uiTrace,
        ...(variables.APP_DIR ? { cwd: variables.APP_DIR } : {}),
        ...(platform === 'electron'
          ? { ...(electronPath ? { executablePath: electronPath } : {}) }
          : { agentUrl, ...(agentToken ? { agentToken } : {}) }),
        ...(aiHeal ? { aiHeal, aiHealMinConfidence: 0.5 } : {}),
        shouldCancel: async () => {
          const [row] = await this.db.db
            .select({ status: testRuns.status })
            .from(testRuns)
            .where(eq(testRuns.id, runId))
            .limit(1);
          return row?.status === 'cancelled';
        },
      });

      return await this.recorder.finalize({
        projectId,
        runId,
        resultId,
        caseRow,
        userId: input.userId ?? null,
        steps,
        result,
        requestSnapshot,
        platform,
        artifactType: 'ui_desktop',
        extraResponse: {
          windowTitle: result.windowTitle ?? result.pageTitle,
          appTitle: result.appTitle ?? '',
          windows: result.windows ?? [],
          appPath,
        },
      });
    } finally {
      if (tempDir.includes('testmind-ui-desktop-')) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }
}
