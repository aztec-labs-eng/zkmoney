import type {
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

/** What the client needs of the native module, so a test can stand in for it. */
export interface EngineNative {
  start(): Promise<string | null>
  request(method: string, params: string): Promise<string>
  requestSigned(method: string, params: string): Promise<string>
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
  /**
   * For `useSyncExternalStore`: iOS ended the page's process while it held an account no sign-out
   * was taking away. False again once an account signs in.
   */
  sessionEnded(): boolean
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
  /** The bundled page's passkey domain. */
  passkeyDomain: string | undefined
  /** Never rejects. Undefined when the user dismissed the passkey sheet. */
  signInWithPasskey(): Promise<EngineReply<"signIn"> | undefined>
}

export function createEngineClient(native: EngineNative): EngineClient {
  let state: EngineState | undefined
  let ended = false
  /** From a sign-out's request until the page loads again without the account. */
  let leaving = false
  const listeners = new Set<() => void>()
  const take = (json: string | null) => {
    const next = json === null ? undefined : (JSON.parse(json) as EngineState)
    if (next) {
      if (next.account) ended = false
      else leaving = false
    } else if (state?.account && !leaving) ended = true
    state = next
    for (const listener of listeners) listener()
  }
  native.addListener("onState", (event) => take(event.state))
  const ask = async (via: "request" | "requestSigned", method: string, params: unknown) => {
    try {
      return JSON.parse(await native[via](method, JSON.stringify(params)))
    } catch (e) {
      // The page could not answer: it has not loaded, or iOS ended its process mid-request.
      return { ok: false, failure: { code: "wallet.notReady", detail: String(e) } }
    }
  }
  return {
    getState: () => state,
    sessionEnded: () => ended,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async start() {
      const last = await native.start()
      // Reloading the app's JavaScript leaves the page running, so its last state arrives here.
      if (last && !state) take(last)
    },
    request(method, params) {
      if (method === "signOut") leaving = true
      return ask("request", method, params)
    },
    requestSigned: (method, params) => ask("requestSigned", method, params),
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
