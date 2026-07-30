// Node-side Vitest shim for the mobile `@aztec/noir-acvm_js` fork.
//
// The fork's package entry is `./dest/index.js`, which CI does not build before
// wallet-mobile unit tests, so Vite can't resolve the bare package. Tests that
// exercise real behavior `vi.mock` it; this shim only makes the module ID
// resolvable. Anything reaching the native ACVM here fails loudly.

export type ACVMRNJSI = unknown

export function setAcvmGeneration(): void {}

export function resolveAcvmNative(): never {
  throw new Error("@aztec/noir-acvm_js native ACVM is not available in wallet-mobile Vitest")
}

export function executeProtocolCircuit(): never {
  throw new Error("@aztec/noir-acvm_js executeProtocolCircuit is not available in wallet-mobile Vitest")
}
