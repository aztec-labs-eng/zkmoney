// Bare `expo` boots a native runtime that references `__DEV__` and can't load
// under Vitest. Wrappers only use `requireNativeModule`; stub it to throw so
// they fall back. Mirrors the other native shims in vitest.config.ts.
export function requireNativeModule(name: string): never {
  throw new Error(`expo test shim: requireNativeModule(${name}) is unavailable under Vitest`)
}
