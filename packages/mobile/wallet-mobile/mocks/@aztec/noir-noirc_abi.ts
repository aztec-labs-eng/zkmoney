// Minimal mock implementation of @aztec/noir-noirc_abi for React Native
// This prevents bundling errors and WASM dependencies

console.warn("Using minimal mock implementation of @aztec/noir-noirc_abi for React Native")

/**
 * Mock Abi class that throws errors for unsupported operations
 */
export class Abi {
  constructor() {
    throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
  }

  static fromBuffer(): Abi {
    throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
  }

  encode(): never {
    throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
  }

  decode(): never {
    throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
  }
}

/**
 * Mock ABI encoding/decoding functions
 */
export function abi_encode(): never {
  throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
}

export function abi_decode(): never {
  throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
}

export function abi_type_at(): never {
  throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
}

/**
 * Mock InputMap class
 */
export class InputMap {
  constructor() {
    throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
  }

  static new(): InputMap {
    throw new Error("@aztec/noir-noirc_abi operations are not supported in React Native")
  }
}

// Default export
export default {
  Abi,
  abi_encode,
  abi_decode,
  abi_type_at,
  InputMap,
}
