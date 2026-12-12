/**
 * The wallet's HTTP clients of the Card API and the Co-signer. Both take the session token the Card API gives for a
 * recovery-key signature.
 */
import { cardRequest, type CardHttpDeps } from "./cardHttp"
import type {
  ApplicationRequest,
  ApplicationView,
  CardCoSignRequest,
  CardCoSignature,
  CardDetailsKey,
  CardDetailsRequest,
  CardDetailsResponse,
  CardView,
  CosignerKey,
  HistoryResponse,
  LockResult,
  ReplaceResult,
  SessionChallenge,
  SessionRequest,
  SessionResponse,
  VaultView,
  WithdrawalQuote,
  WithdrawalRequest,
} from "./cardTypes"

export class CardApiClient {
  constructor(private readonly deps: CardHttpDeps) {}

  challenge(): Promise<SessionChallenge> {
    return cardRequest(this.deps, "POST", "/session/challenge", {})
  }

  openSession(request: SessionRequest): Promise<SessionResponse> {
    return cardRequest(this.deps, "POST", "/session", request)
  }

  /** Submits the application. A repeat returns the first result (idempotent). */
  apply(request: ApplicationRequest): Promise<ApplicationView> {
    return cardRequest(this.deps, "POST", "/applications", request)
  }

  /** The application, or undefined when the user has none (`404 no_application`). */
  async application(): Promise<ApplicationView | undefined> {
    try {
      return await cardRequest<ApplicationView>(this.deps, "GET", "/applications/me")
    } catch (error) {
      if ((error as { code?: string }).code === "no_application") return undefined
      throw error
    }
  }

  /** Issues the card of an approved application. */
  issueCard(): Promise<CardView> {
    return cardRequest(this.deps, "POST", "/cards/issue", {})
  }

  async cards(): Promise<CardView[]> {
    return (await cardRequest<{ cards: CardView[] }>(this.deps, "GET", "/cards")).cards
  }

  lock(cardId: string): Promise<LockResult> {
    return cardRequest(this.deps, "POST", `/cards/${encodeURIComponent(cardId)}/lock`, {})
  }

  unlock(cardId: string): Promise<LockResult> {
    return cardRequest(this.deps, "POST", `/cards/${encodeURIComponent(cardId)}/unlock`, {})
  }

  /** Issues a new card and cancels the old one at the provider. The wallet then sends `end_card` and `add_card`. */
  replace(cardId: string): Promise<ReplaceResult> {
    return cardRequest(this.deps, "POST", `/cards/${encodeURIComponent(cardId)}/replace`, {})
  }

  detailsKey(): Promise<CardDetailsKey> {
    return cardRequest(this.deps, "GET", "/cards/details-key")
  }

  details(cardId: string, request: CardDetailsRequest): Promise<CardDetailsResponse> {
    return cardRequest(this.deps, "POST", `/cards/${encodeURIComponent(cardId)}/details`, request)
  }

  history(): Promise<HistoryResponse> {
    return cardRequest(this.deps, "GET", "/history")
  }

  vault(): Promise<VaultView> {
    return cardRequest(this.deps, "GET", "/vault")
  }
}

export class CosignerClient {
  constructor(private readonly deps: CardHttpDeps) {}

  /** The Co-signer's public key. The Vault takes it by hash, so the wallet passes the key with each signature. */
  key(): Promise<CosignerKey> {
    return cardRequest(this.deps, "GET", "/key")
  }

  /** Reserves `amount` against the Vault's funds and signs a fast withdrawal. */
  withdrawal(request: WithdrawalRequest): Promise<WithdrawalQuote> {
    return cardRequest(this.deps, "POST", "/withdrawals", request)
  }

  addCard(request: CardCoSignRequest): Promise<CardCoSignature> {
    return cardRequest(this.deps, "POST", "/cards/add", request)
  }

  endCard(request: CardCoSignRequest): Promise<CardCoSignature> {
    return cardRequest(this.deps, "POST", "/cards/end", request)
  }
}
