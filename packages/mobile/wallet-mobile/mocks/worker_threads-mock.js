// Mock for Node.js "worker_threads" module
// Required by @aztec/bb.js WASM backend (never used on mobile — native prover bypasses it)

module.exports = {
  Worker: class Worker {},
  isMainThread: true,
  parentPort: null,
  workerData: null,
  threadId: 0,
  MessageChannel: class MessageChannel {},
  MessagePort: class MessagePort {},
  BroadcastChannel: class BroadcastChannel {},
}
