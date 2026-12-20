import vm from 'node:vm';

export interface ScriptState {
  variables: Record<string, string>;
  request?: Record<string, unknown>;
  response?: Record<string, unknown>;
  status?: number;
  durationMs?: number;
}

const SCRIPT_BOOTSTRAP = `
globalThis.__vars = Object.create(null);
globalThis.__init = function (raw) {
  const input = JSON.parse(raw);
  const vars = input.variables || {};
  for (const key of Object.keys(vars)) {
    __vars[key] = String(vars[key]);
  }
  globalThis.variables = __vars;
  globalThis.request = input.request;
  globalThis.response = input.response;
  globalThis.status = input.status;
  globalThis.durationMs = input.durationMs;
  globalThis.setVariable = function (name, value) {
    __vars[String(name)] =
      value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
  };
  globalThis.console = Object.freeze({
    log: function () {},
    warn: function () {},
    error: function () {},
  });
};
`;

/**
 * 受限脚本沙箱：仅向沙箱暴露原始数据与沙箱内定义的函数，
 * 不传入任何宿主对象/函数，并禁用沙箱内的代码生成（eval / Function）与 WASM。
 */
export function runSandboxScript(
  script: string,
  state: ScriptState,
): { error?: string; changedVariables: Record<string, string> } {
  const before = { ...state.variables };
  try {
    const context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
    });
    vm.runInContext(SCRIPT_BOOTSTRAP, context, { timeout: 50 });
    const payload = JSON.stringify({
      variables: state.variables,
      request: state.request ?? null,
      response: state.response ?? null,
      status: state.status ?? null,
      durationMs: state.durationMs ?? null,
    });
    vm.runInContext(`__init(${JSON.stringify(payload)})`, context, { timeout: 50 });
    vm.runInContext(`(function(){\n${script}\n})()`, context, { timeout: 200 });
    const serialized = vm.runInContext('JSON.stringify(__vars)', context, {
      timeout: 50,
    }) as string;
    const after = JSON.parse(serialized) as Record<string, string>;
    const changed: Record<string, string> = {};
    for (const [key, value] of Object.entries(after)) {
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
