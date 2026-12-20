import { describe, expect, it } from 'vitest';
import { evaluateAssertion } from './assertions';
import { runSandboxScript } from './scripts';

describe('runner sandbox hardening', () => {
  it('executes normal pre/post scripts and captures changed variables', () => {
    const state = { variables: { a: '1' }, status: 200 };
    const result = runSandboxScript(
      "setVariable('b', Number(variables.a) + 1); setVariable('obj', { ok: true });",
      state,
    );
    expect(result.error).toBeUndefined();
    expect(result.changedVariables).toEqual({ b: '2', obj: '{"ok":true}' });
  });

  it('does not expose host process/require and blocks Function/eval escapes', () => {
    const state = { variables: {} };
    const probe = runSandboxScript(
      "setVariable('hasProcess', typeof process); setVariable('hasRequire', typeof require);",
      state,
    );
    expect(probe.error).toBeUndefined();
    expect(probe.changedVariables.hasProcess).toBe('undefined');
    expect(probe.changedVariables.hasRequire).toBe('undefined');

    const escapeAttempt = runSandboxScript(
      "setVariable.constructor.constructor('return process')().exit(1);",
      state,
    );
    expect(escapeAttempt.error).toBeTruthy();

    const escape2 = runSandboxScript(
      "({}).constructor.constructor('return process')().exit(1);",
      state,
    );
    expect(escape2.error).toBeTruthy();
  });

  it('evaluates businessRule assertions without exposing host objects', () => {
    const context = { status: 200, headers: { 'x-ok': '1' }, body: { id: 1 }, durationMs: 12 };
    const passed = evaluateAssertion(
      { type: 'businessRule', expression: 'status === 200 && body.id === 1' },
      context,
    );
    expect(passed.passed).toBe(true);

    const isolated = evaluateAssertion(
      { type: 'businessRule', expression: "typeof process === 'undefined'" },
      context,
    );
    expect(isolated.passed).toBe(true);

    const blocked = evaluateAssertion(
      {
        type: 'businessRule',
        expression: "({}).constructor.constructor('return process')().exit(1)",
      },
      context,
    );
    expect(blocked.passed).toBe(false);
    expect(blocked.message).toMatch(/assertion error/);
  });
});
