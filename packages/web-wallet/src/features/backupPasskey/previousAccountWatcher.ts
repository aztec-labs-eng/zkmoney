/**
 * The page's one owner of a rotated wallet's previous one-key account: it finds the account from
 * the session's record, registers it, runs the check and the move Settings → Account history asks
 * for, and publishes one state for that sheet.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Address } from "viem"
import {
  bestEffort,
  deriveBootstrapKey,
  memoryStore,
  movePreviousBalance,
  previousRootKey,
  resolveOxideIdentity,
  txOutcome,
  valueOf,
  type PreviousMoveDeps,
  type PreviousMoveResult,
} from "@obsidion/front-core"
import {
  ContractService,
  normalizePubkeyHex,
  readSpendShape,
  type AlphaAuthProvider,
  type ObsidionAccount,
  type ObsidionWallet,
  type RecoveryMetadata,
} from "@obsidion/sdk"
import { getWebOxideToken } from "../../config/classArtifacts"
import { getConfig } from "../../config/env"
import { getFeeTokenBridgeTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import { openedSession, session as current } from "../../session/session"
import { usdAtomicFloor } from "../../ui/format"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext } from "../registration/claimSponsorship"
import { loadOxideGenerations } from "../registration/oxideGenerations"
import { RAIL_REGISTERED } from "../registration/rails"
import { unlockedSessionKeys } from "../registration/registrationResume"
import { singleKeyAccount } from "../registration/sponsorAccounts"
import { getSavingsTuple } from "../savings/savingsGateway"
import { l2TokenService } from "../token/l2TokenService"
import { txAmountCap } from "../token/oxideToken"
import { sponsoredTokenService, walletOutcomeNode } from "./backupPasskeyRuntime"

/** How a move ended, or the error that ended it. */
export type PreviousMoveOutcome = PreviousMoveResult | { kind: "failed"; error: unknown }

/** A token the previous account held at the last check. */
export interface PreviousHolding {
  kind: "main" | "savings"
  /** Atomic units of Main's token, or Savings' shares. */
  amount: bigint
  /** The smallest amount worth a move. */
  dust: bigint
  /** Savings' shares priced in Main's unit; absent when no price could be read. */
  value?: bigint
}

export interface PreviousAccountState {
  /** The previous account; absent while none is found. */
  address?: string
  /** What the last complete read found, Main first; absent before one. */
  holdings?: readonly PreviousHolding[]
  /** The session signs for it: the session's key is its root key. */
  signs: boolean
  /** The last check: running, read in full, or cut short; absent before one. */
  check?: "running" | "complete" | "incomplete"
  moving: boolean
  lastResult?: PreviousMoveOutcome
  /** Spend refusals in a row, and the chunk cap the next move takes after one. */
  refusals: number
  cap?: bigint
}

const NONE: PreviousAccountState = { signs: false, moving: false, refusals: 0 }

/** The smallest amount `usdAtomicFloor`, Home's balance figure, shows as more than nothing. */
export function dustFloor(decimals: number): bigint {
  const zero = usdAtomicFloor(0n, decimals)
  let unit = 1n
  while (usdAtomicFloor(unit, decimals) === zero) unit *= 10n
  return unit
}

/** The previous account as a session found it. */
interface Previous {
  wallet: ObsidionWallet
  /** The session signer it was found under. */
  signer: AlphaAuthProvider
  record: RecoveryMetadata
  root: string
  address: AztecAddress
  signs: boolean
  registered?: Promise<ObsidionAccount>
  tokens?: Promise<HeldToken[]>
  dust: Map<string, Promise<bigint>>
}

/**
 * A token a rotated wallet's previous account can hold: Main's, and Savings' shares, which a
 * payment to one of its old Savings deposit addresses lands as.
 */
interface HeldToken {
  kind: PreviousHolding["kind"]
  l2Token: string
  /** Its portal, which caps one transfer of it. */
  portal: Address
}

/** One session signer on a wallet, and the previous account it found. */
interface Life {
  wallet: ObsidionWallet
  signer?: AlphaAuthProvider
  found: Promise<Previous | undefined>
  checking?: Promise<boolean>
  /** A stop or a new signer took over: its check publishes nothing. */
  ended?: boolean
}

type Streak = Pick<PreviousAccountState, "refusals" | "cap">

export class PreviousAccountWatcher {
  private readonly store = memoryStore(NONE)
  /** What Settings → Account history shows. */
  readonly state = this.store.readonly
  private life?: Life
  /** The streak at the last stop, so a lock doesn't undo the stop after three refusals. */
  private kept?: Streak & { address: string }
  /** The move run, held until all its work settled, across a stop and the next session. */
  private running?: Promise<PreviousMoveOutcome>
  /** The running move once its session ended: waited out, never joined or shown. */
  private stale?: Promise<PreviousMoveOutcome>
  private abortRun?: AbortController

  /** Lets go of the session: a running move stops before its next prompt. */
  stop(): void {
    this.end()
    this.life = undefined
    const { address, refusals, cap } = this.store.get()
    if (address) this.kept = { address, refusals, cap }
    this.store.set(NONE)
  }

  /**
   * The previous account once registered under the session's key, so the PXE reads its events.
   * Throws when a new session takes over meanwhile: its answer comes soon, not at the next cadence.
   */
  async registeredAddress(): Promise<string | undefined> {
    const resource = openedSession.get()?.wallet
    const wallet = resource && valueOf(resource)
    if (!wallet) return undefined
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return undefined
    await this.registered(previous)
    if (life !== this.life) throw new SessionChangedError()
    return previous.address.toString()
  }

  /**
   * The deposits the account was paid, recorded for Activity with nothing claimed or published;
   * answers whether the scan read all. A wallet with no previous account has nothing to read.
   */
  async readHistory(): Promise<boolean> {
    const resource = openedSession.get()?.wallet
    const wallet = resource && valueOf(resource)
    if (!wallet) return false
    const previous = await (await this.current(wallet)).found
    if (!previous) return true
    await this.registered(previous)
    const history = await openedSession.get()?.sipaPipeline?.historyFor(previous.address)
    return !!history?.completed
  }

  /**
   * The claims pass for the account's deposit addresses, then what it holds; answers whether both
   * read all, and publishes it as `check`. The session's running check is joined. A wallet with no
   * previous account has nothing to read.
   */
  async check(wallet: ObsidionWallet): Promise<boolean> {
    const life = await this.current(wallet)
    life.checking ??= this.checkLife(life)
    return life.checking
  }

  private checkLife(life: Life): Promise<boolean> {
    const publish = (check: PreviousAccountState["check"]) => {
      if (!life.ended) this.patch({ check })
    }
    publish("running")
    return this.checkOnce(life).then(
      (complete) => {
        life.checking = undefined
        publish(complete ? "complete" : "incomplete")
        return complete
      },
      (err: unknown) => {
        life.checking = undefined
        publish("incomplete")
        throw err
      },
    )
  }

  private async checkOnce(life: Life): Promise<boolean> {
    const { wallet } = life
    const previous = await life.found
    if (!previous) return true
    const account = await this.registered(previous)
    const claims = await openedSession
      .get()
      ?.sipaPipeline?.passFor(previous.address, (l2Token) =>
        l2TokenService(wallet, account, l2Token),
      )
    return (await this.read(life, previous, account)) && !!claims?.completed
  }

  /**
   * Moves what the previous account holds to the session's account, Main's token first. A move
   * already running is joined, so a second call never starts another; one an earlier session
   * started is waited out, then this one starts. `signal` stops it before its next prompt. After a
   * spend refusal each chunk stays under the state's `cap`.
   */
  move(opts: { signal?: AbortSignal } = {}): Promise<PreviousMoveOutcome> {
    if (this.running) {
      if (this.running !== this.stale) return this.running
      const again = () => this.move(opts)
      return this.running.then(again, again)
    }
    const controller = new AbortController()
    if (opts.signal?.aborted) controller.abort()
    opts.signal?.addEventListener("abort", () => controller.abort(), { once: true })
    const { cap } = this.state.get()
    const run: Promise<PreviousMoveOutcome> = this.runMove(this.life, cap, controller.signal)
      .catch((error: unknown) => ({ kind: "failed" as const, error }))
      .then((outcome) => {
        const stale = this.stale === run
        if (stale) this.stale = undefined
        if (this.running === run) {
          this.running = undefined
          this.abortRun = undefined
        }
        const moving = !!this.running
        this.patch(
          stale
            ? { moving }
            : { lastResult: outcome, moving, ...streak(this.state.get(), outcome) },
        )
        void this.refresh()
        return outcome
      })
    this.running = run
    this.abortRun = controller
    this.patch({ moving: true })
    return run
  }

  /** The life of the session signed in on `wallet`; a new signer starts a new one. */
  private async current(wallet: ObsidionWallet): Promise<Life> {
    const signer = (await current().auth.sessionKeys())?.authProvider
    const life = this.life
    if (life?.wallet === wallet && life.signer === signer) return life
    if (life) {
      this.end()
      if (this.state.get().check) this.patch({ check: undefined })
    }
    const next: Life = { wallet, signer, found: Promise.resolve(undefined) }
    this.life = next
    next.found = this.find(next)
    // A failed search is the caller's error; the next call searches again.
    next.found.catch(() => {
      if (this.life === next) this.life = undefined
    })
    return next
  }

  private end(): void {
    if (this.life) this.life.ended = true
    this.stale = this.running
    this.abortRun?.abort()
  }

  /** Clears the state and the saved address: the session's record names no previous account. */
  private forget(life: Life): void {
    if (life !== this.life) return
    if (this.state.get() !== NONE) this.store.set(NONE)
    saveFound(undefined)
  }

  /** The previous account of the session's record. */
  private async find(life: Life): Promise<Previous | undefined> {
    const keys = await unlockedSessionKeys(life.wallet)
    if (!keys) {
      if (life === this.life && this.state.get() !== NONE) this.store.set(NONE)
      return undefined
    }
    const session = keys.account.getAddress()
    const record = await current().auth.accountRecord(session.toString())
    const root = record && previousRootKey(record)
    if (!record || !root) {
      this.forget(life)
      return undefined
    }
    const address = await life.wallet.deriveAccountAddress(keys.secretKey, [root])
    if (address.equals(session)) {
      this.forget(life)
      return undefined
    }
    const previous: Previous = {
      wallet: life.wallet,
      signer: keys.authProvider,
      record,
      root,
      address,
      signs: normalizePubkeyHex(keys.pubkeyHex) === root,
      dust: new Map(),
    }
    if (life === this.life) {
      const key = address.toString()
      saveFound(key)
      const state = this.state.get()
      const same = state.address === key
      const { refusals, cap }: Streak = same ? state : this.kept?.address === key ? this.kept : NONE
      const holdings = same ? state.holdings : undefined
      this.patch({ holdings, address: key, signs: previous.signs, refusals, cap })
    }
    return previous
  }

  /** The previous account registered under the session's key. */
  private registered(previous: Previous): Promise<ObsidionAccount> {
    previous.registered ??= this.register(previous).catch((err: unknown) => {
      previous.registered = undefined
      throw err
    })
    return previous.registered
  }

  private register(previous: Previous): Promise<ObsidionAccount> {
    return singleKeyAccount(
      { wallet: previous.wallet, session: current().auth },
      previous.record,
      previous.root,
      previous.signs ? "sign" : "held",
    )
  }

  /** What the account holds of each token, which syncs its notes; answers whether all was read. */
  private async read(life: Life, previous: Previous, account: ObsidionAccount): Promise<boolean> {
    try {
      const holdings = await Promise.all(
        (
          await tokensOf(previous)
        ).map(async (token): Promise<PreviousHolding> => {
          const service = await l2TokenService(previous.wallet, account, token.l2Token)
          const [amount, dust] = await Promise.all([
            service.getBalance(),
            dustOf(previous, account, token),
          ])
          const value = token.kind === "savings" ? await savingsValue(amount) : undefined
          return { kind: token.kind, amount, dust, ...(value === undefined ? {} : { value }) }
        }),
      )
      if (life === this.life) this.patch({ holdings })
      return true
    } catch (err) {
      console.warn("[previousAccount] balance read failed", err)
      return false
    }
  }

  /** Reads the holdings again once a move ends. */
  private async refresh(): Promise<void> {
    const life = this.life
    if (!life) return
    try {
      const previous = await life.found
      if (previous) await this.read(life, previous, await this.registered(previous))
    } catch (err) {
      console.warn("[previousAccount] balance read failed", err)
    }
  }

  private async runMove(
    life: Life | undefined,
    cap: bigint | undefined,
    signal: AbortSignal,
  ): Promise<PreviousMoveResult> {
    if (!life) throw new WalletError("account.locked", "no unlocked life to move from")
    const previous = await life.found
    if (!previous) throw new Error("no previous account to move from")
    if (!previous.signs) throw new Error("the first passkey must be signed in to move the balance")
    const account = await this.registered(previous)
    for (const token of await tokensOf(previous)) {
      const deps = await moveDeps(previous, account, token, cap, signal)
      const result = await movePreviousBalance(deps, signal)
      if (result.kind !== "done") return result
    }
    return { kind: "done" }
  }

  private patch(fields: Partial<PreviousAccountState>): void {
    this.store.set({ ...this.store.get(), ...fields })
  }
}

/** The refusal streak after a move: a spend refusal halves the next cap, a finished move resets it. */
function streak(state: PreviousAccountState, outcome: PreviousMoveOutcome): Streak {
  if (outcome.kind === "done") return { refusals: 0, cap: undefined }
  if (outcome.kind === "refused" && outcome.reason === "spend") {
    return { refusals: state.refusals + 1, cap: outcome.amount / 2n }
  }
  return { refusals: state.refusals, cap: state.cap }
}

/** Saves what the session's search found, so the next session's feed and bell know it at once. */
function saveFound(address: string | undefined): void {
  const saved = openedSession.get()?.savedPreviousAccount
  if (saved) void bestEffort("unknown", saved.save(address))
}

/** Main's token, then Savings' shares where the deployment has Savings. */
function tokensOf(previous: Previous): Promise<HeldToken[]> {
  previous.tokens ??= heldTokens().catch((err: unknown) => {
    previous.tokens = undefined
    throw err
  })
  return previous.tokens
}

async function heldTokens(): Promise<HeldToken[]> {
  const config = getConfig()
  const [main, savings] = await Promise.all([
    getFeeTokenBridgeTuple(config),
    getSavingsTuple(config),
  ])
  const token = (kind: HeldToken["kind"], tuple: typeof main): HeldToken => ({
    kind,
    l2Token: requireTupleField(tuple, "l2Token"),
    portal: requireTupleField(tuple, "portal") as Address,
  })
  return savings ? [token("main", main), token("savings", savings)] : [token("main", main)]
}

/** `token`'s dust floor, read once per account. */
function dustOf(previous: Previous, account: ObsidionAccount, token: HeldToken): Promise<bigint> {
  const key = token.l2Token.toLowerCase()
  let dust = previous.dust.get(key)
  if (!dust) {
    dust = l2TokenService(previous.wallet, account, token.l2Token).then(async (service) =>
      dustFloor((await service.fetchTokenInformation()).decimals),
    )
    dust.catch(() => previous.dust.delete(key))
    previous.dust.set(key, dust)
  }
  return dust
}

/** Savings' `shares` priced through the session's Savings; undefined where it has no price. */
async function savingsValue(shares: bigint): Promise<bigint | undefined> {
  if (shares === 0n) return 0n
  const resource = openedSession.get()?.savings
  const savings = resource && valueOf(resource)
  if (!savings) return undefined
  try {
    return (await savings.quote("out", shares)).value
  } catch {
    return undefined
  }
}

/**
 * The forward's dependencies for one token: the rotation's send sequence with the previous account
 * acting, to the live session account, which must derive from its record's set, differ from the
 * source, and be the account the L1 user record names.
 */
async function moveDeps(
  previous: Previous,
  account: ObsidionAccount,
  token: HeldToken,
  cap: bigint | undefined,
  signal: AbortSignal,
): Promise<PreviousMoveDeps> {
  const { wallet } = previous
  const session = await unlockedSessionKeys(wallet)
  if (!session) throw new WalletError("account.locked", "no unlocked session to move into")
  if (session.authProvider !== previous.signer) throw new SessionChangedError()
  const destination = session.account.getAddress()
  const contractService = ContractService.getInstance()
  const node = walletOutcomeNode(wallet)
  let named: Promise<boolean> | undefined
  return {
    shape: async () =>
      readSpendShape(
        wallet,
        await getWebOxideToken(wallet, contractService, token.l2Token),
        account.getAddress(),
      ),
    cap: cap ?? (await txAmountCap(l1PublicClient(getConfig()), token.portal)),
    dust: await dustOf(previous, account, token),
    send: async (amount, onTxHash, signal) => {
      const [tokenService, sponsor] = await Promise.all([
        sponsoredTokenService(wallet, account, token.l2Token),
        claimSponsorContext({ wallet, account, contractService }, RAIL_REGISTERED),
      ])
      if (signal.aborted) throw new Error("the move was stopped")
      await tokenService.sendTokenSponsored(destination, amount.toString(), sponsor, {
        userAccount: account,
        useRawAmount: true,
        onTxHash,
        signal,
      })
      maybeRefuelFpc({
        wallet,
        contractService,
        fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact },
      })
    },
    outcome: (txHash, expiresAtMs) => txOutcome(node, txHash, expiresAtMs),
    destinationOk: async () => {
      const record = await current().auth.accountRecord(destination.toString())
      if (!record?.passkeySet) return false
      const derived = await wallet.deriveAccountAddress(session.secretKey, record.passkeySet)
      if (!derived.equals(destination) || destination.equals(previous.address)) return false
      named ??= namedOnL1(wallet, session.secretKey, destination.toString())
      return named
    },
    sleep: (ms) => sleep(ms, signal),
    now: Date.now,
  }
}

/** Whether the L1 user record of the MSK's bootstrap owner names `l2Address` on this rollup. */
async function namedOnL1(
  wallet: ObsidionWallet,
  secretKey: Fr,
  l2Address: string,
): Promise<boolean> {
  const generations = await loadOxideGenerations(wallet, ContractService.getInstance(), getConfig())
  const outcome = await resolveOxideIdentity(
    { ...generations, admissibleRollupVersions: new Set([generations.rollupVersion]) },
    deriveBootstrapKey(secretKey).address,
    l2Address,
  )
  return outcome.kind === "verified"
}

/** Waits `ms`, or until `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

let watcher: PreviousAccountWatcher | undefined

/** The page's watcher. */
export function getPreviousAccountWatcher(): PreviousAccountWatcher {
  watcher ??= new PreviousAccountWatcher()
  return watcher
}

/** Test seam: the next `getPreviousAccountWatcher` builds a fresh watcher. */
export function resetPreviousAccountWatcherForTests(): void {
  watcher?.stop()
  watcher = undefined
}
