// The card tab's controller for one session: the card client as a Service, the snapshot as a polled Query, and the
// commands of each flow. The client builds only once the wallet, account, token and TEE signer are ready. Nothing
// here fakes a chain, a Vault or a balance.
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Session } from "@obsidion/front-core/headless"
import {
  derived,
  memoryStore,
  service,
  WalletError,
  type QueryFactory,
  type Service,
} from "@obsidion/front-core/headless"
import type {
  CardApi,
  CardClient,
  CardSecrets,
  CardServiceUrls,
  CardSnapshot,
  FoundVault,
} from "@obsidion/sdk/card"
import {
  cardActionTransition,
  type CardActionEvent,
  type CardActionName,
  type CardActionState,
} from "../../card/cardAction"

/** The card environment of the build: `test` allows the test KYC proof and the simulator panel. */
export interface CardEnv {
  env: "test" | "prod"
  urls: CardServiceUrls
  /** The provider's session public key (SPKI, base64) for the card number reveal. */
  providerPublicKey?: string
}

/** NFR 20: a new purchase shows as pending within 5 seconds, so the snapshot polls at that pace. */
export const SNAPSHOT_POLL_MS = 4_000

export type CardSession = Pick<Session, "wallet" | "teeSigner"> &
  Partial<Pick<Session, "account" | "token">>

/** What the page gives the controller: the account secret, the query factory and the clock (ms). */
export interface CardHost {
  secretKey(): Promise<Fr | undefined>
  query: QueryFactory
  now(): number
}

export interface CardKit {
  client: CardClient
  api: CardApi
}

export type CardController = ReturnType<typeof openCardController>

export function openCardController(session: CardSession, env: CardEnv, host: CardHost) {
  const { account, token } = session
  if (!account || !token) throw new WalletError("wallet.notReady", "no account session")

  const kit: Service<CardKit> = service(
    "cardKit",
    {
      from: [session.wallet, account, token, session.teeSigner] as const,
      retry: { baseMs: 4_000, maxMs: 60_000 },
    },
    async ([wallet, accountValue, tokenService, teeSigner], signal) => {
      const sdk = await import("@obsidion/sdk/card")
      signal.throwIfAborted()
      const msk = await host.secretKey()
      if (!msk) throw new WalletError("wallet.notReady", "no account secret")
      const authKey = await sdk.cardAuthKeyPair(await sdk.cardAuthKeyOf(msk, new Fr(0)))
      const api = sdk.createCardApi({ urls: env.urls, auth: async () => authKey })
      const config = await api.config()
      const vaults = new sdk.CardVaultService({
        wallet,
        teeSigner,
        account: accountValue,
        artifact: sdk.vaultArtifact(),
        tokenContract: () => tokenService.getTokenContract(),
      })
      await vaults.registerProgram(config, sdk.registryArtifact())
      const resolveSpendMetadata = await accountValue.makeSpendMetadataResolver()
      const client = sdk.createCardClient({
        api,
        vaults,
        config,
        vaultArtifact: sdk.vaultArtifact(),
        msk,
        account: accountValue.getAddress(),
        sendToken: async (to, amount, options) => {
          const sent = await tokenService.sendToken(to, amount.toString(), {
            useRawAmount: true,
            resolveSpendMetadata,
            ...options,
          })
          return { txHash: (await sent.txPromise).txHash }
        },
        kyc: sdk.kycProviderFor(env.env),
        now: () => Math.floor(host.now() / 1000),
        providerPublicKey: env.providerPublicKey,
      })
      return { client, api }
    },
  )

  const snapshotQuery = host.query<[], CardSnapshot, { kit: typeof kit }>("cardSnapshot", {
    needs: { kit },
    poll: SNAPSHOT_POLL_MS,
    load: (_signal, { kit: ready }) => ready.client.snapshot(),
  })
  const snapshot = snapshotQuery()

  let starts = 0
  const action = memoryStore<CardActionState>({ status: "idle" })
  const dispatch = (event: CardActionEvent) => action.set(cardActionTransition(action.get(), event))
  const revealed = memoryStore<CardSecrets | undefined>(undefined)
  const found = memoryStore<readonly FoundVault[] | undefined>(undefined)

  async function ready(signal?: AbortSignal): Promise<CardKit> {
    return kit.ready(signal)
  }

  /** Runs `body` as the one action in flight. A failure shows in `action` and rethrows nothing. */
  async function run<T>(
    name: CardActionName,
    body: (kit: CardKit, step: (text: string) => void) => Promise<T>,
  ): Promise<T | undefined> {
    if (action.get().status === "working") return undefined
    dispatch({ type: "start", name })
    try {
      const value = await body(await ready(), (text) => dispatch({ type: "step", step: text }))
      dispatch({ type: "finish" })
      snapshot.refresh()
      return value
    } catch (error) {
      dispatch({ type: "fail", error })
      return undefined
    }
  }

  return {
    kit,
    snapshot,
    action: action.readonly,
    /** The revealed card number. It stays in memory until `hide`. */
    revealed: revealed.readonly,
    found: found.readonly,
    /** The test panel's calls exist only in the test environment. */
    sim: env.env === "test" ? (env.urls.sim ? "available" : "no-url") : "off",
    env: env.env,
    reset: () => dispatch({ type: "reset" }),
    refresh: () => snapshot.refresh(),

    async eligibility(country: string): Promise<boolean> {
      return (await (await ready()).client.eligibility(country)).eligible
    },

    apply: (fields: { phone: string; email: string; country: string }) =>
      run("apply", ({ client }) => client.apply(fields)),

    /** Issues the card, then sets up and registers its Vault. A retry resumes where it stopped. */
    setup: () =>
      run("setup", async ({ client, api }, step) => {
        step("issue")
        const issued = await client.issueCard()
        const record = (await api.cards()).find((card) => card.cardId === issued.cardId)
        if (!record) throw new WalletError("invariant", "the issued card is not in the card list")
        step("vault")
        await client.setupVault(record)
      }),

    fund: (cents: bigint) => run("fund", ({ client }) => client.fund(cents)),
    withdraw: (cents: bigint) => run("withdraw", ({ client }) => client.withdraw(cents)),
    requestExit: (cents: bigint) => run("requestExit", ({ client }) => client.requestExit(cents)),
    completeExit: (cents: bigint) =>
      run("completeExit", ({ client }) => client.completeExit(cents)),
    setCaps: (caps: { perTx: bigint; perDay: bigint }) =>
      run("caps", ({ client }) => client.setCaps(caps)),
    lock: (cardId: string) => run("lock", ({ client }) => client.lock(cardId)),
    unlock: (cardId: string) => run("unlock", ({ client }) => client.unlock(cardId)),
    replace: (cardId: string) => run("replace", ({ client }) => client.replace(cardId)),

    async reveal(cardId: string) {
      const secrets = await run("reveal", ({ client }) => client.reveal(cardId))
      revealed.set(secrets)
    },
    hide: () => revealed.set(undefined),

    async recover(options?: { maxIndex?: number }) {
      found.set(await run("recover", ({ client }) => client.recover(options)))
    },

    /** The provider simulator's routes. Only the test panel calls them. */
    simulator: async () => (env.env === "test" ? (await ready()).api.sim : undefined),

    state: derived([action], (state) => state),
    /**
     * Screen flow start: the service closes when the screen goes. A StrictMode replay aborts a start and
     * starts it again in the same tick, so the close waits for a microtask and the next start cancels it.
     */
    start(signal: AbortSignal) {
      const mine = ++starts
      signal.addEventListener("abort", () => queueMicrotask(() => starts === mine && kit.close()), {
        once: true,
      })
    },
  }
}
