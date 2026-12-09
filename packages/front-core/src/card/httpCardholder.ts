/**
 * The HTTP adapter of `CardholderService`, over the User-Provider Proxy client of
 * `@zkmoney-card/wallet` (the routes `/card/...`) and the waitlist. The package carries the vault
 * artifact, so it loads on the first card call, not with the page.
 *
 * Two ways name the caller. A card sandbox takes `Authorization: Sandbox <account address>`. The
 * real services take a session: the wallet signs the proxy's challenge with the account's card auth
 * key, an Ed25519 key from a seed that only the open account can derive, and sends the token as
 * `Authorization: Bearer`. The first application stores that key for the account address.
 */
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import type { CardAuthKey, ProxyCard, UserProxyClient } from "@zkmoney-card/wallet"
import { cardholderAuthorization } from "./cardholderAuthorization"
import type {
  Card,
  CardApplicationStatus,
  CardholderService,
  CardTransactionDetails,
  CardTransactionRow,
} from "./cardholderService"

/** How the card services know the caller. */
export type CardAuth = "sandbox" | "session"

/** Where the card services answer, and how they know the caller. */
export interface CardEndpoints {
  /** The origin of the User-Provider Proxy, or the dev server's mount of it. */
  cardholderApiUrl: string
  waitlistUrl: string
  auth: CardAuth
}

export interface HttpCardholderDeps {
  fetch: typeof globalThis.fetch
  /** The open account's address. Undefined: no account is open. */
  caller: () => string | undefined
  /**
   * The 32-byte seed of the open account's card auth key. The same account gives the same seed on
   * each device. A session needs it; a sandbox application sends its public key too.
   */
  cardAuthSeed?: (caller: string) => Promise<Uint8Array>
}

/**
 * The public key a sandbox application sends when the build gives no seed: the sandbox caller
 * proves nothing, so no key signs (the card repo's `SANDBOX_CARD_AUTH_KEY` of
 * `e2e/sandbox/aliases.ts`).
 */
const SANDBOX_CARD_AUTH_KEY = `0x${"11".repeat(32)}`

/** The card services' refusal codes, by the wallet's error code. Each other answer is `card.unreachable`. */
const REFUSALS: Readonly<Record<string, ErrorCode>> = {
  no_card_account: "card.noCardAccount",
  no_user: "card.noCardAccount",
  not_approved: "card.noCardAccount",
  unauthorized: "card.noCardAccount",
  application_exists: "card.applicationExists",
  card_auth_key_mismatch: "card.applicationExists",
  kyc_refused: "card.kycRefused",
  applicant_refused: "card.applicantRefused",
  applicant_exists: "card.applicantExists",
  not_allowed: "card.notAllowed",
  no_card: "card.notFound",
  card_not_found: "card.notFound",
  not_owner: "card.notFound",
  forbidden: "card.notFound",
  card_has_vault: "card.vaultTaken",
  vault_registered: "card.vaultTaken",
  no_card_note: "card.vaultsUnavailable",
  provider_failed: "card.providerFailed",
  program_funds: "card.providerFailed",
  user_not_found: "card.providerFailed",
  user_not_approved: "card.providerFailed",
}

/** A failed card call as a wallet error: a refusal by its code, and everything else as no answer. */
function cardError(error: unknown, call: string): WalletError {
  if (error instanceof WalletError) return error
  const refusal = error as { code?: unknown; status?: unknown }
  const code = typeof refusal.code === "string" ? REFUSALS[refusal.code] : undefined
  const detail = `${call}: ${String(refusal.status ?? "no answer")} ${String(refusal.code ?? "")}`
  return new WalletError(code ?? "card.unreachable", detail.trim(), { cause: error })
}

/** A row as the port carries it: the provider's `description` when it sends one. */
function described<T extends CardTransactionRow>(row: T): T {
  const { description } = row as { description?: unknown }
  return typeof description === "string" ? { ...row, description } : row
}

/** A card as the port carries it. */
const cardOf = ({ cardId, last4, status, locked }: ProxyCard): Card => ({
  cardId,
  last4,
  status,
  locked,
})

/** The proxy's application state in the wallet's terms: a finalized application has its card. */
function applicationOf(status: string): CardApplicationStatus {
  if (status === "finalized" || status === "approved") return "approved"
  if (status === "pending" || status === "declined") return status
  return "none"
}

/** No card account yet: the services know no user for the caller, or the user has no card. */
const noAccount = (error: unknown) =>
  error instanceof WalletError &&
  (error.code === "card.noCardAccount" || error.code === "card.notFound")

export function httpCardholderService(
  endpoints: CardEndpoints,
  { fetch, caller, cardAuthSeed }: HttpCardholderDeps,
): CardholderService {
  // The runtime loads the module once, and each later import gives the same module.
  const load = () => import("@zkmoney-card/wallet")
  const origin = endpoints.cardholderApiUrl

  const openCaller = () => {
    const address = caller()
    if (!address) throw new WalletError("account.locked", "no account for the card services")
    return address
  }

  // One card auth key and one session for each account this page opens.
  const keys = new Map<string, Promise<CardAuthKey>>()
  const keyOf = (address: string): Promise<CardAuthKey> => {
    let key = keys.get(address)
    if (!key) {
      if (!cardAuthSeed) throw new WalletError("invariant", "no card auth key for a session")
      key = load().then(async (card) => card.cardAuthKeyOfSeed(await cardAuthSeed(address)))
      key.catch(() => keys.delete(address))
      keys.set(address, key)
    }
    return key
  }
  type Session = { authorize(): Promise<Record<string, string>>; reset(): void }
  const sessions = new Map<string, Promise<Session>>()
  const sessionOf = (address: string): Promise<Session> => {
    let session = sessions.get(address)
    if (!session) {
      session = Promise.all([load(), keyOf(address)]).then(([card, key]) =>
        card.cardSession({ origin, fetch, address, key }),
      )
      session.catch(() => sessions.delete(address))
      sessions.set(address, session)
    }
    return session
  }

  const client = async (): Promise<UserProxyClient> => {
    const card = await load()
    const address = openCaller()
    if (endpoints.auth === "sandbox") {
      return card.userProxyClient({
        origin,
        fetch,
        authorize: async () => cardholderAuthorization(true, caller()),
      })
    }
    const session = await sessionOf(address)
    return card.userProxyClient({
      origin,
      fetch,
      authorize: () => session.authorize(),
      unauthorized: () => session.reset(),
    })
  }

  const call = async <T>(name: string, work: (api: UserProxyClient) => Promise<T>): Promise<T> => {
    try {
      return await work(await client())
    } catch (error) {
      throw cardError(error, name)
    }
  }

  const applicationStatus = async (): Promise<CardApplicationStatus> => {
    try {
      return applicationOf(
        (await call("applicationStatus", (api) => api.applicationStatus())).status,
      )
    } catch (error) {
      // A session needs a user, and the first application makes it.
      if (noAccount(error)) return "none"
      throw error
    }
  }

  return {
    isEligible: (country) => call("isEligible", (api) => api.isEligible(country)),
    async joinWaitlist(email, region) {
      try {
        const answer = await fetch(`${endpoints.waitlistUrl}/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, region }),
        })
        if (!answer.ok) throw { status: answer.status }
      } catch (error) {
        throw cardError(error, "joinWaitlist")
      }
    },
    apply: (application) =>
      call("apply", async (api) => {
        const aztecAddress = openCaller()
        const cardAuthPublicKey =
          endpoints.auth === "sandbox" && !cardAuthSeed
            ? SANDBOX_CARD_AUTH_KEY
            : (await keyOf(aztecAddress)).publicKey
        const { newIdempotencyKey } = await load()
        await api.apply({ ...application, aztecAddress, cardAuthPublicKey }, newIdempotencyKey())
      }),
    applicationStatus,
    async listCards() {
      try {
        const card = await call("listCards", (api) => api.card())
        return card ? [cardOf(card)] : []
      } catch (error) {
        if (noAccount(error)) return []
        throw error
      }
    },
    async issueCard() {
      // The read of an approved application issues the first card.
      await applicationStatus()
      // Only for the December 10 2026 demo. Rain's sandbox refuses each card request, and the services then answer
      // an approved application with no card. Name the provider, not a missing card. #85's issue call ends this.
      const card = await call("issueCard", (api) => api.card()).catch((error: unknown) => {
        const answer =
          error instanceof WalletError ? (error.cause as { code?: unknown }) : undefined
        if (answer?.code === "no_card") return undefined
        throw error
      })
      if (!card)
        throw new WalletError("card.providerFailed", "the card provider issued no card yet")
      return cardOf(card)
    },
    listTransactions: (cardId, page) =>
      call("listTransactions", async (api) => {
        const { rows, next } = await api.listTransactions(cardId, page)
        return { rows: rows.map(described), ...(next === undefined ? {} : { next }) }
      }),
    readTransaction: (_cardId, transactionId) =>
      call("readTransaction", async (api) => {
        const details: CardTransactionDetails | undefined = await api.readTransaction(transactionId)
        return details && described(details)
      }),
    lock: (cardId) => call("lock", async (api) => cardOf(await api.lock(cardId))),
    unlock: (cardId) => call("unlock", async (api) => cardOf(await api.unlock(cardId))),
    replace: (cardId) =>
      call("replace", async (api) => {
        const { newIdempotencyKey } = await load()
        return cardOf(await api.replace(cardId, newIdempotencyKey()))
      }),
    registerVault: ({ vault, cardId, sealed }) =>
      call("registerVault", async (api) => {
        try {
          await api.registerVault({ vault, cardId, ...sealed })
        } catch (error) {
          // The services keep the keys of a vault from its first registration: a later card of the
          // vault, or a retry after a lost answer, links without them.
          if (!sealed || (error as { code?: unknown }).code !== "vault_registered") throw error
          await api.registerVault({ vault, cardId })
        }
      }),
  }
}
