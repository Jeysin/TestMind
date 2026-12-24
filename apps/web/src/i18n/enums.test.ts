import { describe, expect, it } from 'vitest';
import {
  CASE_SCENARIO_VALUES,
  enumColor,
  enumDescription,
  enumLabel,
  enumOptions,
  enumTagMeta,
  PLAN_SCENARIO_VALUES,
} from './enums';
import { enUS } from './messages/en-US';

function createTranslator(catalog: Record<string, string> = {}) {
  return (key: string, vars?: Record<string, unknown>) => {
    const template = catalog[key] ?? key;
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, (_, name: string) =>
      vars[name] === undefined || vars[name] === null ? `{${name}}` : String(vars[name]),
    );
  };
}

const zh = createTranslator();
const en = createTranslator(enUS);

describe('controlled enum dictionary', () => {
  it('localizes scenario labels by UI locale without changing stored values', () => {
    expect(enumLabel('scenario', 'positive', zh)).toBe('正向');
    expect(enumLabel('scenario', 'negative', zh)).toBe('负向');
    expect(enumLabel('scenario', 'boundary', zh)).toBe('边界');
    expect(enumLabel('scenario', 'auth', zh)).toBe('鉴权');
    expect(enumLabel('scenario', 'exception', zh)).toBe('异常');
    expect(enumLabel('scenario', 'idempotency', zh)).toBe('幂等');
    expect(enumLabel('scenario', 'not_found', zh)).toBe('资源不存在');

    expect(enumLabel('scenario', 'positive', en)).toBe('Positive');
    expect(enumLabel('scenario', 'auth', en)).toBe('Auth');
    expect(enumLabel('scenario', 'not_found', en)).toBe('Not Found');
  });

  it('keeps legacy non-standard values instead of dropping or translating them', () => {
    expect(enumLabel('scenario', 'legacy_flow', zh)).toBe('legacy_flow');
    expect(enumLabel('scenario', 'legacy_flow', en)).toBe('legacy_flow');
    expect(enumColor('scenario', 'legacy_flow')).toBe('default');
    expect(enumTagMeta('scenario', 'legacy_flow', zh)).toEqual({
      label: 'legacy_flow',
      color: 'default',
    });
  });

  it('provides descriptions for standard scenario types', () => {
    for (const value of PLAN_SCENARIO_VALUES) {
      expect(enumDescription('scenario', value, zh)).toBeTruthy();
      expect(enumDescription('scenario', value, en)).not.toBe(
        enumDescription('scenario', value, zh),
      );
    }
  });

  it('builds plan options with standard values and preserves legacy values', () => {
    const options = enumOptions('scenario', zh, {
      values: PLAN_SCENARIO_VALUES,
      includeUnknown: ['legacy_flow', 'positive'],
    });
    expect(options.map((item) => item.value)).toEqual([...PLAN_SCENARIO_VALUES, 'legacy_flow']);
    expect(options[0]).toMatchObject({ value: 'positive', label: '正向' });
    expect(options[0]?.description).toBeTruthy();
    const legacy = options.find((item) => item.value === 'legacy_flow');
    expect(legacy).toMatchObject({
      label: 'legacy_flow（自定义）',
      description: '历史数据中的自定义取值，保存时会保留',
    });
  });

  it('localizes custom legacy option labels in English', () => {
    const options = enumOptions('scenario', en, {
      values: PLAN_SCENARIO_VALUES,
      includeUnknown: ['legacy_flow'],
    });
    expect(options.find((item) => item.value === 'legacy_flow')).toMatchObject({
      label: 'legacy_flow (Custom)',
      description: 'Custom value from legacy data; it will be preserved when saving',
    });
  });

  it('includes UI scenarios for test cases but not for test plans', () => {
    expect(PLAN_SCENARIO_VALUES).toEqual([
      'positive',
      'negative',
      'boundary',
      'auth',
      'exception',
      'idempotency',
      'not_found',
    ]);
    expect(CASE_SCENARIO_VALUES).toEqual(
      expect.arrayContaining([...PLAN_SCENARIO_VALUES, 'login', 'crud', 'critical_path', 'smoke']),
    );
  });

  it('localizes other controlled fields such as risk, status and assertion type', () => {
    expect(enumLabel('riskLevel', 'high', zh)).toBe('高风险');
    expect(enumLabel('riskLevel', 'high', en)).toBe('High risk');
    expect(enumLabel('resultStatus', 'passed', en)).toBe('Passed');
    expect(enumLabel('assertionType', 'status', zh)).toBe('状态码');
    expect(enumLabel('assertionType', 'status', en)).toBe('Status code');
    expect(enumLabel('assertionType', 'businessRule', en)).toBe('Business rule');
  });
});
