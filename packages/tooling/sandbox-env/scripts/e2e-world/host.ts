// Hosts one E2E world at a time for a Playwright worker, in a process of its own. A test may block its own
// event loop (a synchronous `cast` call), which must not stall the node and L1 it is waiting on; and the host pays
// the stack's imports once for every world its worker runs.
//
// Protocol (IPC): {op: "start", snapshot} -> {op: "started", world: {env, routes, ...}} | {op: "error", message};
// {op: "stop"} -> {op: "stopped"}.
import type { E2EWorld } from "./world.js"

let world: E2EWorld | undefined
const send = (message: object) => process.send?.(message)

process.on("message", async (message: { op: string; snapshot?: string }) => {
  try {
    if (message.op === "start") {
      const { startE2EWorld } = await import("./world.js")
      world = await startE2EWorld(message.snapshot!)
      const { stop: _stop, ...data } = world
      send({ op: "started", world: data })
    } else if (message.op === "stop") {
      await world?.stop()
      world = undefined
      send({ op: "stopped" })
    }
  } catch (err) {
    send({ op: "error", message: err instanceof Error ? (err.stack ?? err.message) : String(err) })
  }
})
process.on("disconnect", () => {
  void (world?.stop() ?? Promise.resolve()).finally(() => process.exit(0))
})
// Warm the imports while the first test is still being set up.
void import("./world.js")
send({ op: "ready" })
