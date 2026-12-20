import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { PROMPT_VERSIONS } from '@testmind/ai';
import {
  describeLocator,
  executeUiCase,
  normalizeUiLocator,
  type UiCaseDefinition,
  type UiHealAiProvider,
  type UiHealEventRecord,
  type UiLocator,
  type UiStep,
} from '@testmind/runner-ui-web';
import { uuidv7 } from '@testmind/shared';
import { and, eq, isNull, or } from 'drizzle-orm';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  environments,
  secrets,
  testCases,
  testRuns,
  uiHealEvents,
  uiHealProposals,
} from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infra/storage/object-storage';
import { logger } from '../../logger';
import { AiService } from '../ai/ai.service';
import { UiService } from './ui.service';
import { buildUiHealMessagesInput, normalizeUiHealResponse } from './ui-heal-ai';

type CaseRow = typeof testCases.$inferSelect;
type EnvironmentRow = typeof environments.$inferSelect;
type ProposalRow = typeof uiHealProposals.$inferSelect;

export interface UiExecutionInput {
  projectId: string;
  runId: string;
  resultId: string;
  caseRow: CaseRow;
  environment: EnvironmentRow;
  userId?: string | null;
}

export interface UiExecutionOutcome {
  status: 'passed' | 'failed' | 'error';
  durationMs: number;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  assertions: Array<Record<string, unknown>>;
  error: string | null;
  healed: boolean;
  healRecords: UiHealEventRecord[];
  artifacts: Record<string, unknown>;
}

@Injectable()
export class UiWebExecutorService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly ai: AiService,
    private readonly ui: UiService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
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
        logger.warn({ err: error, key: row.key }, 'failed to decrypt secret for UI run');
      }
    };
    for (const row of rows.filter((item) => item.environmentId === null)) apply(row);
    for (const row of rows.filter((item) => item.environmentId === environmentId)) apply(row);
    return result;
  }

  private startUrl(baseUrl: string, path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    try {
      return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
    } catch {
      return `${baseUrl.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
    }
  }

  async executeCase(input: UiExecutionInput): Promise<UiExecutionOutcome> {
    const { projectId, runId, resultId, caseRow, environment } = input;
    const config = this.config;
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
    };
    const steps = Array.isArray(caseRow.steps) ? (caseRow.steps as UiStep[]) : [];
    const definition: UiCaseDefinition = {
      name: caseRow.name,
      description: caseRow.description,
      path: caseRow.path,
      scenario: caseRow.scenario,
      platform: 'web',
      steps,
      variables: caseVariables,
    };
    const requestSnapshot: Record<string, unknown> = {
      type: 'ui_web',
      name: caseRow.name,
      path: caseRow.path,
      startUrl: this.startUrl(environment.baseUrl, caseRow.path || '/'),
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
        response: { platform: 'web', error: 'UI 用例没有步骤' },
        assertions: [],
        error: 'UI 用例没有步骤',
        healed: false,
        healRecords: [],
        artifacts: {},
      };
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'testmind-ui-'));
    const artifactsDir = join(tempDir, 'artifacts');
    try {
      let aiHeal: UiHealAiProvider | undefined;
      try {
        const ai = await this.ai.createGateway(projectId, runId);
        if (!ai.isFixture && ai.gateway) {
          const gateway = ai.gateway;
          aiHeal = async (request) => {
            const messages = buildUiHealMessagesInput({
              step: request.step,
              action: request.action,
              ...(request.description ? { description: request.description } : {}),
              pageUrl: request.pageUrl,
              pageTitle: request.pageTitle,
              ariaSnapshot: request.ariaSnapshot,
              domSnippet: request.domSnippet,
              previousAttempts: request.previousAttempts,
            });
            const response = await gateway.completeJson<Record<string, unknown>>({
              messages,
              purpose: 'ui_heal',
              temperature: 0.1,
            });
            return normalizeUiHealResponse(response.data, {
              provider: ai.provider,
              model: ai.model,
              promptVersion: PROMPT_VERSIONS.uiHeal,
            });
          };
        }
      } catch (error) {
        logger.warn({ err: error, projectId }, 'failed to initialize AI heal gateway');
      }

      const result = await executeUiCase(definition, {
        baseUrl: environment.baseUrl,
        artifactsDir,
        variables,
        stepTimeoutMs: config.uiStepTimeoutMs,
        caseTimeoutMs: config.uiCaseTimeoutMs,
        headless: true,
        recordVideo: config.uiRecordVideo,
        trace: config.uiTrace,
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

      // ---------- Upload artifacts to RustFS ----------
      const fileKeys: Record<string, string> = {};
      const pathToKey = new Map<string, string>();
      for (const file of result.artifacts) {
        try {
          const key = `projects/${projectId}/ui/runs/${runId}/results/${resultId}/${file.name}`;
          await this.storage.put(key, readFileSync(file.path), file.contentType);
          fileKeys[file.name] = key;
          pathToKey.set(file.path, key);
        } catch (error) {
          logger.warn(
            { err: error, runId, resultId, file: file.name },
            'failed to upload UI artifact',
          );
        }
      }

      const sanitized: UiHealEventRecord[] = result.healRecords.map((record) => ({
        stepIndex: record.stepIndex,
        stepAction: record.stepAction,
        layer: record.layer,
        status: record.status,
        ...(record.kind ? { kind: record.kind } : {}),
        oldLocator: record.oldLocator ?? null,
        newLocator: record.newLocator ?? null,
        confidence: record.confidence,
        ...(record.reason ? { reason: record.reason } : {}),
        ...(record.guardrail ? { guardrail: record.guardrail } : {}),
        ...(record.strategyDetail ? { strategyDetail: record.strategyDetail } : {}),
        ...(record.verification ? { verification: record.verification } : {}),
        durationMs: record.durationMs,
        ...(record.attempts ? { attempts: record.attempts } : {}),
        snapshotKey: record.snapshotPath ? (pathToKey.get(record.snapshotPath) ?? '') : '',
        ariaKey: record.ariaPath ? (pathToKey.get(record.ariaPath) ?? '') : '',
        domKey: record.domPath ? (pathToKey.get(record.domPath) ?? '') : '',
        screenshotKey: record.screenshotPath ? (pathToKey.get(record.screenshotPath) ?? '') : '',
        ...(record.provider ? { provider: record.provider } : {}),
        ...(record.model ? { model: record.model } : {}),
        ...(record.promptVersion ? { promptVersion: record.promptVersion } : {}),
      }));

      // ---------- Persist heal events ----------
      const eventIdByIndex: string[] = [];
      for (const record of sanitized) {
        const eventId = uuidv7();
        eventIdByIndex.push(eventId);
        await this.db.db.insert(uiHealEvents).values({
          id: eventId,
          projectId,
          runId,
          resultId,
          caseId: caseRow.id,
          caseVersion: caseRow.version,
          stepIndex: record.stepIndex,
          stepAction: record.stepAction,
          layer: record.layer,
          status: record.status,
          kind: record.kind ?? 'locator',
          oldLocator: (record.oldLocator ?? null) as Record<string, unknown> | null,
          newLocator: (record.newLocator ?? null) as Record<string, unknown> | null,
          confidence: record.confidence,
          reason: record.reason ?? '',
          guardrail: record.guardrail ?? '',
          strategyDetail: record.strategyDetail ?? '',
          verification: (record.verification ?? {}) as Record<string, unknown>,
          attempts: (record.attempts ?? []) as unknown[],
          snapshotKey: record.snapshotKey ?? '',
          ariaKey: record.ariaKey ?? '',
          domKey: record.domKey ?? '',
          screenshotKey: record.screenshotKey ?? '',
          provider: record.provider ?? '',
          model: record.model ?? '',
          promptVersion: record.promptVersion ?? '',
          durationMs: Math.max(0, Math.round(record.durationMs)),
        });
      }

      // ---------- Create heal proposals ----------
      const proposalIds: string[] = [];
      const passed = result.status === 'passed';
      const existingPending: ProposalRow[] = await this.db.db
        .select()
        .from(uiHealProposals)
        .where(
          and(
            eq(uiHealProposals.projectId, projectId),
            eq(uiHealProposals.caseId, caseRow.id),
            eq(uiHealProposals.status, 'pending'),
          ),
        );
      const localPending: ProposalRow[] = [...existingPending];
      const autoApplyCandidates: Array<{
        proposalId: string;
        stepIndex: number;
        newLocator: UiLocator;
      }> = [];

      for (let index = 0; index < sanitized.length; index += 1) {
        const record = sanitized[index];
        if (record.status !== 'healed' || (record.kind ?? 'locator') !== 'locator') continue;
        if (!record.newLocator) continue;
        const newLocator = normalizeUiLocator(record.newLocator, { allowCss: false });
        if (!newLocator) continue;
        const duplicate = this.ui.findPendingLocatorProposal(
          localPending,
          caseRow.id,
          record.stepIndex,
          newLocator,
        );
        if (duplicate) {
          proposalIds.push(duplicate.id);
          continue;
        }
        const verification = record.verification;
        const verified = Boolean(
          verification?.unique &&
            verification?.visible &&
            verification?.actionable &&
            verification?.actionSucceeded,
        );
        const proposalId = uuidv7();
        const [created] = await this.db.db
          .insert(uiHealProposals)
          .values({
            id: proposalId,
            projectId,
            caseId: caseRow.id,
            caseVersion: caseRow.version,
            runId,
            resultId,
            healEventId: eventIdByIndex[index] ?? null,
            kind: 'locator',
            status: 'pending',
            stepIndex: record.stepIndex,
            stepAction: record.stepAction,
            title: `步骤 ${record.stepIndex + 1} 定位器自愈：${describeLocator(record.oldLocator)} → ${describeLocator(newLocator)}`,
            rationale: record.reason ?? '运行时自愈候选已通过页面真实验证',
            confidence: record.confidence,
            layer: record.layer,
            oldLocator: (record.oldLocator ?? null) as Record<string, unknown> | null,
            newLocator: newLocator as unknown as Record<string, unknown>,
            proposedChange: {
              stepIndex: record.stepIndex,
              newLocator: newLocator as unknown as Record<string, unknown>,
            },
            snapshotKey: record.screenshotKey ?? record.snapshotKey ?? '',
            verified,
            provider: record.provider ?? '',
            model: record.model ?? '',
            createdBy: input.userId ?? null,
          })
          .returning();
        localPending.push(created);
        proposalIds.push(proposalId);
        if (
          config.uiHealAutoApply === 'high_confidence' &&
          passed &&
          verified &&
          record.confidence >= config.uiHealConfidenceThreshold
        ) {
          autoApplyCandidates.push({
            proposalId,
            stepIndex: record.stepIndex,
            newLocator,
          });
        }
      }

      // Guardrail: assertion / step change suggestions are always pending human review, never auto-applied.
      for (const suggestion of result.reviewSuggestions) {
        const kind = suggestion.kind === 'step' ? 'step' : 'assertion';
        const duplicate = localPending.find(
          (item) => item.kind === kind && item.stepIndex === suggestion.stepIndex,
        );
        if (duplicate) {
          proposalIds.push(duplicate.id);
          continue;
        }
        const blockedIndex = sanitized.findIndex(
          (record) => record.status === 'blocked' && record.stepIndex === suggestion.stepIndex,
        );
        const blocked = blockedIndex >= 0 ? sanitized[blockedIndex] : undefined;
        const proposalId = uuidv7();
        const [created] = await this.db.db
          .insert(uiHealProposals)
          .values({
            id: proposalId,
            projectId,
            caseId: caseRow.id,
            caseVersion: caseRow.version,
            runId,
            resultId,
            healEventId: blockedIndex >= 0 ? (eventIdByIndex[blockedIndex] ?? null) : null,
            kind,
            status: 'pending',
            stepIndex: suggestion.stepIndex,
            stepAction: steps[suggestion.stepIndex]?.action ?? '',
            title: `步骤 ${suggestion.stepIndex + 1} ${kind === 'assertion' ? '断言' : '步骤'}需人工确认`,
            rationale: suggestion.reason,
            confidence: suggestion.confidence ?? 0,
            layer: blocked?.layer ?? 0,
            oldLocator: (suggestion.locator ?? null) as Record<string, unknown> | null,
            newLocator: null,
            proposedChange: {
              ...(suggestion.suggestedValue !== undefined
                ? { expected: suggestion.suggestedValue }
                : {}),
              ...(suggestion.currentValue !== undefined
                ? { previous: suggestion.currentValue }
                : {}),
              ...(suggestion.detail ? { detail: suggestion.detail } : {}),
              reason: suggestion.reason,
            },
            snapshotKey: blocked?.screenshotKey ?? '',
            verified: false,
            provider: suggestion.provider ?? '',
            model: suggestion.model ?? '',
            createdBy: input.userId ?? null,
          })
          .returning();
        localPending.push(created);
        proposalIds.push(proposalId);
      }

      // Auto-apply policy: only high-confidence, verified locator proposals from a passed run.
      for (const candidate of autoApplyCandidates) {
        try {
          const updatedCase = await this.ui.applyLocatorChange(
            projectId,
            caseRow.id,
            candidate.stepIndex,
            candidate.newLocator,
            {
              userId: input.userId ?? null,
              changeSummary: `自愈策略自动应用：步骤 ${candidate.stepIndex + 1} 定位器更新为 ${describeLocator(candidate.newLocator)}`,
            },
          );
          await this.db.db
            .update(uiHealProposals)
            .set({
              status: 'applied',
              autoApplied: true,
              reviewedAt: new Date(),
              reviewNote: '自愈策略自动应用（高置信度且运行通过）',
              appliedCaseId: updatedCase.id,
              appliedVersion: updatedCase.version,
              updatedAt: new Date(),
            })
            .where(eq(uiHealProposals.id, candidate.proposalId));
        } catch (error) {
          logger.warn(
            { err: error, runId, proposalId: candidate.proposalId },
            'failed to auto-apply heal proposal',
          );
        }
      }

      const screenshotKeys = Object.entries(fileKeys)
        .filter(([name]) => name.endsWith('.png'))
        .map(([, key]) => key);
      const artifacts: Record<string, unknown> = {
        type: 'ui_web',
        files: fileKeys,
        traceKey: fileKeys['trace.zip'] ?? null,
        videoKey: fileKeys['video.webm'] ?? null,
        screenshotKeys,
        healed: result.healed,
        healProposalIds: proposalIds,
      };
      const response: Record<string, unknown> = {
        platform: 'web',
        caseName: caseRow.name,
        caseVersion: caseRow.version,
        finalUrl: result.finalUrl,
        pageTitle: result.pageTitle,
        healed: result.healed,
        healRecords: sanitized,
        reviewSuggestions: result.reviewSuggestions,
        steps: result.steps.map((step) => ({
          index: step.index,
          action: step.action,
          description: step.description ?? '',
          status: step.status,
          durationMs: step.durationMs,
          target: step.target ?? null,
          effectiveLocator: step.effectiveLocator ?? null,
          expected: step.expected ?? null,
          actual: step.actual ?? null,
          healed: step.healed ?? false,
          healLayer: step.healLayer ?? null,
          error: step.error ?? null,
          screenshotKey: step.snapshotPath ? (pathToKey.get(step.snapshotPath) ?? null) : null,
        })),
        artifacts,
        snapshot: result.snapshot
          ? {
              url: result.snapshot.url,
              title: result.snapshot.title,
              screenshotKey: result.snapshot.screenshotPath
                ? (pathToKey.get(result.snapshot.screenshotPath) ?? null)
                : null,
              ariaKey: result.snapshot.ariaPath
                ? (pathToKey.get(result.snapshot.ariaPath) ?? null)
                : null,
              domKey: result.snapshot.domPath
                ? (pathToKey.get(result.snapshot.domPath) ?? null)
                : null,
            }
          : null,
      };

      return {
        status: result.status,
        durationMs: result.durationMs,
        request: requestSnapshot,
        response,
        assertions: result.assertions,
        error: result.error ?? null,
        healed: result.healed,
        healRecords: sanitized,
        artifacts,
      };
    } finally {
      if (tempDir.includes('testmind-ui-')) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }
}
