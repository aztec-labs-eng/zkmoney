/**
 * The card tab's flows. It owns the screen's state and runs each flow in order: derive the keys from
 * the account secret, call the Card API with the card auth key, and send Vault calls through
 * `CardVaultClient`. Every flow ends with a refresh from the Card API, so the screen shows what the
 * Card System holds. Nothing here fakes the chain, a Vault or a balance.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { ReadonlyStore, Store } from "@obsidion/front-core"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils"
import { secp256k1 } from "@noble/curves/secp256k1"
import { toFailure, WalletError, type Failure } from "@obsidion/core/errors"
import {
  refusedStatus,
  type ApplicationView,
  type CardApi,
  type CardView,
  type VaultView,
} from "./cardApi"
import { createSecretsSession, type CardSecrets } from "./cardSecrets"
import {
  screenState,
  type CardScreenState,
  type CardSnapshot,
  type PendingChange,
} from "./cardState"
import { deriveVaultSecrets, type CardAuthKey, type VaultSecrets } from "./derivations"
import { parseUsd } from "./money"
import type { CardVaultClient } from "./vaultClient"

/** The most Vault indexes `recover` scans: a person rarely holds more than one. */
export const MAX_RECOVERY_SCAN = 8

export interface CardControllerDeps {
  /** The account secret, from the unlocked session. */
  msk(): Promise<Fr>
  /** The L2 address of the account; the Vault's controller. */
  accountAddress: string
  createApi(key: CardAuthKey): CardApi
  vault: CardVaultClient
  /** Produces the identity proof bound to the application hash. */
  identityProof(applicationHash: string): Promise<string>
  /** The provider's public key for the encrypted card-details session. */
  providerPublicKey(): string
  /** The default caps of a new Vault, base units. */
  defaultCaps: { perTxn: bigint; perDay: bigint }
  /** Seconds. Use the L2 clock where the chain is local. */
  now(): number
  /** A fresh random field. */
  randomField(): Fr
}

export interface CardViewState {
  status: "loading" | "ready" | "failed"
  busy?: string | undefined
  error?: Failure | undefined
  screen: CardScreenState
  snapshot?: CardSnapshot
  /** Card number, expiry and CVV while the user shows them. */
  details?: CardSecrets | undefined
  vaultIndex: number
}

const EMPTY_APPLICATION: ApplicationView = { status: "none" }

export interface CardController {
  readonly state: ReadonlyStore<CardViewState>
  load(): Promise<void>
  apply(country: string): Promise<void>
  issueCard(): Promise<void>
  registerCard(): Promise<void>
  fund(amountUsd: string): Promise<void>
  withdraw(amountUsd: string): Promise<void>
  requestExit(amountUsd: string): Promise<void>
  completeExit(): Promise<void>
  setCaps(perTxnUsd: string, perDayUsd: string): Promise<void>
  setLocked(locked: boolean): Promise<void>
  replaceCard(): Promise<void>
  showDetails(): Promise<void>
  hideDetails(): void
  refresh(): Promise<void>
}

export const INITIAL_CARD_STATE: CardViewState = {
  status: "loading",
  screen: { kind: "apply" },
  vaultIndex: 0,
}

/** `store` is the screen's state: front-core's `memoryStore(INITIAL_CARD_STATE)` in the page. */
export function createCardController(
  deps: CardControllerDeps,
  store: Store<CardViewState>,
): CardController {
  const set = (patch: Partial<CardViewState>) => store.set({ ...store.get(), ...patch })

  let secrets: VaultSecrets | undefined
  let api: CardApi | undefined
  let pending: PendingChange[] = []
  let vaultAddress: string | undefined

  async function open(index: number) {
    secrets = await deriveVaultSecrets(await deps.msk(), index)
    api = deps.createApi(secrets.authKey)
    set({ vaultIndex: index })
  }
  const need = () => {
    if (!secrets || !api) throw new WalletError("card.notReady", "The card tab is not loaded")
    return { secrets, api }
  }

  /** Runs one flow with a busy label; a failure shows as the screen's error and does not rethrow. */
  async function run(label: string, flow: () => Promise<void>): Promise<void> {
    set({ busy: label, error: undefined })
    try {
      await flow()
    } catch (err) {
      set({ error: toFailure(err, "card.notReady") })
    } finally {
      set({ busy: undefined })
    }
  }

  async function readSnapshot(): Promise<CardSnapshot> {
    const { api } = need()
    let vault: VaultView | undefined
    try {
      vault = await api.vault()
    } catch (err) {
      // An unregistered auth key is the first-run state, not a failure.
      if (![401, 403, 404].includes(refusedStatus(err))) throw err
      return {
        registered: false,
        application: EMPTY_APPLICATION,
        cards: [],
        transactions: [],
        withdrawals: [],
        pending,
        now: deps.now(),
      }
    }
    vaultAddress = vault.vault
    const [application, cards, transactions, withdrawals] = await Promise.all([
      api.applications.me(),
      api.cards.list(),
      api.transactions(),
      api.withdrawals.list(),
    ])
    const now = deps.now()
    pending = pending.filter((p) => p.kind === "exit" || p.effectiveAt > now - 1)
    return {
      registered: true,
      application,
      cards: cards.cards,
      vault,
      transactions: transactions.transactions,
      withdrawals: withdrawals.withdrawals,
      pending,
      now,
    }
  }

  async function refresh() {
    const snapshot = await readSnapshot()
    set({ status: "ready", snapshot, screen: screenState(snapshot) })
  }

  const cardOf = (): CardView => {
    const card = store.get().screen
    if (card.kind !== "card" && card.kind !== "setup")
      throw new WalletError("card.notReady", "No card yet")
    const cards = store.get().snapshot?.cards ?? []
    const found = card.kind === "card" ? card.card : cards.find((c) => c.id === card.cardId)
    if (!found) throw new WalletError("card.notReady", "No card yet")
    return found
  }

  const amountOf = (text: string): bigint => {
    const units = parseUsd(text)
    if (units === undefined) throw new WalletError("card.badAmount")
    return units
  }

  return {
    state: store.readonly,
    async load() {
      try {
        // Recovery: the Vault index with a registered auth key is found from the account secret
        // alone. The scan stops at the first index the Card API does not know.
        let found = 0
        for (let i = 0; i < MAX_RECOVERY_SCAN; i++) {
          await open(i)
          try {
            await need().api.vault()
            found = i
          } catch (err) {
            if (![401, 403, 404].includes(refusedStatus(err))) throw err
            break
          }
        }
        await open(found)
        await refresh()
      } catch (err) {
        set({ status: "failed", error: toFailure(err, "card.unreachable") })
      }
    },
    refresh: () => run("refresh", refresh),

    apply: (country) =>
      run("apply", async () => {
        const { secrets, api } = need()
        const snapshot = store.get().snapshot
        if (!snapshot?.registered) {
          const deployed = await deps.vault.deploy(secrets, deps.defaultCaps)
          vaultAddress = deployed.address
          await api.register({
            vault: deployed.address,
            vaultSecretKey: secrets.vaultSecret.toString(),
            accountAddress: deps.accountAddress,
          })
        }
        const text = JSON.stringify({ country, account: deps.accountAddress, vault: vaultAddress })
        const applicationHash = bytesToHex(sha256(utf8ToBytes(text)))
        const signature = secp256k1.sign(applicationHash, secrets.authKey.privateKey, {
          lowS: true,
        })
        await api.applications.submit({
          signedApplication: bytesToHex(signature.toCompactRawBytes()),
          applicationHash,
          passportProof: await deps.identityProof(applicationHash),
        })
        await refresh()
      }),

    issueCard: () =>
      run("issue", async () => {
        await need().api.cards.issue()
        await refresh()
      }),

    registerCard: () =>
      run("register-card", async () => {
        const card = cardOf()
        await deps.vault.requestCard(card.vault, card.cardHash)
        await refresh()
      }),

    fund: (amountUsd) =>
      run("fund", async () => {
        const vault = need() && vaultAddress
        if (!vault) throw new WalletError("card.notReady", "No Vault yet")
        await deps.vault.fund(vault, amountOf(amountUsd))
        await refresh()
      }),

    withdraw: (amountUsd) =>
      run("withdraw", async () => {
        const { api } = need()
        const vault = vaultAddress
        if (!vault) throw new WalletError("card.notReady", "No Vault yet")
        const amount = amountOf(amountUsd)
        const nonce = deps.randomField()
        await deps.vault.requestWithdrawal(vault, amount, nonce)
        await api.withdrawals.create({ requestId: nonce.toString(), amount: amount.toString() })
        await refresh()
      }),

    requestExit: (amountUsd) =>
      run("exit", async () => {
        const vault = need() && vaultAddress
        if (!vault) throw new WalletError("card.notReady", "No Vault yet")
        const amount = amountOf(amountUsd)
        const exitIndex =
          (store.get().snapshot?.vault?.exits?.length ?? 0) +
          pending.filter((p) => p.kind === "exit").length
        const sent = await deps.vault.requestExit(vault, amount)
        pending = [...pending, { kind: "exit", effectiveAt: sent.payoutAt, amount, exitIndex }]
        await refresh()
      }),

    completeExit: () =>
      run("complete-exit", async () => {
        const exit = pending.find((p) => p.kind === "exit")
        const vault = vaultAddress
        if (!exit || !vault || exit.exitIndex === undefined)
          throw new WalletError("card.notReady", "No exit to complete")
        if (deps.now() < exit.effectiveAt) {
          throw new WalletError("card.tooEarly")
        }
        await deps.vault.completeExit(vault, exit.exitIndex, exit.amount ?? 0n)
        pending = pending.filter((p) => p !== exit)
        await refresh()
      }),

    setCaps: (perTxnUsd, perDayUsd) =>
      run("caps", async () => {
        const vault = need() && vaultAddress
        if (!vault) throw new WalletError("card.notReady", "No Vault yet")
        const sent = await deps.vault.setCaps(vault, {
          perTxn: amountOf(perTxnUsd),
          perDay: amountOf(perDayUsd),
        })
        pending = [...pending, { kind: "caps", effectiveAt: sent.effectiveAt }]
        await refresh()
      }),

    setLocked: (locked) =>
      run(locked ? "lock" : "unlock", async () => {
        const { api } = need()
        const card = cardOf()
        await (locked ? api.cards.lock(card.id) : api.cards.unlock(card.id))
        await refresh()
      }),

    replaceCard: () =>
      run("replace", async () => {
        const { api } = need()
        const replaced = await api.cards.replace(cardOf().id)
        // The new card joins the same Vault through a co-signed request.
        if (vaultAddress) await deps.vault.requestCard(vaultAddress, replaced.cardHash)
        set({ details: undefined })
        await refresh()
      }),

    showDetails: () =>
      run("details", async () => {
        const { api } = need()
        const session = await createSecretsSession(deps.providerPublicKey())
        const reply = await api.cards.secrets(cardOf().id, session.sessionId)
        set({ details: await session.open(reply) })
      }),
    hideDetails: () => set({ details: undefined }),
  }
}
