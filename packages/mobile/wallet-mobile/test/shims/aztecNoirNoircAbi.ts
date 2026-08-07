// Node-side Vitest shim for the mobile `@aztec/noir-noirc_abi` fork.
//
// Same missing-`dest/` story as the acvm shim: the fork's package entry isn't
// built on CI, so Vite can't resolve the bare package. This shim only makes the
// module ID resolvable; tests needing real behavior `vi.mock` it.

export function setNoircGeneration(): void {}

export function abiEncode(): never {
  throw new Error("@aztec/noir-noirc_abi abiEncode is not available in wallet-mobile Vitest")
}
