/**
 * The HTTP adapter of `CardholderService`, over the cardholder client of `@zkmoney-card/wallet`, the
 * vault registration of the card service and the waitlist. The package carries the vault artifact,
 * so it loads on the first card call, not with the page.
 */
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { cardholderAuthorization } from "./cardholderAuthorization"
import type {
  CardholderService,
  CardTransactionDetails,
  CardTransactionRow,
} from "./cardholderService"

/** Where the card services answer, and whether they are the local sandbox's. */
export interface CardEndpoints {
  cardholderApiUrl: string
  cardVaultsUrl: string
  waitlistUrl: string
  sandbox: boolean
}

export interface HttpCardholderDeps {
  fetch: typeof globalThis.fetch
  /** The open account's address, which the sandbox names the caller by. Undefined: no account is open. */
  caller: () => string | undefined
}

/** The card services' refusal codes, by the wallet's error code. Each other answer is `card.unreachable`. */
const REFUSALS: Readonly<Record<string, ErrorCode>> = {
  no_card_account: "card.noCardAccount",
  application_exists: "card.applicationExists",
  kyc_refused: "card.kycRefused",
  applicant_refused: "card.applicantRefused",
  applicant_exists: "card.applicantExists",
  not_allowed: "card.notAllowed",
  card_not_found: "card.notFound",
  card_has_vault: "card.vaultTaken",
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

export function httpCardholderService(
  endpoints: CardEndpoints,
  { fetch, caller }: HttpCardholderDeps,
): CardholderService {
  // The runtime loads the module once, and each later import gives the same module.
  const load = () => import("@zkmoney-card/wallet")
  const client = async () =>
    (await load()).cardholderClient({
      origin: endpoints.cardholderApiUrl,
      fetch,
      authorize: async () => cardholderAuthorization(endpoints.sandbox, caller()),
    })
  type Client = Awaited<ReturnType<typeof client>>
  const call = async <T>(name: string, work: (api: Client) => Promise<T>): Promise<T> => {
    try {
      return await work(await client())
    } catch (error) {
      throw cardError(error, name)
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
    apply: (application) => call("apply", async (api) => void (await api.apply(application))),
    applicationStatus: () => call("applicationStatus", (api) => api.applicationStatus()),
    listCards: () => call("listCards", (api) => api.listCards()),
    issueCard: () => call("issueCard", (api) => api.issueCard()),
    listTransactions: (cardId, page) =>
      call("listTransactions", async (api) => {
        const { rows, next } = await api.listTransactions(cardId, page)
        return { rows: rows.map(described), ...(next === undefined ? {} : { next }) }
      }),
    readTransaction: (cardId, transactionId) =>
      call("readTransaction", async (api) => {
        const details: CardTransactionDetails | undefined = await api.readTransaction(
          cardId,
          transactionId,
        )
        return details && described(details)
      }),
    lock: (cardId) => call("lock", (api) => api.lock(cardId)),
    unlock: (cardId) => call("unlock", (api) => api.unlock(cardId)),
    replace: (cardId) => call("replace", (api) => api.replace(cardId)),
    vaultGrant: (cardId, commitment) =>
      call("vaultGrant", (api) => api.vaultGrant(cardId, commitment)),
    async registerVault(registration, grant) {
      try {
        const { registerVault } = await load()
        return await registerVault({ origin: endpoints.cardVaultsUrl, fetch }, registration, grant)
      } catch (error) {
        throw cardError(error, "registerVault")
      }
    },
  }
}
