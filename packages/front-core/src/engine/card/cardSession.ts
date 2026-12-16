/**
 * The card's engine over one session: the card auth key, the Card API, and the remote values of the
 * card tab as Queries. It sends no transaction: a command that does runs as an Operation in the
 * features, over the `chain` port. The session builds it when the card tab first asks.
 */
import { bytesToHex } from "@noble/hashes/utils"
import { WalletError } from "../errors"
import { memoryStore, type ReadonlyStore } from "../store/store"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import { bindDigest, cardAuthPublicKey, deriveCardAuthKey } from "./cardAuth"

/** The Card API takes the WebAuthn fields as base64url. */
const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
import { createCardApi, type CardApi } from "./cardApi"
import type {
  AuthSalt,
  CardApplication,
  CardConfig,
  CardRow,
  CardTransaction,
  Shortfall,
  VaultSummary,
} from "./cardTypes"
import { discoverVaults, type FoundVault } from "./vaultDiscovery"

/** What a passkey ceremony gives for one challenge. */
export interface PasskeyAssertion {
  signature: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

/** The account's current passkey, asked to sign a 32-byte challenge. */
export interface PasskeySigner {
  publicKey(): Promise<{ x: Uint8Array; y: Uint8Array }>
  sign(challenge: Uint8Array, signal?: AbortSignal): Promise<PasskeyAssertion>
}

/** A Vault the account owns, as the wallet names it. */
export interface CardVault {
  index: number
  address: string
}

/** What the card engine reads of the chain. The features implement it over the sdk's Vault service. */
export interface CardChain {
  /** The Vault of one counter, and whether it exists on chain. */
  vaultAt(index: number): Promise<{ address: string }>
  exists(address: string, signal?: AbortSignal): Promise<boolean>
}

export interface CardSessionDeps {
  /** The Card API base URL; none means the card is not configured on this network. */
  apiUrl: string | undefined
  fetch: typeof fetch
  /** Milliseconds since the epoch. */
  now(): number
  /** The account's address, read at each call: it is known once the account unlocks. */
  account(): string
  /** The account secret, or undefined while the wallet is locked. */
  secretKey(): Promise<Uint8Array | undefined>
  passkey(): Promise<PasskeySigner | undefined>
  /** The account contract instance the Card API recomputes the address from. */
  accountInstance(): Promise<unknown>
  random(bytes: number): Uint8Array
  chain: CardChain
  query: QueryFactory
}

/** Where the card tab stands before it shows a card. */
export type CardAuthState =
  /** No Card API on this network. */
  | { status: "unconfigured" }
  | { status: "locked" }
  /** The key is derived and the Card API took a call with it. */
  | { status: "ready" }
  /** The Card API does not know the key: the user binds it with a passkey. */
  | { status: "unbound" }

export interface CardSession {
  readonly auth: ReadonlyStore<CardAuthState>
  /** Derives the key and tries the Card API once. Opens no prompt. */
  start(): Promise<CardAuthState>
  /** Binds the card auth key with a passkey assertion. Opens a prompt. */
  bind(signal?: AbortSignal): Promise<void>
  api(): CardApi
  config: QueryEntry<CardConfig>
  application: QueryEntry<CardApplication>
  cards: QueryEntry<readonly CardRow[]>
  vaults: QueryEntry<readonly FoundVault<CardVault>[]>
  summary(vault: string): QueryEntry<VaultSummary>
  transactions(vault: string): QueryEntry<readonly CardTransaction[]>
  shortfalls(vault: string): QueryEntry<readonly Shortfall[]>
}

/** How often each remote value is read while a view shows it, in milliseconds. */
export const CARD_POLL_MS = {
  summary: 10_000,
  transactions: 15_000,
  cards: 20_000,
  application: 8_000,
}

export function openCardSession(deps: CardSessionDeps): CardSession {
  const auth = memoryStore<CardAuthState>(
    deps.apiUrl ? { status: "locked" } : { status: "unconfigured" },
  )
  /** The derived key, and the salt epoch it came from. */
  let key: { sk: Uint8Array; salt: AuthSalt } | undefined
  const unsigned = (): CardApi =>
    createCardApi({
      baseUrl: deps.apiUrl ?? "",
      account: deps.account,
      fetch: deps.fetch,
      now: deps.now,
      authKey: async () => undefined,
    })
  const signed = deps.apiUrl
    ? createCardApi({
        baseUrl: deps.apiUrl,
        account: deps.account,
        fetch: deps.fetch,
        now: deps.now,
        authKey: async () => key?.sk,
      })
    : undefined

  const need = (): CardApi => {
    if (!signed) throw new WalletError("card.unavailable", "no card api")
    return signed
  }

  async function derive(): Promise<void> {
    const msk = await deps.secretKey()
    if (!msk) throw new WalletError("account.locked")
    const salt = await unsigned().salt()
    key = { sk: deriveCardAuthKey(msk, salt.salt), salt }
  }

  const query = deps.query
  const config = query<[], CardConfig>("card.config", {
    load: () => need().config(),
    stale: 5 * 60_000,
  })()
  const application = query<[], CardApplication>("card.application", {
    load: () => need().application(),
    poll: CARD_POLL_MS.application,
    final: (a) => a.status === "issued" || a.status === "declined",
  })()
  const cards = query<[], readonly CardRow[]>("card.cards", {
    load: () => need().cards(),
    poll: CARD_POLL_MS.cards,
  })()
  const vaults = query<[], readonly FoundVault<CardVault>[]>("card.vaults", {
    load: (signal) =>
      discoverVaults(
        {
          at: async (index) => {
            const { address } = await deps.chain.vaultAt(index)
            return { address, vault: { index, address } }
          },
          exists: (address, s) => deps.chain.exists(address, s),
        },
        { signal },
      ),
    stale: 60_000,
  })()
  const summary = query<[string], VaultSummary>("card.summary", {
    load: (vault) => need().summary(vault),
    poll: CARD_POLL_MS.summary,
  })
  const transactions = query<[string], readonly CardTransaction[]>("card.transactions", {
    load: (vault) => need().transactions(vault),
    poll: CARD_POLL_MS.transactions,
  })
  const shortfalls = query<[string], readonly Shortfall[]>("card.shortfalls", {
    load: (vault) => need().shortfalls(vault),
    stale: 0,
  })

  return {
    auth: auth.readonly,
    api: need,
    config,
    application,
    cards,
    vaults,
    summary,
    transactions,
    shortfalls,
    async start() {
      if (!signed) return auth.get()
      await derive()
      try {
        await signed.config()
        // /config answers any caller. A signed call tells whether the Card System knows this card auth key, so a
        // new account sees the bind step (found by the run c6 preview smoke test).
        await signed.application()
        auth.set({ status: "ready" })
      } catch (e) {
        if (!(e instanceof WalletError && e.code === "card.unbound")) throw e
        auth.set({ status: "unbound" })
      }
      return auth.get()
    },
    async bind(signal) {
      need()
      if (!key) await derive()
      const { sk, salt } = key!
      const passkey = await deps.passkey()
      if (!passkey) throw new WalletError("passkey.noWallet")
      // The Card System binds the salt as the UTF-8 of its hex text, and the epoch as an 8-byte big-endian
      // nonce (zkmoney-card packages/record bindDigest). The bytes must match, or the bind fails.
      const nonce = new Uint8Array(8)
      new DataView(nonce.buffer).setBigUint64(0, BigInt(salt.epoch))
      const authPubKey = cardAuthPublicKey(sk)
      const challenge = bindDigest({
        account: deps.account(),
        authPubKey,
        serverSalt: new TextEncoder().encode(bytesToHex(salt.salt)),
        nonce,
      })
      const [{ x, y }, assertion] = await Promise.all([
        passkey.publicKey(),
        passkey.sign(challenge, signal),
      ])
      await unsigned().bind({
        account: deps.account(),
        authPubKey,
        epoch: salt.epoch,
        nonce: bytesToHex(nonce),
        passkey: {
          publicKeyX: bytesToHex(x),
          publicKeyY: bytesToHex(y),
          authenticatorData: base64url(assertion.authenticatorData),
          clientDataJSON: base64url(assertion.clientDataJSON),
          signature: base64url(assertion.signature),
        },
        accountInstance: await deps.accountInstance(),
      })
      auth.set({ status: "ready" })
    },
  }
}
