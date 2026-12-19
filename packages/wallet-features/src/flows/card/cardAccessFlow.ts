import {
  WalletError,
  toFailure,
  type Failure,
  cardBase64,
  createCardCommands,
  createCardGateway,
  createCardQueries,
  createCardSession,
  memoryStore,
  oxideAccountPasskey,
  type CardGatewayConfig,
  type Session,
  type QueryFactory,
} from "@obsidion/front-core/headless"
import type { AlphaAuthProvider } from "@obsidion/sdk"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { hexToBytes } from "viem"
import { cardControlIntent } from "../../card/cardIntent"
import { connectCard } from "./connectCard"
import { openCardFlow, type CardFlowDeps } from "./cardFlow"

/** The connection's authority is recovered through the same verified identity query as account settings. */
export function openCardAccessFlow(
  session: Pick<Session, "identity" | "accountKeys" | "db"> & {
    page: Pick<Session["page"], "now">
  },
  config: CardGatewayConfig | undefined,
  fetcher: typeof fetch,
  ports: {
    requestRef(): string
    auth: { sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined> }
    query: QueryFactory
  },
) {
  const failure = memoryStore<Failure | undefined>(undefined)
  const connection = memoryStore<"idle" | "connecting" | "ready" | "failed">("idle")
  let signal: AbortSignal | undefined
  let release: (() => void) | undefined
  let deps: CardFlowDeps | undefined
  let queries: ReturnType<typeof createCardQueries> | undefined
  const form = openCardFlow(() => deps)
  return {
    connection: connection.readonly,
    failure: failure.readonly,
    state: form.state,
    get snapshot() {
      return queries?.state
    },
    get history() {
      return queries?.history
    },
    get applications() {
      return queries?.applications
    },
    get disputes() {
      return queries?.disputes
    },
    refreshRecords() {
      queries?.applications.refresh()
      queries?.disputes.refresh()
    },
    start(ended: AbortSignal) {
      signal = ended
      form.start(ended)
      ended.addEventListener(
        "abort",
        () => {
          release?.()
          release = undefined
          deps = undefined
          queries = undefined
        },
        { once: true },
      )
    },
    open: form.open,
    submit: form.submit,
    async control(action: "lock" | "caps", fields: Record<string, string>, decimals: number) {
      const loaded = queries?.state.get()
      if (loaded?.status !== "ready" || loaded.error) {
        failure.set({ code: "card.requestFailed" })
        return
      }
      const intent = cardControlIntent(action, fields, loaded.value, decimals, fields.cardId)
      if (!intent) {
        failure.set({ code: "card.requestFailed" })
        return
      }
      failure.set(undefined)
      await form.submit(intent.method, intent.path, intent.payload)
    },
    check: form.check,
    async connect() {
      if (
        !config ||
        signal?.aborted ||
        connection.get() === "connecting" ||
        (connection.get() === "ready" && !queries?.state.get().error)
      )
        return
      // This flow owns one screen's resources. Returning to Card requires a fresh ceremony.
      release?.()
      release = undefined
      deps = undefined
      queries = undefined
      failure.set(undefined)
      connection.set("connecting")
      let candidate: (() => void) | undefined
      try {
        const address = session.identity.get().value?.address
        if (!address) throw new WalletError("account.locked")
        const [identity, keys] = await Promise.all([
          session.accountKeys(address).read(signal),
          ports.auth.sessionKeys(),
        ])
        if (identity === "unverified" || !keys) throw new WalletError("account.locked")
        const passkey = await oxideAccountPasskey(keys.authProvider, signal)
        if (!passkey) throw new WalletError("account.passkeyLocked")
        const gateway = createCardGateway(config, fetcher, session.page.now)
        const connected = await connectCard(
          gateway,
          {
            program: config.program,
            account: cardBase64(hexToBytes(identity.owner)),
            masterSecret: keys.secretKey,
            passkey,
          },
          signal,
        )
        if (signal?.aborted) {
          connected.signer.destroy()
          return
        }
        const cardSession = createCardSession(gateway, {
          initial: connected.session,
          signer: connected.signer,
          account: cardBase64(hexToBytes(identity.owner)),
          program: config.program,
        })
        candidate = () => {
          cardSession.close()
          connected.signer.destroy()
        }
        deps = {
          gateway,
          signer: connected.signer,
          session: cardSession,
          commands: createCardCommands(session.db),
          now: session.page.now,
          requestRef: ports.requestRef,
          refresh: () => {
            queries?.state.refresh()
            queries?.applications.refresh()
            queries?.disputes.refresh()
          },
        }
        await form.resume()
        if (signal?.aborted) {
          candidate()
          deps = undefined
          return
        }
        queries = createCardQueries(ports.query, gateway, cardSession)
        release = candidate
        candidate = undefined
        connection.set("ready")
      } catch (error) {
        candidate?.()
        deps = undefined
        if (signal?.aborted) return
        failure.set(toFailure(error, "card.requestFailed"))
        connection.set("failed")
      }
    },
  }
}
