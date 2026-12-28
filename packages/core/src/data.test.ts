import { describe, expect, it } from 'vitest';
import {
  computeFixtureProvides,
  createRunBuiltins,
  evaluateCaseReadiness,
  isValidVariableName,
  makeRunSuffix,
  normalizeDataRequirements,
  normalizeFixtureConfig,
  normalizeVariableBinding,
  type ReadinessSourceSnapshot,
} from './data';

const baseSources: ReadinessSourceSnapshot = {
  policy: 'allow',
  envKeys: [],
  hasDataset: false,
  datasetFields: [],
  resources: {},
  fixtures: {},
};

describe('test data domain helpers', () => {
  it('normalizes requirements and variable bindings safely', () => {
    const requirements = normalizeDataRequirements([
      { variable: 'memberId', description: '会员 ID', kind: 'entity', entity: 'member' },
      { variable: 'memberId', description: 'duplicate' },
      { variable: '__run_id', description: 'reserved' },
      { variable: '1bad', description: 'invalid' },
      {
        variable: 'couponId',
        kind: 'weird',
        required: false,
        suggestedProviders: ['fixture', 'x'],
      },
    ]);
    expect(requirements).toHaveLength(2);
    expect(requirements[0]).toMatchObject({ variable: 'memberId', required: true });
    expect(requirements[1]).toMatchObject({
      variable: 'couponId',
      required: false,
      suggestedProviders: ['fixture'],
    });
    expect(isValidVariableName('__run_id')).toBe(false);
    expect(isValidVariableName('__run_id', { allowReserved: true })).toBe(true);
    expect(normalizeVariableBinding({ type: 'data_resource', key: 'validMemberId' })).toEqual({
      type: 'data_resource',
      key: 'validMemberId',
    });
    expect(normalizeVariableBinding({ type: 'nope' })).toBeUndefined();
  });

  it('normalizes fixture configs and computes provides', () => {
    const { config, issues } = normalizeFixtureConfig({
      setupSteps: [
        {
          name: 'create member',
          method: 'post',
          path: '/members',
          extractions: [{ name: 'memberId', path: '$.id' }],
        },
      ],
      teardownSteps: [{ kind: 'db_seed', seedScriptId: 'seed-1', name: 'cleanup' }],
    });
    expect(issues).toEqual([]);
    expect(config.setupSteps[0].method).toBe('POST');
    expect(config.teardownSteps[0]).toMatchObject({ kind: 'db_seed', seedScriptId: 'seed-1' });
    expect(computeFixtureProvides(config)).toEqual(['memberId']);
  });

  it('generates numeric run suffix and reserved builtins', () => {
    const suffix = makeRunSuffix('0198f8f4-5d9a-7b7b-8a8a-1b2c3d4e5f60');
    expect(suffix).toMatch(/^\d{10}$/);
    const builtins = createRunBuiltins('0198f8f4-5d9a-7b7b-8a8a-1b2c3d4e5f60');
    expect(builtins.__run_id).toBe('0198f8f4-5d9a-7b7b-8a8a-1b2c3d4e5f60');
    expect(builtins.__run_suffix).toBe(suffix);
    expect(builtins.__uuid).toBeTruthy();
  });

  it('marks an unbound positive requirement as needs_binding in writable environments', () => {
    const result = evaluateCaseReadiness(
      {
        id: 'case-1',
        method: 'GET',
        path: '/members/{memberId}/coupons',
        scenario: 'positive',
        variables: [{ name: 'memberId', example: '' }],
        dataRequirements: [{ variable: 'memberId', description: '有效会员', required: true }],
      },
      baseSources,
    );
    expect(result.readiness).toBe('needs_binding');
    expect(result.requirements[0]).toMatchObject({
      variable: 'memberId',
      status: 'unbound',
      required: true,
    });
  });

  it('blocks unbound requirements in read_only environments without candidate sources', () => {
    const result = evaluateCaseReadiness(
      {
        id: 'case-1',
        method: 'GET',
        path: '/members/{memberId}',
        variables: [{ name: 'memberId', example: '' }],
        dataRequirements: [{ variable: 'memberId', description: '有效会员' }],
      },
      { ...baseSources, policy: 'read_only' },
    );
    expect(result.readiness).toBe('blocked');
  });

  it('resolves runtime resources, datasets, fixtures and legacy examples', () => {
    const resourceResult = evaluateCaseReadiness(
      {
        id: 'case-res',
        method: 'GET',
        path: '/members/{memberId}',
        variables: [
          {
            name: 'memberId',
            example: '',
            binding: { type: 'data_resource', key: 'validMemberId' },
          },
        ],
        dataRequirements: [{ variable: 'memberId', description: '有效会员' }],
      },
      {
        ...baseSources,
        resources: { validMemberId: { enabled: true, lastStatus: 'ok' } },
      },
    );
    expect(resourceResult.readiness).toBe('ready');
    expect(resourceResult.requirements[0].status).toBe('resolvable_runtime');

    const datasetResult = evaluateCaseReadiness(
      {
        id: 'case-ds',
        method: 'GET',
        path: '/members/{memberId}',
        variables: [{ name: 'memberId', example: '', binding: { type: 'dataset' } }],
        dataRequirements: [{ variable: 'memberId', description: '会员' }],
      },
      {
        ...baseSources,
        hasDataset: true,
        datasetFields: ['memberId'],
      },
    );
    expect(datasetResult.readiness).toBe('ready');

    const fixtureResult = evaluateCaseReadiness(
      {
        id: 'case-fx',
        method: 'GET',
        path: '/members/{memberId}',
        variables: [
          {
            name: 'memberId',
            example: '',
            binding: { type: 'fixture', fixtureId: 'fx-1', variable: 'memberId' },
          },
        ],
        dataRequirements: [{ variable: 'memberId', description: '会员' }],
      },
      {
        ...baseSources,
        fixtures: { 'fx-1': { status: 'approved', provides: ['memberId'] } },
      },
    );
    expect(fixtureResult.readiness).toBe('ready');

    const draftFixture = evaluateCaseReadiness(
      {
        id: 'case-fx-draft',
        method: 'GET',
        path: '/members/{memberId}',
        variables: [
          {
            name: 'memberId',
            example: '',
            binding: { type: 'fixture', fixtureId: 'fx-1' },
          },
        ],
        dataRequirements: [{ variable: 'memberId', description: '会员' }],
      },
      {
        ...baseSources,
        fixtures: { 'fx-1': { status: 'draft', provides: ['memberId'] } },
      },
    );
    expect(draftFixture.readiness).toBe('blocked');
    expect(draftFixture.requirements[0].code).toBe('fixture_not_approved');

    const legacy = evaluateCaseReadiness(
      {
        id: 'case-legacy',
        method: 'GET',
        path: '/members/{memberId}',
        scenario: 'not_found',
        variables: [{ name: 'memberId', example: '999999' }],
      },
      baseSources,
    );
    expect(legacy.readiness).toBe('ready');
  });
});
