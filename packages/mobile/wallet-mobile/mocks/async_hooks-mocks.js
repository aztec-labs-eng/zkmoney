// packages/mobile/wallet-mobile/mocks/async_hooks-mock.js
class AsyncLocalStorage {
  constructor() {
    this._store = undefined
  }
  disable() {
    this._store = undefined
  }
  getStore() {
    return this._store
  }
  run(store, callback, ...args) {
    this._store = store
    return callback(...args)
  }
  enterWith(store) {
    this._store = store
  }
}

class AsyncResource {
  runInAsyncScope(fn, thisArg, ...args) {
    return fn.apply(thisArg, args)
  }
}

function createHook() {
  return { enable() {}, disable() {} }
}
function executionAsyncId() {
  return 0
}
function triggerAsyncId() {
  return 0
}

module.exports = {
  AsyncLocalStorage,
  AsyncResource,
  createHook,
  executionAsyncId,
  triggerAsyncId,
}
