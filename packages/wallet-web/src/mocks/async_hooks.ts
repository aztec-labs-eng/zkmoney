// Mock for Node.js 'async_hooks' module in browser
// AsyncLocalStorage is used for managing async context in Node.js

/* eslint-disable @typescript-eslint/no-explicit-any */
export class AsyncLocalStorage {
  run(_store: any, callback: (...args: any[]) => any, ...args: any[]) {
    // Simple mock - just run the callback without actual async context tracking
    return callback(...args)
  }

  getStore() {
    return undefined
  }

  enterWith(_store: any) {
    // No-op in browser
  }

  disable() {
    // No-op in browser
  }
}

export default {
  AsyncLocalStorage,
}
