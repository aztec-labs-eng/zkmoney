/** The sandbox's relayer, which runs what the wallet requests on L1. */
import { execFileSync } from "node:child_process"

/** How the stack starts it. The bracket keeps a shell whose argv carries the pattern from matching. */
const RELAYER = "[a]ztec-relay/yarn-project/relayer/dest/main.js"

const signal = (name: "STOP" | "CONT") => {
  execFileSync("pkill", [`-${name}`, "-f", RELAYER])
}

/** Holds the relayer still during `work`, so what the wallet requests waits on L1 until it ends. */
export async function withRelayerPaused<T>(work: () => Promise<T>): Promise<T> {
  signal("STOP")
  try {
    return await work()
  } finally {
    signal("CONT")
  }
}
