// Mock for @aztec/bb-prover — mobile uses @obsidion/aztec-react-native-prover instead
// This prevents the Node.js/WASM bb-prover from being loaded in React Native

class BBPrivateKernelProver {
  constructor() {
    throw new Error("BBPrivateKernelProver is not available on mobile. Use BBRNPrivateKernelProver.")
  }
}

class BBLazyPrivateKernelProver {
  constructor() {
    throw new Error("BBLazyPrivateKernelProver is not available on mobile. Use BBRNPrivateKernelProver.")
  }
}

class BBBundlePrivateKernelProver {
  constructor() {
    throw new Error("BBBundlePrivateKernelProver is not available on mobile. Use BBRNPrivateKernelProver.")
  }
}

module.exports = {
  BBPrivateKernelProver,
  BBLazyPrivateKernelProver,
  BBBundlePrivateKernelProver,
}
