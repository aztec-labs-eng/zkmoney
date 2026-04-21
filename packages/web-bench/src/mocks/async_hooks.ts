/* eslint-disable @typescript-eslint/no-explicit-any */
export class AsyncLocalStorage {
  run(_store: any, callback: (...args: any[]) => any, ...args: any[]) {
    return callback(...args)
  }
  getStore() {
    return undefined
  }
  enterWith(_store: any) {}
  disable() {}
}

export default { AsyncLocalStorage }
