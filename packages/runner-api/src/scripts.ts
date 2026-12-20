import vm from 'node:vm';

export interface ScriptState {
  variables: Record<string, string>;
  request?: Record<string, unknown>;
  response?: Record<string, unknown>;
  status?: number;
  durationMs?: number;
}

export function runSandboxScript(
  script: string,
  state: ScriptState,
): { error?: string; changedVariables: Record<string, string> } {
  const before = { ...state.variables };
  const sandbox = {
    variables: state.variables,
    request: state.request,
    response: state.response,
    status: state.status,
    durationMs: state.durationMs,
    setVariable: (name: string, value: unknown) => {
      state.variables[name] = typeof value === 'object' ? JSON.stringify(value) : String(value);
    },
    console: { log: () => undefined, warn: () => undefined, error: () => undefined },
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Date,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
  };
  try {
    vm.runInNewContext(`(function(){\n${script}\n})()`, sandbox, { timeout: 200 });
    const changed: Record<string, string> = {};
    for (const [key, value] of Object.entries(state.variables)) {
      if (before[key] !== value) changed[key] = value;
    }
    return { changedVariables: changed };
  } catch (error) {
    return {
      error: (error as Error).message,
      changedVariables: {},
    };
  }
}
