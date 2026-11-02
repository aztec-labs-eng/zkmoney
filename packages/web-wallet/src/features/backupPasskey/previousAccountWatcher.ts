/**
 * The page's one owner of a rotated wallet's previous one-key account: it finds the account from
 * the session's record, registers it, runs its check and the move, and publishes one state for
 * Home's line.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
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
import { getFeeTokenBridgeTuple, requireTupleField } from "../../config/oxideTuple"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { openedSession } from "../../platform/session"
import { usdAtomicFloor } from "../../ui/format"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { loadOxideGenerations } from "../onboarding/oxideGenerations"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { unlockedSessionKeys } from "../onboarding/registrationResume"
import { singleKeyAccount } from "../onboarding/sponsorAccounts"
import { l2TokenService } from "../token/l2TokenService"
import { currentTxAmountCap } from "../token/oxideToken"
import { sponsoredTokenService, walletOutcomeNode } from "./backupPasskeyRuntime"
import { savePreviousAccountAddress } from "./previousAccountAddress"

/** How a move ended, or the error that ended it. */
export type PreviousMoveOutcome = PreviousMoveResult | { kind: "failed"; error: unknown }

export interface PreviousAccountState {
  /** The previous account; absent while none is found. */
  address?: string
  /** Its balance of the moved token at the last read, atomic units. */
  amount?: bigint
  /** The smallest amount Home shows of that token; known once the account is registered. */
  dust?: bigint
  /** The session signs for it: the session's key is its root key. */
  signs: boolean
  moving: boolean
  lastResult?: PreviousMoveOutcome
}

const NONE: PreviousAccountState = { signs: false, moving: false }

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
  l2Token: string
  registered?: Promise<Registered>
}

interface Registered {
  account: ObsidionAccount
  dust: bigint
}

/** One session signer on a wallet, and the previous account it found. */
interface Life {
  wallet: ObsidionWallet
  signer?: AlphaAuthProvider
  found: Promise<Previous | undefined>
}

export class PreviousAccountWatcher {
  private readonly store = memoryStore(NONE)
  /** What Home's line and the Passkeys panel show. */
  readonly state = this.store.readonly
  private life?: Life
  /** The move run, held until all its work settled, across a stop and the next session. */
  private running?: Promise<PreviousMoveOutcome>
  /** The running move once its session ended: waited out, never joined or shown. */
  private stale?: Promise<PreviousMoveOutcome>
  private abortRun?: AbortController

  /** Lets go of the session: a running move stops before its next prompt. */
  stop(): void {
    this.life = undefined
    this.endRun()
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
    if (life !== this.life) throw new Error("the session changed")
    return previous.address.toString()
  }

  /**
   * The claims pass for the account's deposit addresses, then its balance; answers whether both
   * read all. A wallet with no previous account has nothing to read.
   */
  async check(wallet: ObsidionWallet): Promise<boolean> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return true
    const registered = await this.registered(previous)
    const claims = await openedSession
      .get()
      ?.sipaPipeline?.passFor(previous.address, (l2Token) =>
        l2TokenService(wallet, registered.account, l2Token),
      )
    return (await this.read(life, previous, registered)) && !!claims?.completed
  }

  /**
   * Moves the previous account's balance to the session's account. A move already running is
   * joined, so a second call never starts another; one an earlier session started is waited out,
   * then this one starts. `signal` stops it before its next prompt; `cap` bounds each chunk.
   */
  move(opts: { cap?: bigint; signal?: AbortSignal } = {}): Promise<PreviousMoveOutcome> {
    if (opts.cap !== undefined && opts.cap < 1n) {
      return Promise.reject(new RangeError("a move's chunk cap must be at least 1"))
    }
    if (this.running) {
      if (this.running !== this.stale) return this.running
      const again = () => this.move(opts)
      return this.running.then(again, again)
    }
    const controller = new AbortController()
    if (opts.signal?.aborted) controller.abort()
    opts.signal?.addEventListener("abort", () => controller.abort(), { once: true })
    const run: Promise<PreviousMoveOutcome> = this.runMove(this.life, opts.cap, controller.signal)
      .catch((error: unknown) => ({ kind: "failed" as const, error }))
      .then((outcome) => {
        const stale = this.stale === run
        if (stale) this.stale = undefined
        if (this.running === run) {
          this.running = undefined
          this.abortRun = undefined
        }
        const moving = !!this.running
        this.patch(stale ? { moving } : { lastResult: outcome, moving })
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
    const signer = (await getAuthService().sessionKeys())?.authProvider
    const life = this.life
    if (life?.wallet === wallet && life.signer === signer) return life
    if (life) this.endRun()
    const next: Life = { wallet, signer, found: Promise.resolve(undefined) }
    this.life = next
    next.found = this.find(next)
    // A failed search is the caller's error; the next call searches again.
    next.found.catch(() => {
      if (this.life === next) this.life = undefined
    })
    return next
  }

  private endRun(): void {
    this.stale = this.running
    this.abortRun?.abort()
  }

  /** Clears the line and the saved address: the session's record names no previous account. */
  private forget(life: Life): void {
    if (life !== this.life) return
    if (this.state.get() !== NONE) this.store.set(NONE)
    savePreviousAccountAddress(undefined)
  }

  /** The previous account of the session's record. */
  private async find(life: Life): Promise<Previous | undefined> {
    const keys = await unlockedSessionKeys(life.wallet)
    if (!keys) {
      if (life === this.life && this.state.get() !== NONE) this.store.set(NONE)
      return undefined
    }
    const session = keys.account.getAddress()
    const record = await getAuthService().accountRecord(session.toString())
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
    const fee = await getFeeTokenBridgeTuple(getConfig())
    const previous: Previous = {
      wallet: life.wallet,
      signer: keys.authProvider,
      record,
      root,
      address,
      signs: normalizePubkeyHex(keys.pubkeyHex) === root,
      l2Token: requireTupleField(fee, "l2Token"),
    }
    if (life === this.life) {
      const key = address.toString()
      savePreviousAccountAddress(key)
      const { amount, dust } = this.state.get().address === key ? this.state.get() : NONE
      this.patch({ amount, dust, address: key, signs: previous.signs })
    }
    return previous
  }

  /** The previous account registered under the session's key, and its token's dust floor. */
  private registered(previous: Previous): Promise<Registered> {
    previous.registered ??= this.register(previous).catch((err: unknown) => {
      previous.registered = undefined
      throw err
    })
    return previous.registered
  }

  private async register(previous: Previous): Promise<Registered> {
    const account = await singleKeyAccount(
      { wallet: previous.wallet, session: getAuthService() },
      previous.record,
      previous.root,
      previous.signs ? "sign" : "held",
    )
    const service = await l2TokenService(previous.wallet, account, previous.l2Token)
    const dust = dustFloor((await service.fetchTokenInformation()).decimals)
    if (this.state.get().address === previous.address.toString()) this.patch({ dust })
    return { account, dust }
  }

  /** Reads the balance, which syncs the account's notes; answers whether it was read. */
  private async read(life: Life, previous: Previous, { account }: Registered): Promise<boolean> {
    try {
      const amount = await (
        await l2TokenService(previous.wallet, account, previous.l2Token)
      ).getBalance()
      if (life === this.life) this.patch({ amount })
      return true
    } catch (err) {
      console.warn("[previousAccount] balance read failed", err)
      return false
    }
  }

  /** Reads the balance again once a move ends. */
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
    if (!life) throw new Error("the wallet is locked")
    const previous = await life.found
    if (!previous) throw new Error("no previous account to move from")
    if (!previous.signs) throw new Error("the first passkey must be signed in to move the balance")
    const registered = await this.registered(previous)
    return movePreviousBalance(await moveDeps(previous, registered, cap, signal), signal)
  }

  private patch(fields: Partial<PreviousAccountState>): void {
    this.store.set({ ...this.store.get(), ...fields })
  }
}

/**
 * The forward's dependencies: the rotation's send sequence with the previous account acting, to
 * the live session account, which must derive from its record's set, differ from the source, and
 * be the account the L1 user record names.
 */
async function moveDeps(
  previous: Previous,
  { account, dust }: Registered,
  cap: bigint | undefined,
  signal: AbortSignal,
): Promise<PreviousMoveDeps> {
  const { wallet } = previous
  const session = await unlockedSessionKeys(wallet)
  if (!session) throw new Error("the wallet is locked")
  if (session.authProvider !== previous.signer) throw new SessionChangedError()
  const destination = session.account.getAddress()
  const contractService = ContractService.getInstance()
  const node = walletOutcomeNode(wallet)
  let named: Promise<boolean> | undefined
  return {
    shape: async () =>
      readSpendShape(
        wallet,
        await getWebOxideToken(wallet, contractService, previous.l2Token),
        account.getAddress(),
      ),
    cap: cap ?? (await currentTxAmountCap()),
    dust,
    send: async (amount, onTxHash, signal) => {
      const [tokenService, sponsor] = await Promise.all([
        sponsoredTokenService(wallet, account, previous.l2Token),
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
      const record = await getAuthService().accountRecord(destination.toString())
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
