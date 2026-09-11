import { createFrozenRuntime, SOURCE_GENERATION } from "./frozenRuntime.mjs"

let runtime
let tail = Promise.resolve()
self.onmessage = (event) => {
  const { id, method, args = [] } = event.data
  tail = tail.then(async () => {
    try {
      let result
      if (method === "open") {
        if (runtime) throw new Error("Source runtime is already open")
        runtime = await createFrozenRuntime(args[0])
        result = { identity: runtime.identity, generation: SOURCE_GENERATION }
      } else if (["validate", "candidates", "build", "refunded", "close"].includes(method)) {
        if (!runtime) throw new Error("Source runtime is not open")
        result = await runtime[method](...args)
        if (method === "close") runtime = undefined
      } else throw new Error("Unknown source runtime method")
      self.postMessage({ id, result })
    } catch (error) {
      self.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
    }
  })
}
