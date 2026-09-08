// Vitest setup (vitest.config.ts `setupFiles`): the React 19 act() environment flag,
// previously re-declared per test file.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom ships no WebAuthn, so the onboarding capability check would read every jsdom test as a
// passkey-less browser and disable the flow. Suites that opt into the node environment have no
// window at all; tests covering the unsupported branch delete this themselves.
if (typeof window !== "undefined") {
  ;(window as { PublicKeyCredential?: unknown }).PublicKeyCredential ??= class {}
}

// jsdom has the dialog element but no top-layer API. Browser capture tests verify native focus
// and inert behavior; component tests need only the open/close state to exercise their controls.
if (typeof HTMLDialogElement !== "undefined") {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () { this.open = false }
}
