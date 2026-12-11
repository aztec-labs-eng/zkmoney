/**
 * The card flow (zk.money Card System, user functional requirements): apply, application status, issue, Vault setup,
 * fund, card home, lock, withdraw, replace, reveal and recovery. It runs each step against the User Gateway client and
 * the Vault client, and keeps the screen's state in a Store.
 *
 * One user has one Vault. Setup reuses the Vault that a setup that stopped half way left behind, and a replacement
 * card goes on the same Vault.
 */
import { WalletError, bestEffort, toFailure } from "@obsidion/core/errors"
import { memoryStore } from "@obsidion/front-core/headless"
import type {
  CardGatewayClient,
  CardTransaction,
  CardView,
  VaultEnvelope,
} from "@obsidion/front-core/headless"
import type { VaultAccess, VaultHost } from "@obsidion/sdk"
import { cardFigures, type PendingAuthorization } from "../../card/cardFigures"
import {
  cardTransition,
  type CardEvent,
  type CardHome,
  type CardState,
  type HomeAction,
  type SetupPhase,
} from "../../card/cardFlowTransition"

const UNITS_PER_CENT = 10_000_000_000_000_000n

export type CardGateway = Pick<
  CardGatewayClient,
  | "challenge"
  | "openSession"
  | "apply"
  | "applicationStatus"
  | "issue"
  | "cards"
  | "registerVault"
  | "transactions"
  | "lock"
  | "unlock"
  | "replace"
  | "revealSession"
  | "cosign"
>

/** The WebAuthn assertion of a passkey of the account over the binding digest. */
export type PasskeyAssertion = {
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

export type ApplyForm = {
  fields: Record<string, unknown>
  /** The version of the disclosures and terms that the user accepted. */
  termsVersion: string
}

export type CardFlowDeps = {
  gateway: CardGateway
  vaults: VaultHost
  oxideAccount: string
  keys: {
    /** The card auth public key (32 bytes, hex). */
    cardAuthPublicKey: string
    /** Signs a User Gateway challenge with the card auth key. */
    signChallenge(challenge: string): string
    /** The secret and salt of the Vault at `index`, from the account secret. */
    vaultSecret(index: number): { secretKey: bigint; salt: bigint }
    /** The card key that the Vault lists, from the provider's card id. */
    cardKeyOf(providerCardId: string): Promise<bigint>
  }
  /** Asks a passkey of the account to sign the binding digest. */
  bindWithPasskey(cardAuthPublicKey: string, oxideAccount: string): Promise<PasskeyAssertion>
  /** The identity proof of the application. A placeholder until the zkPassport flow lands. */
  identityProof(): Promise<unknown>
  sealEnvelope(vault: string, keys: { secretKey: bigint; salt: bigint }): Promise<VaultEnvelope>
  now(): Date
  newRequestId(): bigint
}

/** Stops an action after a notice, with no second notice. */
class Refused extends WalletError {
  constructor() {
    super("unknown", "refused")
  }
}

const messageOf = (e: unknown) => toFailure(e).detail ?? ""
const statusOf = (e: unknown) => (e as { status?: number } | undefined)?.status

/** The authorizations that the provider has not settled, as the figures count them. */
function pendingOf(transactions: CardTransaction[]): PendingAuthorization[] {
  return transactions
    .filter((t) => t.spend.status === "pending")
    .map((t) => ({ id: t.id, amount: BigInt(Math.round(t.spend.amount)) * UNITS_PER_CENT }))
}

/** The card the home screen shows: the newest one that is not cancelled. */
function currentCard(cards: CardView[]): CardView | undefined {
  return [...cards].reverse().find((c) => c.status !== "cancelled")
}

export function openCardFlow(deps: CardFlowDeps) {
  const state = memoryStore<CardState>({ step: "loading" })
  const dispatch = (event: CardEvent) => {
    const next = cardTransition(state.get(), event)
    if (next) state.set(next)
  }
  let vaultIndex: number | undefined
  let vault: VaultAccess | undefined

  const openSession = async () => {
    const { challenge } = await deps.gateway.challenge(deps.oxideAccount)
    await deps.gateway.openSession(deps.oxideAccount, challenge, deps.keys.signChallenge(challenge))
  }

  /** Scans the Vault indexes 0, 1, 2, ... until one is not deployed (recovery). */
  const scan = async (): Promise<number[]> => {
    const found: number[] = []
    for (let index = 0; ; index++) {
      const { secretKey, salt } = deps.keys.vaultSecret(index)
      if (!(await deps.vaults.isDeployed(secretKey, salt))) return found
      found.push(index)
    }
  }

  const openAt = async (index: number) => {
    const { secretKey, salt } = deps.keys.vaultSecret(index)
    vaultIndex = index
    vault = await deps.vaults.open(secretKey, salt)
    return vault
  }

  /** Opens the Vault of a card: the scanned Vault with the card's address, else the newest one. */
  const vaultOf = async (card: CardView): Promise<VaultAccess | undefined> => {
    if (vault && (!card.vault || vault.address === card.vault)) return vault
    const indexes = await scan()
    for (const index of indexes) {
      const opened = await openAt(index)
      if (!card.vault || opened.address.toLowerCase() === card.vault.toLowerCase()) return opened
    }
    return undefined
  }

  const register = async (card: CardView, access: VaultAccess) => {
    const keys = deps.keys.vaultSecret(vaultIndex ?? 0)
    const envelope = await deps.sealEnvelope(access.address, keys)
    await deps.gateway.registerVault(card.cardId, access.address, envelope, true)
  }

  const cardKey = (card: CardView) => {
    if (!card.providerCardId) throw new WalletError("unknown", "The card has no provider id yet")
    return deps.keys.cardKeyOf(card.providerCardId)
  }

  /** Sets up the Vault of a new card: find or deploy it, list the card, register the keys. */
  async function setup(card: CardView) {
    const phase = (p: SetupPhase) => dispatch({ type: "setup", phase: p })
    phase("find")
    let access = card.vault ? await vaultOf(card) : undefined
    if (!access) {
      // A setup that stopped after the deploy left a Vault with no card: use it again.
      const indexes = await scan()
      const last = indexes.at(-1)
      if (last !== undefined && !card.vault) access = await openAt(last)
      else {
        phase("deploy")
        const index = indexes.length
        const { secretKey, salt } = deps.keys.vaultSecret(index)
        await deps.vaults.deploy(secretKey, salt)
        access = await openAt(index)
      }
    }
    phase("add-card")
    const key = await cardKey(card)
    const listed = await access.cards()
    if (!listed.some((c) => c.card === key)) await access.addCard(listed.length, key)
    phase("register")
    await register(card, access)
  }

  async function loadHome(): Promise<void> {
    const cards = await deps.gateway.cards()
    const card = currentCard(cards)
    if (!card) return void dispatch({ type: "application", status: "approved" })
    if (card.status === "issuing" || !card.vault) {
      dispatch({ type: "issuing" })
      const issued = card.status === "issuing" ? await deps.gateway.issue() : card
      await setup(issued)
      return loadHome()
    }
    const access = await vaultOf(card)
    if (!access)
      throw new WalletError(
        "unknown",
        "This account has no Vault for the card. Run recovery on a device with the account.",
      )
    // The Vault Manager lost the keys: register again, with no user step.
    if (!card.keysLoaded) await register(card, access)
    const [transactions, balances, amounts, policy, pendingCents] = await Promise.all([
      deps.gateway.transactions(),
      access.balances(),
      access.amounts(),
      access.newestPolicy(),
      access.pendingWithdrawals(),
    ])
    const home: CardHome = {
      card,
      figures: cardFigures(
        {
          finalAvailable: balances.final,
          latestAvailable: balances.latest,
          cardCredit: amounts.cardCredit * UNITS_PER_CENT,
          pendingWithdrawal: pendingCents * UNITS_PER_CENT,
        },
        pendingOf(transactions),
      ),
      locked: card.locks.length > 0 || policy.locked,
      pendingTransactions: transactions.filter((t) => t.spend.status === "pending"),
      settledTransactions: transactions.filter((t) => t.spend.status !== "pending"),
      pendingWithdrawalCents: pendingCents,
      earlierCards: cards.filter((c) => c.cardId !== card.cardId),
    }
    dispatch({ type: "home", home })
  }

  const guarded = async (during: string, work: () => Promise<void>) => {
    try {
      await work()
    } catch (e) {
      dispatch({ type: "failed", during, message: messageOf(e) })
    }
  }

  /** Runs a home action. A failure shows as a notice, and the home screen reloads either way. */
  const act = async (action: HomeAction, work: () => Promise<void>) => {
    dispatch({ type: "busy", action })
    try {
      await work()
    } catch (e) {
      if (e instanceof Refused) return
      await bestEffort("unknown", loadHome())
      dispatch({ type: "notice", notice: { code: "action-failed", action, message: messageOf(e) } })
      return
    }
    await loadHome()
  }

  const home = () => {
    const s = state.get()
    if (s.step !== "home") throw new WalletError("unknown", "The card home is not open")
    return s.home
  }
  const access = async () => {
    const found = vault ?? (await vaultOf(home().card))
    if (!found) throw new WalletError("unknown", "The Vault is not open")
    return found
  }

  async function loadHomeOrStatus() {
    const status = await deps.gateway.applicationStatus()
    if (status !== "approved") return void dispatch({ type: "application", status })
    await loadHome()
  }

  return {
    state: state.readonly,

    /** Opens a session and loads the screen's first state. */
    start: () =>
      guarded("start", async () => {
        try {
          await openSession()
        } catch (e) {
          if (statusOf(e) === 404) return void dispatch({ type: "needs-application" })
          throw e
        }
        const status = await deps.gateway.applicationStatus()
        if (status !== "approved") return void dispatch({ type: "application", status })
        await loadHome()
      }),

    /** Applies: the passkey approves the card auth key, then the application goes out with the identity proof. */
    apply: (form: ApplyForm) =>
      guarded("apply", async () => {
        dispatch({ type: "submit" })
        try {
          const cardAuthPubkey = deps.keys.cardAuthPublicKey
          const passkey = await deps.bindWithPasskey(cardAuthPubkey, deps.oxideAccount)
          const { challenge } = await deps.gateway.challenge(deps.oxideAccount)
          await deps.gateway.apply({
            oxideAccount: deps.oxideAccount,
            cardAuthPubkey,
            passkey,
            challenge,
            challengeSignature: deps.keys.signChallenge(challenge),
            identityProof: await deps.identityProof(),
            fields: form.fields,
            termsVersion: form.termsVersion,
            acceptedTermsAt: deps.now().toISOString(),
          })
        } catch (e) {
          return void dispatch({ type: "submit-failed", message: messageOf(e) })
        }
        await openSession()
        const status = await deps.gateway.applicationStatus()
        dispatch({ type: "application", status })
        if (status === "approved") await loadHome()
      }),

    /** Reads the application status again, and issues the card once it is approved. */
    refresh: () => guarded("refresh", loadHomeOrStatus),

    /** Issues the card of an approved application, sets up its Vault and opens the home screen. */
    issueCard: () =>
      guarded("issue", async () => {
        dispatch({ type: "issuing" })
        await setup(await deps.gateway.issue())
        await loadHome()
      }),

    /** Runs the setup again after a failure. */
    retry: () =>
      guarded("retry", async () => {
        await openSession()
        await loadHomeOrStatus()
      }),

    /** Finds the Vault indexes of the account (recovery) and returns them. */
    recover: scan,

    fund: (cents: bigint) =>
      act("fund", async () => {
        await (await access()).fund(cents)
      }),

    /** A co-signed withdrawal. A refusal shows the most the Card System allows. */
    withdraw: (cents: bigint) =>
      act("withdraw", async () => {
        const vaultAccess = await access()
        const answer = await deps.gateway.cosign(vaultAccess.address, cents * UNITS_PER_CENT)
        if (!answer.ok) {
          dispatch({
            type: "notice",
            notice: {
              code: "withdraw-refused",
              maxCents: BigInt(answer.maxAmount) / UNITS_PER_CENT,
              reason: answer.reason,
            },
          })
          throw new Refused()
        }
        await vaultAccess.withdrawCosigned({
          amountCents: cents,
          nonce: BigInt(answer.nonce),
          expiry: BigInt(answer.expiry),
          signature: answer.signature,
          cosigner: await deps.vaults.cosignerEntry(),
        })
      }),

    /** An independent withdrawal request. It needs no Card System service and pays after 42 days. */
    requestWithdrawal: (cents: bigint) =>
      act("request-withdrawal", async () => {
        await (await access()).requestWithdrawal(deps.newRequestId(), cents)
      }),

    /** The provider lock stops authorizations at once. The on-chain lock follows as a new policy version. */
    lock: () =>
      act("lock", async () => {
        await deps.gateway.lock(home().card.cardId)
        await (await access()).setLock(true)
      }),

    unlock: () =>
      act("unlock", async () => {
        const answer = await deps.gateway.unlock(home().card.cardId)
        if (answer.locked) {
          dispatch({
            type: "notice",
            notice: { code: "unlock-refused", reason: answer.reason ?? "locked" },
          })
          throw new Refused()
        }
        await (await access()).setLock(false)
      }),

    /** Replaces the card and lists the new card on the same Vault. */
    replace: () =>
      act("replace", async () => {
        const next = await deps.gateway.replace(home().card.cardId)
        const vaultAccess = await access()
        const key = await cardKey(next)
        const listed = await vaultAccess.cards()
        if (!listed.some((c) => c.card === key)) await vaultAccess.addCard(listed.length, key)
        await register(next, vaultAccess)
      }),

    /** Starts a card details reveal. The caller passes the session id of the provider's secrets session. */
    reveal: (sessionId: string) =>
      act("reveal", async () => {
        await deps.gateway.revealSession(home().card.cardId, sessionId)
        dispatch({ type: "notice", notice: { code: "reveal-started" } })
        throw new Refused()
      }),
  }
}

export type CardFlow = ReturnType<typeof openCardFlow>
