/**
 * The wallet's HTTP clients of the Card API and the Co-signer (`services.md` §8-9). Both take the session token
 * the Card API gives for a recovery-key signature; the Co-signer accepts the same token.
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
  HistoryResponse,
  SessionChallenge,
  SessionRequest,
  SessionResponse,
  VaultBalanceView,
  WithdrawalCoSignature,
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

  /** Submits the application. The service returns the first result for a repeat (idempotent). */
  apply(request: ApplicationRequest): Promise<ApplicationView> {
    return cardRequest(this.deps, "POST", "/applications", request)
  }

  application(): Promise<ApplicationView | undefined> {
    return cardRequest(this.deps, "GET", "/applications/me")
  }

  /** Asks the service to issue the card of an approved application. A repeat finishes an interrupted issue. */
  issueCard(): Promise<CardView> {
    return cardRequest(this.deps, "POST", "/cards/issue", {})
  }

  cards(): Promise<CardView[]> {
    return cardRequest(this.deps, "GET", "/cards")
  }

  lock(cardId: string): Promise<CardView> {
    return cardRequest(this.deps, "POST", `/cards/${encodeURIComponent(cardId)}/lock`, {})
  }

  unlock(cardId: string): Promise<CardView> {
    return cardRequest(this.deps, "POST", `/cards/${encodeURIComponent(cardId)}/unlock`, {})
  }

  /** Issues a new card and cancels the old one at the provider. The wallet then sends `end_card` and `add_card`. */
  replace(cardId: string): Promise<CardView> {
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

  vault(): Promise<VaultBalanceView> {
    return cardRequest(this.deps, "GET", "/vault")
  }
}

export class CosignerClient {
  constructor(private readonly deps: CardHttpDeps) {}

  /** Reserves `amount` against the Vault's funds and signs a fast withdrawal. */
  withdrawal(request: WithdrawalRequest): Promise<WithdrawalCoSignature> {
    return cardRequest(this.deps, "POST", "/withdrawals", request)
  }

  addCard(request: CardCoSignRequest): Promise<CardCoSignature> {
    return cardRequest(this.deps, "POST", "/cards/add", request)
  }

  endCard(request: CardCoSignRequest): Promise<CardCoSignature> {
    return cardRequest(this.deps, "POST", "/cards/end", request)
  }
}
