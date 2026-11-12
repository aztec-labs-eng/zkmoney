import { toFailure, WalletError } from "@obsidion/core/errors"
import { derived, service, serviceStatus, type ReadonlyStore } from "@obsidion/front-core"
import type { EngineMethod, EngineRequests, EngineState } from "../protocol"

/** What the engine needs of the wallet once it has booted. */
export interface BootedWallet {
  store: "opfs" | "memory"
  rollupAddress: string
  blockNumber(): Promise<number>
  stop(): Promise<void>
}

export interface EngineDeps {
  build: string
  network: string
  threads: boolean
  boot(): Promise<BootedWallet>
}

/** The page's wallet, as the app sees it. */
export interface Engine {
  state: ReadonlyStore<EngineState>
  /**
   * Answers a request from the bridge. `params` and the reply, an `EngineReply`, are JSON text.
   * Never rejects: a failure is a reply.
   */
  request(method: string, params: string): Promise<string>
  close(): void
}

// A phone loses its network often, so a failed boot tries again without the app asking.
const BOOT_RETRY = { baseMs: 2_000, maxMs: 30_000 }

type Handlers = {
  [M in EngineMethod]: (params: EngineRequests[M]["params"]) => Promise<EngineRequests[M]["result"]>
}

function parse(params: string): unknown {
  try {
    return JSON.parse(params)
  } catch (cause) {
    throw new WalletError("invariant", "the request's params are not JSON", { cause })
  }
}

export function createEngine(deps: EngineDeps): Engine {
  const wallet = service<[], BootedWallet>(
    "wallet",
    { from: [], dispose: (booted) => booted.stop(), retry: BOOT_RETRY },
    () => deps.boot(),
  )
  const state = derived(
    [wallet],
    (booted): EngineState => ({
      build: deps.build,
      network: deps.network,
      threads: deps.threads,
      wallet: serviceStatus(booted),
      ...(booted.status === "failed" && { failure: toFailure(booted.error) }),
      ...(booted.status === "ready" && {
        store: booted.value.store,
        rollupAddress: booted.value.rollupAddress,
      }),
    }),
  )
  const handlers: Handlers = {
    blockNumber: async () => (await wallet.ready()).blockNumber(),
  }
  return {
    state,
    async request(method, params) {
      try {
        if (!Object.hasOwn(handlers, method)) {
          throw new WalletError("invariant", `no request named ${method}`)
        }
        const value = await handlers[method as EngineMethod](parse(params) as null)
        return JSON.stringify({ ok: true, value })
      } catch (e) {
        return JSON.stringify({ ok: false, failure: toFailure(e) })
      }
    },
    close: () => wallet.close(),
  }
}
