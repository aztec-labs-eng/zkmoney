/**
 * Mock for @aztec/bb-prover WASM provers
 *
 * These classes are never instantiated because we inject our own React Native
 * native prover via PXECreationOptions. This mock exists solely to prevent
 * Metro from bundling the WASM prover code which causes issues in React Native.
 */

class BBWASMLazyPrivateKernelProver {
  constructor() {
    throw new Error(
      "WASM prover not available in React Native. Use @obsidion/aztec-react-native-prover and inject via options.prover instead.",
    )
  }
}

class BBWASMBundlePrivateKernelProver {
  constructor() {
    throw new Error(
      "WASM prover not available in React Native. Use @obsidion/aztec-react-native-prover and inject via options.prover instead.",
    )
  }
}

module.exports = {
  BBWASMLazyPrivateKernelProver,
  BBWASMBundlePrivateKernelProver,
}
