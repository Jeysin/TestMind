import { describe, expect, it } from 'vitest';
import {
  buildVariables,
  renderBuiltinsOnly,
  renderTemplate,
  UnresolvedVariableError,
} from './variables';

describe('test data variables', () => {
  it('applies precedence example < env < extra < dataset < explicit < builtins', () => {
    const variables = buildVariables(
      [{ name: 'memberId', example: 'from-example' }],
      { memberId: 'from-env', onlyEnv: 'env' },
      { memberId: 'from-extra', onlyExtra: 'extra' },
      { memberId: 'from-dataset' },
      { memberId: 'from-explicit' },
      { __run_suffix: '1234567890' },
    );
    expect(variables.memberId).toBe('from-explicit');
    expect(variables.onlyEnv).toBe('env');
    expect(variables.onlyExtra).toBe('extra');
    expect(variables.__run_suffix).toBe('1234567890');
  });

  it('throws UnresolvedVariableError with the missing name', () => {
    try {
      renderTemplate({ path: '/members/{{memberId}}' }, {}, {});
      throw new Error('expected to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(UnresolvedVariableError);
      expect((error as UnresolvedVariableError).variable).toBe('memberId');
      expect((error as UnresolvedVariableError).message).toContain('memberId');
    }
  });

  it('renders only built-in tokens for dataset rows', () => {
    const rendered = renderBuiltinsOnly(
      { email: 'qa+{{__run_suffix}}@example.com', name: '{{userVar}}' },
      { __run_suffix: '123' },
    );
    expect(rendered).toEqual({ email: 'qa+123@example.com', name: '{{userVar}}' });
  });
});
