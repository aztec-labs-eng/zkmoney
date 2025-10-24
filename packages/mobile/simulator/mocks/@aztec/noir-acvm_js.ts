// Minimal mock implementation of @aztec/noir-acvm_js for React Native
// This prevents bundling errors and WASM dependencies

console.warn("Using minimal mock implementation of @aztec/noir-acvm_js for React Native")

/**
 * Mock ACVM class that throws errors for unsupported operations
 */
export class ACVM {
  constructor() {
    throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
  }

  static async new(): Promise<ACVM> {
    throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
  }

  execute_circuit(): never {
    throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
  }

  finalize(): never {
    throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
  }
}

/**
 * Mock witness map functions
 */
export class WitnessMap {
  constructor() {
    throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
  }

  static new(): WitnessMap {
    throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
  }
}

/**
 * Mock compression functions
 */
export function compress_witness(): never {
  throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
}

export function decompress_witness(): never {
  throw new Error("@aztec/noir-acvm_js operations are not supported in React Native")
}

// Default export
export default {
  ACVM,
  WitnessMap,
  compress_witness,
  decompress_witness,
}
