// Mock implementation of @aztec/pxe/client/lazy for React Native
// This allows bundling to succeed but throws clear errors at runtime
// since PXE service is not supported in React Native environments

console.warn("Using mock implementation of @aztec/pxe/client/lazy for React Native")

// Mock PXE service config - returns empty config to allow bundling
export function getPXEServiceConfig() {
  return {
    dataDirectory: "",
    l1ChainId: 31337,
    proverEnabled: false,
  }
}

// Mock PXE service creation - throws clear error at runtime
export async function createPXEService(aztecNode, config) {
  throw new Error(
    "PXE Service is not supported in React Native environments. " +
    "Local PXE services require Node.js/browser-specific APIs (WebAssembly, IndexedDB, etc.) " +
    "that are not available in React Native. Please use a remote PXE service instead."
  )
}

// Export any other functions that might be imported
export default {
  getPXEServiceConfig,
  createPXEService,
}
