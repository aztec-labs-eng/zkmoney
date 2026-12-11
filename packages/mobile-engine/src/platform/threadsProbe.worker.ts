// Starts a worker of its own, as bb.js's main worker starts its thread workers, hands it shared
// memory, and posts whether the worker loaded and wrote to that memory.
function probe() {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  const leaf = new Worker(new URL("./threadsProbeLeaf.worker.ts", import.meta.url), {
    type: "module",
  })
  const answer = (loaded: boolean) => {
    postMessage(loaded)
    leaf.terminate()
  }
  leaf.onmessage = () => answer(Atomics.load(shared, 0) === 1)
  leaf.onerror = () => answer(false)
  leaf.postMessage(shared)
}

probe()
