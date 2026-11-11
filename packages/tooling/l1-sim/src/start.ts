import type { AddressInfo } from "node:net"
import { L1Chain, type L1ChainOptions } from "./l1-chain"
import { createL1Provider } from "./provider"
import { serveHttp } from "./serve-http"

/** A chain of its own behind a JSON-RPC URL on a free local port, as `startAnvil` gives one. Node only. */
export interface StartedL1Sim {
  chain: L1Chain
  rpcUrl: string
  stop(): Promise<void>
}

export async function startL1Sim(opts: L1ChainOptions = {}): Promise<StartedL1Sim> {
  const chain = await L1Chain.create(opts)
  const server = await serveHttp(createL1Provider(chain), 0)
  const { port } = server.address() as AddressInfo
  return {
    chain,
    rpcUrl: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  }
}
