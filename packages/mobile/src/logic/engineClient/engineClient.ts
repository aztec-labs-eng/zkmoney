import type {
  CreatingMethod,
  EngineMethod,
  EngineReply,
  EngineRequests,
  EngineState,
  ProtocolVersion,
  SignedMethod,
  SignedParams,
} from "@obsidion/mobile-engine/protocol"

/** The bridge protocol this app speaks: a page that posts another can't serve it. */
export const PROTOCOL: ProtocolVersion = 1

type WithdrawFlow = NonNullable<
  NonNullable<NonNullable<EngineState["account"]>["withdraw"]>["flow"]
>

/**
 * `next` with the withdraw flow at its higher revision of `next`'s and `held`'s. An event's reply
 * and a state post reach the app by different routes, so either can arrive after a newer one.
 */
function newerFlow(next: EngineState, held: WithdrawFlow | undefined): EngineState {
  const withdraw = next.account?.withdraw
  const flow = withdraw?.flow
  if (!flow || !held || held.flowId !== flow.flowId || held.revision <= flow.revision) return next
  return { ...next, account: { ...next.account!, withdraw: { ...withdraw, flow: held } } }
}

/** What the client needs of the native module, so a test can stand in for it. */
export interface EngineNative {
  start(): Promise<string | null>
  request(method: string, params: string): Promise<string>
  requestSigned(method: string, params: string): Promise<string>
  requestCreating(method: string, params: string): Promise<string>
  passkeyDomain(): string | null
  signInWithPasskey(): Promise<string | null>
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
  /**
   * A payment, made from the tap that confirms it: the page may ask the passkey for one
   * signature. Never rejects.
   */
  requestSigned<M extends SignedMethod>(method: M, params: SignedParams<M>): Promise<EngineReply<M>>
  /**
   * A sign-up, made from the tap that confirms it: the page may have iOS create one passkey, which
   * signs from then on. Never rejects.
   */
  requestCreating<M extends CreatingMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>>
  /** The bundled page's passkey domain. */
  passkeyDomain: string | undefined
  /** Never rejects. Undefined when the user dismissed the passkey sheet. */
  signInWithPasskey(): Promise<EngineReply<"signIn"> | undefined>
}

export function createEngineClient(native: EngineNative): EngineClient {
  let state: EngineState | undefined
  const listeners = new Set<() => void>()
  const take = (next: EngineState | undefined) => {
    state = next && newerFlow(next, state?.account?.withdraw?.flow)
    for (const listener of listeners) listener()
  }
  const post = (json: string | null) => take(json === null ? undefined : JSON.parse(json))
  native.addListener("onState", (event) => post(event.state))
  const ask = async (
    via: "request" | "requestSigned" | "requestCreating",
    method: string,
    params: unknown,
  ) => {
    try {
      return JSON.parse(await native[via](method, JSON.stringify(params)))
    } catch (e) {
      // The page could not answer: it has not loaded, or iOS ended its process mid-request.
      return { ok: false, failure: { code: "wallet.notReady", detail: String(e) } }
    }
  }
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async start() {
      const last = await native.start()
      // Reloading the app's JavaScript leaves the page running, so its last state arrives here.
      if (last && !state) post(last)
    },
    async request(method, params) {
      const reply = await ask("request", method, params)
      // Screens read the flow from the state alone, so an event's reply lands there when newer.
      if (method === "withdrawEvent" && reply.ok && state) {
        const replied = newerFlow(state, reply.value as WithdrawFlow)
        if (replied !== state) take(replied)
      }
      return reply
    },
    requestSigned: (method, params) => ask("requestSigned", method, params),
    requestCreating: (method, params) => ask("requestCreating", method, params),
    passkeyDomain: native.passkeyDomain() ?? undefined,
    async signInWithPasskey() {
      try {
        const reply = await native.signInWithPasskey()
        return reply === null ? undefined : JSON.parse(reply)
      } catch (e) {
        // With no state the page is gone, and could not take the answer. Otherwise iOS could
        // not ask.
        const code = state ? "account.unlockFailed" : "wallet.notReady"
        return { ok: false, failure: { code, detail: String(e) } }
      }
    },
  }
}
