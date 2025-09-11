// Minimal mock implementation of @aztec/bb.js for React Native
// This prevents bundling errors when @zkpassport/sdk tries to import @aztec/bb.js

console.warn("Using minimal mock implementation of @aztec/bb.js for React Native")

// Mock the main exports that might be imported
export const Fr = class MockFr {
  constructor(value: any) {
    throw new Error("@aztec/bb.js operations are not supported in React Native")
  }
}

export const BarretenbergSync = class MockBarretenbergSync {
  static async initSingleton() {
    throw new Error("@aztec/bb.js operations are not supported in React Native")
  }

  static getSingleton() {
    throw new Error("@aztec/bb.js operations are not supported in React Native")
  }
}

export const RawBuffer = Uint8Array

// Default export
export default {
  Fr,
  BarretenbergSync,
  RawBuffer,
}
