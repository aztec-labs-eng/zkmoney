/**
 * Mock for @aztec/kv-store/indexeddb
 *
 * IndexedDB is not available in React Native. This mock prevents Metro from
 * bundling the upstream IndexedDB implementation which would cause errors.
 *
 * Use @obsidion/aztec-sqlite-store instead for React Native.
 */

export async function createStore() {
  throw new Error(
    "IndexedDB not available in React Native - use @obsidion/aztec-sqlite-store instead",
  )
}

export class IndexedDBAztecKVStore {
  constructor() {
    throw new Error(
      "IndexedDB not available in React Native - use @obsidion/aztec-sqlite-store instead",
    )
  }
}

// Also mock any other exports that might be imported
export class IndexedDBAztecMap {
  constructor() {
    throw new Error("IndexedDB not available in React Native")
  }
}

export class IndexedDBAztecMultiMap {
  constructor() {
    throw new Error("IndexedDB not available in React Native")
  }
}

export class IndexedDBAztecSet {
  constructor() {
    throw new Error("IndexedDB not available in React Native")
  }
}

export class IndexedDBAztecArray {
  constructor() {
    throw new Error("IndexedDB not available in React Native")
  }
}

export class IndexedDBAztecSingleton {
  constructor() {
    throw new Error("IndexedDB not available in React Native")
  }
}
