// Minimal mock implementation of @aztec/noir-protocol-circuits-types for React Native
// This prevents bundling errors and WASM dependencies

import { Fr } from "@aztec/foundation"

console.warn(
  "Using minimal mock implementation of @aztec/noir-protocol-circuits-types for React Native",
)

/**
 * Mock implementation of getVKTreeRoot that returns Fr.ZERO
 * This avoids the need to import the actual WASM-dependent implementation
 */
export function getVKTreeRoot(): Fr {
  return Fr.ZERO
}

// Export any other commonly used functions as no-ops or simple mocks
export const ProtocolCircuitVks = {
  getVKTreeRoot,
}

// Default export
export default {
  getVKTreeRoot,
  ProtocolCircuitVks,
}
