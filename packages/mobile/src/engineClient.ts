import type {
  EngineMethod,
  EngineReply,
  EngineRequests,
  EngineState,
} from "@obsidion/mobile-engine/protocol"

/** What the client needs of the native module, so a test can stand in for it. */
export interface EngineNative {
  start(): Promise<string | null>
  request(method: string, params: string): Promise<string>
  addListener(
    event: "onState",
    listener: (event: { state: string | null }) => void,
  ): { remove(): void }
}

/** The wallet page, as the app's screens read it. */
export interface EngineClient {
  /**
   * For `useSyncExternalStore`: the same object until the page posts a new state. Undefined until
   * the page posts one, and again when iOS ends its process.
   */
  getState(): EngineState | undefined
  subscribe(listener: () => void): () => void
  /** Rejects when the app cannot host the page, such as a build without it. */
  start(): Promise<void>
  /** Never rejects: a failure is a reply. */
  request<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>>
}

export function createEngineClient(native: EngineNative): EngineClient {
  let state: EngineState | undefined
  const listeners = new Set<() => void>()
  const take = (json: string | null) => {
    state = json === null ? undefined : (JSON.parse(json) as EngineState)
    for (const listener of listeners) listener()
  }
  native.addListener("onState", (event) => take(event.state))
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async start() {
      const last = await native.start()
      // Reloading the app's JavaScript leaves the page running, so its last state arrives here.
      if (last && !state) take(last)
    },
    async request(method, params) {
      try {
        return JSON.parse(await native.request(method, JSON.stringify(params)))
      } catch (e) {
        // The page could not answer: it has not loaded, or iOS ended its process mid-request.
        return { ok: false, failure: { code: "wallet.notReady", detail: String(e) } }
      }
    },
  }
}
