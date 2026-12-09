// The worker `threadsProbe.worker.ts` starts: it writes to the memory it was handed, and says so.
onmessage = (event: MessageEvent<Int32Array>) => {
  Atomics.store(event.data, 0, 1)
  postMessage(true)
}
