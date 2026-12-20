import { describe, expect, it } from 'vitest';
import {
  allowedTransitions,
  canTransition,
  computeRegressionHint,
  evaluateRegressionOutcome,
  isDefectOpen,
  isDefectStatus,
} from './defect-state';

describe('defect state machine', () => {
  it('follows the main flow new -> in_progress -> fixed -> verified -> closed', () => {
    expect(canTransition('new', 'in_progress')).toBe(true);
    expect(canTransition('in_progress', 'fixed')).toBe(true);
    expect(canTransition('fixed', 'verified')).toBe(true);
    expect(canTransition('verified', 'closed')).toBe(true);
  });

  it('supports rejected and reopened paths', () => {
    expect(canTransition('new', 'rejected')).toBe(true);
    expect(canTransition('rejected', 'reopened')).toBe(true);
    expect(canTransition('rejected', 'new')).toBe(true);
    expect(canTransition('fixed', 'reopened')).toBe(true);
    expect(canTransition('verified', 'reopened')).toBe(true);
    expect(canTransition('closed', 'reopened')).toBe(true);
    expect(canTransition('reopened', 'in_progress')).toBe(true);
  });

  it('rejects invalid transitions', () => {
    expect(canTransition('new', 'fixed')).toBe(false);
    expect(canTransition('new', 'closed')).toBe(false);
    expect(canTransition('closed', 'verified')).toBe(false);
    expect(canTransition('in_progress', 'verified')).toBe(false);
    expect(canTransition('unknown', 'closed')).toBe(false);
  });

  it('lists allowed transitions and validates status values', () => {
    expect(allowedTransitions('new')).toEqual(['in_progress', 'rejected']);
    expect(allowedTransitions('closed')).toEqual(['reopened']);
    expect(allowedTransitions('unknown')).toEqual([]);
    expect(isDefectStatus('closed')).toBe(true);
    expect(isDefectStatus('done')).toBe(false);
  });

  it('treats closed and rejected defects as not open', () => {
    expect(isDefectOpen('new')).toBe(true);
    expect(isDefectOpen('reopened')).toBe(true);
    expect(isDefectOpen('closed')).toBe(false);
    expect(isDefectOpen('rejected')).toBe(false);
  });
});

describe('regression evaluation', () => {
  it('returns passed only when the run succeeded and all results passed', () => {
    expect(evaluateRegressionOutcome('succeeded', [{ status: 'passed' }])).toBe('passed');
    expect(
      evaluateRegressionOutcome('succeeded', [{ status: 'passed' }, { status: 'passed' }]),
    ).toBe('passed');
    expect(
      evaluateRegressionOutcome('succeeded', [{ status: 'passed' }, { status: 'failed' }]),
    ).toBe('failed');
    expect(evaluateRegressionOutcome('succeeded', [{ status: 'error' }])).toBe('failed');
    expect(evaluateRegressionOutcome('failed', [{ status: 'passed' }])).toBe('failed');
    expect(evaluateRegressionOutcome('succeeded', [])).toBe('unknown');
  });

  it('handles in-progress and cancelled runs', () => {
    expect(evaluateRegressionOutcome('running', [{ status: 'passed' }])).toBe('unknown');
    expect(evaluateRegressionOutcome('queued', [])).toBe('unknown');
    expect(evaluateRegressionOutcome('cancelled', [{ status: 'passed' }])).toBe('cancelled');
  });

  it('computes regression hints for recurrence and close readiness', () => {
    expect(computeRegressionHint({ status: 'reopened', lastRegressionStatus: 'failed' })).toContain(
      '复发',
    );
    expect(
      computeRegressionHint({ status: 'in_progress', lastRegressionStatus: 'failed' }),
    ).toContain('失败');
    expect(computeRegressionHint({ status: 'verified', lastRegressionStatus: 'passed' })).toContain(
      '可关闭',
    );
    expect(computeRegressionHint({ status: 'closed', lastRegressionStatus: 'passed' })).toContain(
      '已关闭',
    );
    expect(computeRegressionHint({ status: 'fixed', lastRegressionStatus: 'passed' })).toContain(
      '通过',
    );
    expect(computeRegressionHint({ status: 'new', lastRegressionStatus: null })).toBeNull();
  });
});
