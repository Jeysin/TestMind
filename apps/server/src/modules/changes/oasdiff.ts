import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ChangeLocation,
  ChangeSeverity,
  OpenApiChange,
  OpenApiChangeKind,
} from '@testmind/core';

export interface OasdiffRunResult {
  changes: OpenApiChange[];
  raw: unknown;
}

function mapLevel(level: unknown): ChangeSeverity {
  const text = String(level ?? '').toUpperCase();
  if (text === 'ERR' || text === 'ERROR' || text === 'BREAKING') return 'breaking';
  if (text === 'WARN' || text === 'WARNING') return 'non_breaking';
  return 'info';
}

function extractField(
  text: string,
  details: Record<string, unknown> | undefined,
): string | undefined {
  if (details) {
    for (const key of ['property', 'name', 'field', 'parameter']) {
      if (typeof details[key] === 'string') return details[key] as string;
    }
  }
  const match = /(?:property|parameter|field|属性|参数)\s+['"`]?([A-Za-z0-9_.-]+)['"`]?/i.exec(
    text,
  );
  return match?.[1];
}

function mapChange(record: Record<string, unknown>): Omit<OpenApiChange, 'id' | 'breaking'> {
  const rawId = String(record.id ?? record.Id ?? record.kind ?? '');
  const text = String(record.text ?? record.Text ?? record.comment ?? record.message ?? rawId);
  const idLower = rawId.toLowerCase();
  const textLower = text.toLowerCase();
  const details =
    record.details && typeof record.details === 'object'
      ? (record.details as Record<string, unknown>)
      : undefined;
  const section = String(record.section ?? record.Section ?? '').toLowerCase();
  const source = String(record.source ?? record.Source ?? '').toLowerCase();
  const operation = String(record.operation ?? record.Operation ?? '');
  const path = String(record.path ?? record.Path ?? '');
  const [rawMethod, ...rest] = operation.split(' ');
  const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(
    rawMethod?.toUpperCase(),
  )
    ? rawMethod.toUpperCase()
    : undefined;
  const endpointPath = method ? rest.join(' ').trim() || path : path || undefined;
  const field = extractField(text, details);
  const severity = mapLevel(record.level ?? record.Level);

  const side: 'request' | 'response' | 'parameter' | null =
    idLower.includes('parameter') || textLower.includes('parameter') || source.includes('param')
      ? 'parameter'
      : idLower.includes('request') ||
          textLower.includes('request') ||
          source.includes('request') ||
          section.includes('request')
        ? 'request'
        : idLower.includes('response') ||
            textLower.includes('response') ||
            source.includes('response') ||
            section.includes('response')
          ? 'response'
          : null;

  let kind: OpenApiChangeKind = 'schema_changed';
  let location: ChangeLocation = 'other';
  if (
    idLower.includes('api-path-deleted') ||
    idLower.includes('api-path-removed') ||
    idLower.includes('api-operation-deleted') ||
    idLower.includes('endpoint-deleted') ||
    (textLower.includes('deleted') && !side)
  ) {
    kind = 'endpoint_removed';
    location = 'endpoint';
  } else if (
    idLower.includes('new-endpoint') ||
    idLower.includes('api-path-added') ||
    idLower.includes('endpoint-added') ||
    idLower.includes('api-operation-added')
  ) {
    kind = 'endpoint_added';
    location = 'endpoint';
  } else if (idLower.includes('status') || textLower.includes('status code')) {
    kind = 'status_code_changed';
    location = 'endpoint';
  } else if (idLower.includes('security') || textLower.includes('security')) {
    kind = 'security_changed';
    location = 'security';
  } else if (side === 'parameter') {
    location = 'parameter';
    if (idLower.includes('added') || textLower.includes('added') || textLower.includes('new')) {
      kind = 'parameter_added';
    } else if (
      idLower.includes('deleted') ||
      idLower.includes('removed') ||
      textLower.includes('removed')
    ) {
      kind = 'parameter_removed';
    } else if (idLower.includes('required') || textLower.includes('required')) {
      kind = 'parameter_required';
    } else {
      kind = 'parameter_changed';
    }
  } else if (side === 'request' || side === 'response') {
    location = side;
    if (
      idLower.includes('required') &&
      (idLower.includes('added') ||
        idLower.includes('became') ||
        textLower.includes('became required') ||
        textLower.includes('required property'))
    ) {
      kind = side === 'request' ? 'request_field_required_added' : 'response_field_required_added';
    } else if (
      idLower.includes('optional') ||
      idLower.includes('required-property-removed') ||
      textLower.includes('no longer required') ||
      textLower.includes('became optional')
    ) {
      kind =
        side === 'request' ? 'request_field_required_removed' : 'response_field_required_removed';
    } else if (idLower.includes('enum') || textLower.includes('enum')) {
      kind = side === 'request' ? 'request_field_enum_changed' : 'response_field_enum_changed';
    } else if (
      idLower.includes('deleted') ||
      idLower.includes('removed') ||
      textLower.includes('removed')
    ) {
      kind = side === 'request' ? 'request_field_removed' : 'response_field_removed';
    } else if (
      idLower.includes('added') ||
      idLower.includes('new-property') ||
      textLower.includes('added')
    ) {
      kind = side === 'request' ? 'request_field_added' : 'response_field_added';
    } else if (idLower.includes('type') || textLower.includes('type')) {
      kind = side === 'request' ? 'request_field_type_changed' : 'response_field_type_changed';
    }
  }

  return {
    kind,
    severity,
    location,
    ...(method ? { method } : {}),
    ...(endpointPath ? { path: endpointPath } : {}),
    ...(field ? { field } : {}),
    ...(details?.parameter && typeof details.parameter === 'string'
      ? { parameter: details.parameter }
      : {}),
    ...(details?.in && typeof details.in === 'string' ? { parameterIn: details.in } : {}),
    before: details?.before ?? details?.old ?? undefined,
    after: details?.after ?? details?.new ?? undefined,
    description: text || rawId || 'OpenAPI 变更',
  };
}

export function parseOasdiffJson(payload: unknown): OpenApiChange[] {
  let list: unknown[] = [];
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.changes)) list = record.changes;
    else if (Array.isArray(record.diff)) list = record.diff;
  }
  const drafts = list
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(mapChange);
  return drafts.map((item, index) => ({
    id: `chg-${index + 1}`,
    breaking: item.severity === 'breaking',
    ...item,
  }));
}

export function tryRunOasdiff(baseSpec: string, revisionSpec: string): OasdiffRunResult | null {
  const binary = process.env.OASDIFF_BIN || 'oasdiff';
  const tempDir = mkdtempSync(join(tmpdir(), 'testmind-oasdiff-'));
  try {
    const basePath = join(tempDir, 'base.yaml');
    const revisionPath = join(tempDir, 'revision.yaml');
    writeFileSync(basePath, baseSpec, 'utf8');
    writeFileSync(revisionPath, revisionSpec, 'utf8');
    let stdout = '';
    try {
      stdout = execFileSync(binary, ['diff', basePath, revisionPath, '-f', 'json'], {
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 20 * 1024 * 1024,
      });
    } catch (error) {
      const partial = (error as { stdout?: string | Buffer }).stdout;
      if (partial) stdout = String(partial);
      else throw error;
    }
    const text = stdout.trim();
    if (!text) return null;
    const raw = JSON.parse(text) as unknown;
    const changes = parseOasdiffJson(raw);
    return { changes, raw };
  } catch {
    return null;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
