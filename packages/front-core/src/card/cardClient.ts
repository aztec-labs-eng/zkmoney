/**
 * The wallet's client of the settlement-approach Card System. It joins the Card System's HTTP API
 * to the Card Vault on chain, through two ports a caller provides: the `CardChain` (the Vault and
 * the PXE, built over `@obsidion/sdk/card`) and `fetch`. A test passes fakes for both.
 *
 * Amounts are cents of the token's dollar (`bigint`). The chain port converts to base units.
 */
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils"
import {
  CardApiError,
  createCardApi,
  type ApplyBody,
  type CardApi,
  type CardRow,
  type DeclineRow,
  type RequestSigner,
  type TransactionRow,
  type WithdrawalChunkWire,
} from "./cardApi"
import { effectiveCaps, splitExit, unitsOf, centsOf, type CapsView } from "./cardMath"

/** The Vault's state as the chain port reads it with the Vault's own keys. Base units and seconds. */
export interface VaultChainState {
  tokensUnits: bigint
  creditUnits: bigint
  controller: string
  pendingController: string
  controllerApplyAt: bigint
  card: string
  perTxnUnits: bigint
  perDayUnits: bigint
  pendingPerTxnUnits: bigint
  pendingPerDayUnits: bigint
  capsApplyAt: bigint
  exitUnits: bigint
  exitApplyAt: bigint
}

/** One Vault of the account, derived from its master secret at `index`. */
export interface VaultHandle {
  index: number
  address: string
  /** The account that deploys the Vault and controls it. */
  account: string
  /** The body of `POST /v1/vaults`. */
  registration(): unknown
  /** Signs a Card System request with the Vault's API key. */
  sign: RequestSigner
  /** The salt of a card's commitment, derived from the master secret. A hex field. */
  cardSalt(cardId: string): string
  /** The commitment of a card that `set_card` stores. A hex field. */
  commitment(cardId: string, salt: string): Promise<string>
}

/** One signed chunk of a fast withdrawal, in base units. */
export interface WithdrawChunk {
  amountUnits: bigint
  nonce: string
  expiry: bigint
  signature: string[]
}

export interface CardChain {
  /** Base units in one cent of the token. */
  readonly unitsPerCent: bigint
  /** The chain's latest block time in unix seconds. A delay on chain counts in this time, not the clock's. */
  chainNow(): Promise<bigint>
  /** The most one token transfer moves, in base units. */
  maxNoteUnits(): Promise<bigint>
  /** How many program versions the wallet knows, current first. A Vault deployed under an older one is found too. */
  readonly versions: number
  /**
   * Derives the Vault at `index` under program `version` (0 is the current one): keys and address,
   * no chain read. The deployment is universal, so the account is not in the address.
   */
  vaultAt(index: number, version?: number): Promise<VaultHandle>
  isDeployed(vault: VaultHandle): Promise<boolean>
  /** Gives the PXE the Vault's keys, so it can read and spend the Vault's notes. */
  registerLocally(vault: VaultHandle): Promise<void>
  deploy(vault: VaultHandle): Promise<void>
  readState(vault: VaultHandle): Promise<VaultChainState>
  fund(vault: VaultHandle, units: bigint): Promise<void>
  setCard(vault: VaultHandle, commitment: string): Promise<void>
  requestCaps(vault: VaultHandle, perTxnUnits: bigint, perDayUnits: bigint): Promise<void>
  requestController(vault: VaultHandle, newController: string): Promise<void>
  requestExit(vault: VaultHandle, units: bigint): Promise<void>
  cancelExit(vault: VaultHandle): Promise<void>
  /** One `exit` call per amount. */
  exit(vault: VaultHandle, amounts: bigint[]): Promise<void>
  /** All the chunks, batched in as few transactions as the account allows. */
  withdraw(vault: VaultHandle, chunks: WithdrawChunk[]): Promise<void>
  /** Sends `recover` with the recovery key; the new controller applies after the change delay. */
  recover(vault: VaultHandle, newController: string): Promise<void>
}

/** An identity proof for an application; zkPassport in production. The screen supplies the provider. */
export interface IdentityProofProvider {
  prove(input: {
    account: string
    vault: string
    termsAcceptedAt: string
    /** The hash the Card System binds the proof to. */
    applicationHash: string
  }): Promise<unknown>
}

export type ApplicationState =
  | "none"
  | "received"
  | "waiting_vault"
  | "submitted"
  | "approved"
  | "declined"
  | "needs_info"

export interface CardSummary {
  cardId: string
  last4: string | null
  /** `issued` waits for the Vault to hold the card (`attach`); `active` can spend. */
  status: "issued" | "active" | "cancelled"
  userLocked: boolean
  providerLocked: boolean
  systemLocked: boolean
}

/** The money of the Vault in cents, with each amount that explains a held balance. */
export interface CardBalances {
  /** What card spend may use now: card credit counts at once. */
  availableCents: bigint
  /** What a fast withdrawal may take: never credit, never backing. */
  withdrawableCents: bigint
  creditCents: bigint
  /** Tokens held for card transactions that are authorized and not settled. */
  pendingCents: bigint
  /** Held for withdrawals that the Card System co-signed and the chain has not final. */
  reservedCents: bigint
  /** Owed to the program after a charge the Vault could not pay. */
  shortfallCents: bigint
  tokensCents: bigint
}

export interface CardStatus {
  vault: string
  application: ApplicationState
  applicationReason: string | undefined
  card: CardSummary | undefined
  balances: CardBalances
}

export interface CardHistory {
  transactions: {
    id: string
    cardId: string
    kind: string
    status: string
    authorizedCents: bigint
    clearedCents: bigint
    creditedCents: bigint
    at: string
    merchant: string | undefined
  }[]
  declines: { id: string; cents: bigint; reason: string; at: string }[]
}

/** The Vault's limits as the chain says them, and when a pending change applies. */
export interface CardLimits {
  caps: CapsView
  controllerPending: boolean
  /** `ready`: the exit delay is over, so `exit` can pay it out. */
  exit: { requestedCents: bigint; applyAt: bigint; ready: boolean } | undefined
}

/** The wallet refused a card call because of the Vault's own state, before it sent anything. */
export class CardStateError extends Error {
  constructor(readonly reason: "no_vault" | "amount_zero" | "exit_not_open" | "exit_delay") {
    super(`card: ${reason}`)
    this.name = "CardStateError"
  }
}

/** The Card System would not co-sign a fast withdrawal. */
export class WithdrawalRefused extends Error {
  constructor(
    readonly reason: "above_withdrawable" | "unknown_vault" | "exit_pending",
    readonly withdrawableCents: bigint | undefined,
  ) {
    super(`withdrawal refused: ${reason}`)
    this.name = "WithdrawalRefused"
  }
}

export interface CardClientDeps {
  chain: CardChain
  /** The Card System URL: `cardProgram.cardApiUrl`. */
  cardApiUrl: string
  /** The account that controls the Vault. */
  account: string
  fetch?: typeof fetch
  /** Unix seconds, from the page clock. */
  now: () => number
}

const MAX_VAULT_INDEX = 3

/** The hash the Card System binds an identity proof to. Must match `card_api.ts`. */
export function applicationHash(account: string, vault: string, termsAcceptedAt: string): string {
  return bytesToHex(sha256(utf8ToBytes(`${account}:${vault}:${termsAcceptedAt}`)))
}

const big = (v: string | null | undefined) => (v === null || v === undefined ? 0n : BigInt(v))

export class CardClient {
  private vaultHandle: VaultHandle | undefined
  private apiClient: CardApi | undefined

  constructor(private readonly deps: CardClientDeps) {}

  get vault(): VaultHandle | undefined {
    return this.vaultHandle
  }

  private require(): VaultHandle {
    if (!this.vaultHandle) throw new CardStateError("no_vault")
    return this.vaultHandle
  }

  private api(vault = this.require()): CardApi {
    if (this.apiClient) return this.apiClient
    this.apiClient = createCardApi({
      baseUrl: this.deps.cardApiUrl,
      vault: vault.address,
      sign: vault.sign,
      fetch: this.deps.fetch,
      now: this.deps.now,
    })
    return this.apiClient
  }

  /**
   * Looks for the account's Vault at index 0 up to {@link MAX_VAULT_INDEX} on chain. The same
   * master secret always derives the same Vaults, so a new device needs no Card System record.
   */
  async find(): Promise<VaultHandle | undefined> {
    const found = await this.discover()
    if (!found) return undefined
    await this.deps.chain.registerLocally(found)
    this.vaultHandle = found
    this.apiClient = undefined
    return found
  }

  /** The first Vault of this master secret on chain, over every known program version and index. A failed read throws. */
  private async discover(): Promise<VaultHandle | undefined> {
    for (let version = 0; version < Math.max(1, this.deps.chain.versions); version++) {
      for (let i = 0; i <= MAX_VAULT_INDEX; i++) {
        const candidate = await this.deps.chain.vaultAt(i, version)
        if (await this.deps.chain.isDeployed(candidate)) return candidate
      }
    }
    return undefined
  }

  /**
   * Deploys the Vault at the first index that has none, privately, from the account. The account
   * becomes its controller. Then tells the Card System about it.
   */
  async setUp(): Promise<VaultHandle> {
    const existing = this.vaultHandle ?? (await this.find())
    if (existing) {
      await this.registerWithCardSystem()
      return existing
    }
    // A Vault at index 0 was not found. Index 0 is the only one the wallet makes today.
    const vault = await this.deps.chain.vaultAt(0, 0)
    await this.deps.chain.registerLocally(vault)
    await this.deps.chain.deploy(vault)
    this.vaultHandle = vault
    this.apiClient = undefined
    await this.registerWithCardSystem()
    return vault
  }

  /** `POST /v1/vaults`: the Card System recomputes the address from the instance and the arguments. */
  async registerWithCardSystem(): Promise<void> {
    const vault = this.require()
    await this.api(vault).register(vault.registration())
  }

  async apply(identity: IdentityProofProvider, termsAcceptedAt: string): Promise<ApplicationState> {
    const vault = this.require()
    const identityProof = await identity.prove({
      account: this.deps.account,
      vault: vault.address,
      termsAcceptedAt,
      applicationHash: applicationHash(this.deps.account, vault.address, termsAcceptedAt),
    })
    const body: ApplyBody = { termsAcceptedAt, identityProof }
    const { status } = await this.api(vault).apply(body)
    return status as ApplicationState
  }

  async status(): Promise<CardStatus> {
    const vault = this.require()
    // A Vault that was deployed but never registered (the page closed in between) gets a 401 on every
    // signed route. Registration is idempotent, so resume it and ask again.
    const me = await this.api(vault)
      .me()
      .catch(async (err: unknown) => {
        if (!(err instanceof CardApiError) || err.status !== 401) throw err
        await this.registerWithCardSystem()
        return await this.api(vault).me()
      })
    const live = me.cards.filter((c) => c.status !== "cancelled").at(-1)
    return {
      vault: vault.address,
      application: (me.application?.status as ApplicationState | undefined) ?? "none",
      applicationReason: me.application?.reason ?? undefined,
      card: live ? summarize(live) : undefined,
      balances: {
        availableCents: big(me.view.spendable),
        withdrawableCents: big(me.view.withdrawable),
        creditCents: big(me.view.credit),
        pendingCents: big(me.view.backing),
        reservedCents: big(me.view.reserve),
        shortfallCents: big(me.view.shortfall),
        tokensCents: big(me.view.tokens),
      },
    }
  }

  async history(): Promise<CardHistory> {
    const { transactions, declines } = await this.api().transactions()
    return {
      transactions: transactions.map((t: TransactionRow) => ({
        id: t.txn_id,
        cardId: t.card_id,
        kind: t.kind,
        status: t.status,
        authorizedCents: big(t.authorized),
        clearedCents: big(t.cleared),
        creditedCents: big(t.credited),
        at: t.auth_time,
        merchant: t.merchant ?? undefined,
      })),
      declines: declines.map((d: DeclineRow) => ({
        id: d.txn_id,
        cents: big(d.cents),
        reason: d.reason,
        at: d.decided_at,
      })),
    }
  }

  /**
   * Stores the issued card's commitment in the Vault (`set_card`), then tells the Card System,
   * which checks the commitment in the Vault before it activates the card.
   */
  async attachCard(cardId: string): Promise<void> {
    const vault = this.require()
    const salt = vault.cardSalt(cardId)
    await this.deps.chain.setCard(vault, await vault.commitment(cardId, salt))
    await this.api(vault).attach({ cardId, salt })
  }

  lock() {
    return this.api().lock()
  }
  unlock() {
    return this.api().unlock()
  }
  replace() {
    return this.api().replace()
  }
  dispute(txnId: string) {
    return this.api().dispute(txnId)
  }
  /** The provider-encrypted card data for a session of the card's secure display. */
  secrets(sessionId: string) {
    return this.api().secrets(sessionId)
  }

  /** A plain token transfer from the account to the Vault address. */
  async fund(cents: bigint): Promise<void> {
    const vault = this.require()
    if (cents <= 0n) throw new CardStateError("amount_zero")
    await this.deps.chain.fund(vault, unitsOf(cents, this.deps.chain.unitsPerCent))
  }

  /**
   * A fast withdrawal. The Card System checks its ledger and co-signs one chunk per transfer
   * cap. The wallet then sends every chunk as `vault.withdraw(...)`, batched.
   */
  async withdrawFast(cents: bigint): Promise<void> {
    const vault = this.require()
    const res = await this.api(vault).withdrawal(cents)
    if (!res.ok) {
      throw new WithdrawalRefused(
        res.reason,
        res.withdrawableCents === undefined ? undefined : BigInt(res.withdrawableCents),
      )
    }
    if (res.chunks.length === 0) throw new CardApiError(200, "no_chunks")
    await this.deps.chain.withdraw(vault, res.chunks.map(toChunk))
  }

  /** The Vault's limits and any pending change, from the chain: no Card System call. */
  async limits(): Promise<CardLimits> {
    const vault = this.require()
    const s = await this.deps.chain.readState(vault)
    const now = await this.deps.chain.chainNow()
    const per = this.deps.chain.unitsPerCent
    return {
      caps: effectiveCaps(s, now, per),
      controllerPending: s.pendingController !== "0x" + "0".repeat(64) && s.controllerApplyAt > 0n,
      exit:
        s.exitApplyAt === 0n
          ? undefined
          : {
              requestedCents: centsOf(s.exitUnits, per),
              applyAt: s.exitApplyAt,
              ready: now >= s.exitApplyAt,
            },
    }
  }

  /** The Vault's token balance on chain, in cents: what an independent withdrawal can take. */
  async chainBalanceCents(): Promise<bigint> {
    const s = await this.deps.chain.readState(this.require())
    return centsOf(s.tokensUnits, this.deps.chain.unitsPerCent)
  }

  requestCaps(perTxnCents: bigint, perDayCents: bigint) {
    const per = this.deps.chain.unitsPerCent
    return this.deps.chain.requestCaps(
      this.require(),
      unitsOf(perTxnCents, per),
      unitsOf(perDayCents, per),
    )
  }

  /** Starts an independent withdrawal. It needs no Card System call and pays out after the exit delay. */
  requestExit(cents: bigint) {
    return this.deps.chain.requestExit(this.require(), unitsOf(cents, this.deps.chain.unitsPerCent))
  }

  cancelExit() {
    return this.deps.chain.cancelExit(this.require())
  }

  /**
   * Pays out the open independent withdrawal once its delay is over: one `exit` call for each
   * chunk of at most the token's transfer cap.
   */
  async exit(): Promise<void> {
    const vault = this.require()
    const s = await this.deps.chain.readState(vault)
    if (s.exitApplyAt === 0n || s.exitUnits === 0n) throw new CardStateError("exit_not_open")
    if ((await this.deps.chain.chainNow()) < s.exitApplyAt) throw new CardStateError("exit_delay")
    await this.deps.chain.exit(vault, splitExit(s.exitUnits, await this.deps.chain.maxNoteUnits()))
  }

  /**
   * Recovery after the account changed: finds the Vault of this master secret, which a universal
   * deployment ties to no account, and names `newController` its controller with the recovery key. The
   * change applies after the Vault's change delay. The Vault is kept for the session. Gives its
   * address, or undefined where none is found.
   */
  async recoverVault(newController: string): Promise<string | undefined> {
    const found = await this.find()
    if (!found) return undefined
    await this.deps.chain.recover(found, newController)
    return found.address
  }

  requestController(newController: string) {
    return this.deps.chain.requestController(this.require(), newController)
  }

  /** Recovery: signs a controller change with the recovery key. */
  recover(newController: string) {
    return this.deps.chain.recover(this.require(), newController)
  }
}

function summarize(c: CardRow): CardSummary {
  return {
    cardId: c.card_id,
    last4: c.last4,
    status: c.status as CardSummary["status"],
    userLocked: c.user_locked,
    providerLocked: c.provider_locked,
    systemLocked: c.system_locked,
  }
}

function toChunk(c: WithdrawalChunkWire): WithdrawChunk {
  return {
    amountUnits: BigInt(c.amountUnits),
    nonce: c.nonce,
    expiry: BigInt(c.expiry),
    signature: c.signature,
  }
}
