// Bare `expo` boots the native runtime (async-require / winter), which
// references the React Native `__DEV__` global and can't load under Vitest. The
// only thing our JS wrappers import from it is `requireNativeModule`; stub it to
// throw so the wrappers (app-attest, shake, secure-clipboard) take their
// documented non-native fallback path. Mirrors the react-native / bb.js /
// react-native-keys shims wired in vitest.config.ts. A test needing real native
// behaviour must `vi.mock("expo", …)` explicitly (see secureClipboard.test.ts).
export function requireNativeModule(name: string): never {
  throw new Error(
    `expo test shim: requireNativeModule(${name}) is unavailable under Vitest. ` +
      "Mock the wrapper (e.g. modules/secure-clipboard) or the native module in the test.",
  )
}
