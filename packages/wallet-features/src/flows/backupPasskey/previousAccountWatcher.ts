/**
 * A session's owner of its rotated wallet's previous one-key account: it finds the account from
 * the session's record, registers it, runs the check and the move Settings → Account history asks
 * for, and publishes one state for that sheet.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  bestEffort,
  chunkSettled,
  deriveBootstrapKey,
  isDust,
  memoryStore,
  movePreviousBalance,
  planMove,
  previousRootKey,
  resolveOxideIdentity,
  singleKeyAccount,
  takeBackPreviousLinks,
  txOutcome,
  unreadDeposits,
  withNotes,
  type BackupLinkHold,
  type PaylinkRecord,
  type PreviousLinksDeps,
  type PreviousMoveDeps,
  type PreviousMoveResult,
  type SavedPreviousAccount,
  type Page,
  type Session,
  type TxOutcome,
  type SponsorParts,
  unlockedSessionKeys,
  getOxideToken,
  within,
  type Query,
  type QueryEntry,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  normalizePubkeyHex,
  readSpendShape,
  type AlphaAuthProvider,
  type ObsidionAccount,
  type ObsidionWallet,
  type RecoveryMetadata,
  type TokenService,
} from "@obsidion/sdk"
import { usdAtomicFloor } from "../../format"
import { flowCancelled } from "../../operations/flowCancelled"
import { l2TokenService } from "../../token/l2TokenService"
import {
  linkRefundable,
  recoverSponsoredLink,
  type CheckpointedTipPage,
  type SponsoredPaylinkDeps,
  type ViewLinkDeps,
} from "../paylink/sponsoredPaylink"
import { linkFragmentOf } from "../shortLinks"
import { backupMoveTokens, moveCap, type MoveReads } from "./backupMoveTokens"
import { moveSummary } from "./fundingFigures"
import { runMoveSend } from "./moveSendOperation"
import { linkPayer, openLinksOf, type LinkPayer } from "./oneKeyLinks"
import { sponsoredTokenService, walletOutcomeNode, type SponsoredSendPage } from "./sponsoredSends"

/**
 * What the watcher reads of the page beside a sponsored send's: the tokens it moves, its clock, the
 * prover and the passkey each chunk's Operation runs through, and a link's refund window.
 */
type WatcherPage = SponsoredSendPage &
  Pick<Page, "oxideGenerations" | "query" | "now" | "prover" | "platform"> & {
    chain: MoveReads
  } & ViewLinkDeps["session"]["page"] &
  CheckpointedTipPage

/** The session parts a rotated wallet's previous-account watcher reads and saves. */
export interface PreviousAccountParts {
  /**
   * The session these parts are of: its keys sign, its record names the account, and its Operations
   * hold each chunk.
   */
  session: SponsorParts &
    Pick<Session, "contractService" | "operations" | "paylinks"> & { page: WatcherPage }
  saved: SavedPreviousAccount
  /** The session's SIPA passes over another account of its key; null for a visitor. */
  pipeline: {
    passFor(
      recipient: AztecAddress,
      tokenServiceFor: (
        l2Token: string,
      ) => Promise<Pick<TokenService, "storeSweptDeposit" | "getTokenContract">>,
    ): Promise<{ completed: boolean }>
    historyFor(recipient: AztecAddress): Promise<{ completed: boolean }>
  } | null
  /**
   * What `shares` of the holding whose share token is `token` redeem for, in dollars; undefined
   * where the deployment has no such holding.
   */
  savingsValue(token: string, shares: bigint): Promise<bigint | undefined>
  /**
   * Runs the session's Savings settle pass, which claims a move burned before the switch for this
   * account once its deposit lands; resolves once the pass ends.
   */
  settleMoves(): Promise<void>
}

const sameToken = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** How a move ended, or the error that ended it. */
export type PreviousMoveOutcome = PreviousMoveResult | { kind: "failed"; error: unknown }

/** A token the previous account held at the last check. */
export interface PreviousHolding {
  kind: "main" | "savings"
  /** The token's l2 address. */
  token: string
  /** Atomic units of Main's token, or Savings' shares. */
  amount: bigint
  /** The smallest amount worth a move. */
  dust: bigint
  /** Savings' shares priced in Main's unit; absent when no price could be read. */
  value?: bigint
}

/** One step of a move run: the paylinks it takes back, or a balance it moves. */
export type MoveRunRow = (
  | {
      kind: PreviousHolding["kind"]
      /** The token's l2 address. */
      token: string
    }
  | {
      kind: "links"
      /** The links the run takes back. */
      count: number
    }
) & {
  /** Transfers of this run that moved funds, refunds included. */
  moved: number
  /** `preparing` from a transfer's start, `confirming` once it is out; absent between transfers. */
  phase?: "preparing" | "confirming"
  /** Its pass ended with nothing left to move. */
  done?: boolean
}

/** The paylink calls of a move's refunds: the session's rollup, and the session they run in. */
export type MoveLinkKit = Pick<SponsoredPaylinkDeps, "rollupAddress" | "session">

export interface MoveRun {
  /** The steps the run takes, in order. */
  rows: readonly MoveRunRow[]
  /** Transfers the run started, each asking for one approval. */
  approvals: number
  /** A transfer an earlier run left in flight is being resolved; it belongs to no row. */
  earlier?: boolean
}

export interface MoveForecast {
  approvals: number
  /** `approvals` is an upper bound. */
  upper: boolean
}

/** What a move's send sequence reports as it goes. */
interface MoveWatch {
  sending(): void
  sent(txHash: string): void
  asked(txHash: string): void
  settled(txHash: string, outcome: TxOutcome): void
}

const movedFunds = (outcome: TxOutcome) =>
  outcome.kind === "mined" || (outcome.kind === "included" && outcome.effect === "success")

/**
 * A run at rest: no transfer in flight. A balance it moved from is done once `holdings`, read
 * after the run, show only dust left of it, though its pass stopped before saying so.
 */
const atRest = ({ rows, approvals }: MoveRun, holdings?: readonly PreviousHolding[]): MoveRun => ({
  rows: rows.map(({ phase, ...row }) => {
    const token = row.kind === "links" ? undefined : row.token
    const left = token && holdings?.find((holding) => sameToken(holding.token, token))
    const emptied = row.moved > 0 && !!left && isDust(left.amount, left.dust)
    return emptied ? { ...row, done: true } : row
  }),
  approvals,
})

/** The tokens a move takes a pass over: each but those the last check found only dust in. */
export function tokensToMove<T extends Pick<HeldToken, "l2Token">>(
  tokens: readonly T[],
  held: readonly PreviousHolding[] | undefined,
): T[] {
  return tokens.filter((token) => {
    const holding = held?.find((h) => sameToken(h.token, token.l2Token))
    return !holding || !isDust(holding.amount, holding.dust)
  })
}

export interface PreviousAccountState {
  /** The previous account; absent while none is found. */
  address?: string
  /** What the last complete read found, Main first; absent before one. */
  holdings?: readonly PreviousHolding[]
  /** The last check's claims pass fell short, so deposits may still wait there unclaimed. */
  claimsIncomplete?: boolean
  /** The open paylinks it made, as the last read found them, which a move takes back first. */
  links?: number
  /** Why a move leaves one of its open paylinks, as a backup add's entry says it. */
  linkHold?: BackupLinkHold
  checking: boolean
  /** The last check threw before it finished. */
  checkFailed?: boolean
  /** The session signs for it: the session's key is its root key. */
  signs: boolean
  moving: boolean
  /** The move running, or the last one that ended early; a check or a finished move clears it. */
  run?: MoveRun
  /** The approvals moving the holdings takes, where it could be planned. */
  forecast?: MoveForecast
  /** The last move ended with everything moved; the next check clears it. */
  moved?: boolean
  lastResult?: PreviousMoveOutcome
  /** Spend refusals in a row, and the chunk cap the next move takes after one. */
  refusals: number
  cap?: bigint
}

const NONE: PreviousAccountState = { signs: false, moving: false, checking: false, refusals: 0 }

/** How long a move that ended waits for its holdings read before it shows as over. */
const REFRESH_WAIT_MS = 15_000

/** How often the chunk in flight is read again while a move waits on it. */
const PREVIOUS_MOVE_POLL_MS = 15_000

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
  session: PreviousAccountParts["session"]
  /** The session signer it was found under. */
  signer: AlphaAuthProvider
  record: RecoveryMetadata
  root: string
  address: AztecAddress
  signs: boolean
  registered?: Promise<ObsidionAccount>
  tokens?: Promise<HeldToken[]>
  dust: Map<string, Promise<bigint>>
  /** Where each chunk sent from it stands, by hash and expiry. */
  outcomes: Query<[string, number], TxOutcome>
}

/**
 * A token a rotated wallet's previous account can hold: Main's, and Savings' shares, which a
 * payment to one of its old Savings deposit addresses lands as.
 */
interface HeldToken {
  kind: PreviousHolding["kind"]
  l2Token: string
}

/** One session signer on a wallet, and the previous account it found. */
interface Life {
  wallet: ObsidionWallet
  signer?: AlphaAuthProvider
  found: Promise<Previous | undefined>
}

type Streak = Pick<PreviousAccountState, "refusals" | "cap">

/** The front-core reads the watcher makes, which its tests replace. */
export interface PreviousAccountReads {
  /** Whether the L1 user record of the MSK's bootstrap owner names an account. */
  resolveOxideIdentity: typeof resolveOxideIdentity
  /** A token's Oxide contract, which a spend shape is read over. */
  getOxideToken: typeof getOxideToken
  /** Whether the chain lets a link's creator take it back now. */
  linkRefundable: typeof linkRefundable
  /** A creator's refund of its link. */
  recoverSponsoredLink: typeof recoverSponsoredLink
}

const READS: PreviousAccountReads = {
  resolveOxideIdentity,
  getOxideToken,
  // Looked up at the call, not as this module loads.
  linkRefundable: ((...a) => linkRefundable(...a)) as typeof linkRefundable,
  recoverSponsoredLink: ((...a) => recoverSponsoredLink(...a)) as typeof recoverSponsoredLink,
}

export class PreviousAccountWatcher {
  constructor(
    private readonly parts: PreviousAccountParts,
    private readonly reads: PreviousAccountReads = READS,
  ) {}

  private readonly store = memoryStore(NONE)
  /** What Settings → Account history shows. */
  readonly state = this.store.readonly
  private life?: Life
  /** The check running, joined by a second call; dropped when the session ends. */
  private checkRun?: Promise<void>
  /** The move run, held until all its work settled, across a new signer. */
  private running?: Promise<PreviousMoveOutcome>
  /** The running move once its signer changed: waited out, never joined or shown. */
  private stale?: Promise<PreviousMoveOutcome>
  private abortRun?: AbortController

  /** Ends with the session: a running move stops before its next prompt. */
  stop(): void {
    this.life = undefined
    this.checkRun = undefined
    this.endRun()
    this.store.set(NONE)
  }

  /** The previous account of the session signed in on `wallet`, saved for the feed and the bell. */
  async locate(wallet: ObsidionWallet): Promise<string | undefined> {
    return (await (await this.current(wallet)).found)?.address.toString()
  }

  /**
   * The previous account once registered under the session's key, so the PXE reads its events.
   * Throws when a new session takes over meanwhile: its answer comes soon, not at the next cadence.
   */
  async registeredAddress(wallet: ObsidionWallet): Promise<string | undefined> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return undefined
    await this.registered(previous)
    if (life !== this.life) throw new WalletError("aborted", "a new session took over")
    return previous.address.toString()
  }

  /**
   * The deposits the account was paid, recorded for Activity with nothing claimed or published;
   * answers whether the scan read all. A wallet with no previous account has nothing to read.
   */
  async readHistory(wallet: ObsidionWallet): Promise<boolean> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return true
    await this.registered(previous)
    const history = await this.parts.pipeline?.historyFor(previous.address)
    return !!history?.completed
  }

  /**
   * The claims pass for the account's deposit addresses and the settle pass for its Savings moves,
   * then what it holds, published with how the check went. A check already running is joined.
   */
  check(wallet: ObsidionWallet): Promise<void> {
    if (this.checkRun) return this.checkRun
    const run: Promise<void> = bestEffort("balance.unread", this.claimAndRead(wallet)).then(
      (read) => {
        if (this.checkRun !== run) return
        this.checkRun = undefined
        this.patch({ checking: false, checkFailed: !read })
        if (read) this.startForecast()
      },
    )
    this.checkRun = run
    this.forecasts++
    this.patch({ checking: true, moved: false, run: undefined, forecast: undefined })
    return run
  }

  /**
   * Moves what the previous account holds to the session's account, Main's token first. A move
   * already running is joined, so a second call never starts another; one an earlier signer
   * started is waited out, then this one starts. `signal` stops it before its next prompt. After a
   * spend refusal each chunk stays under the state's `cap`. The account's open paylinks are taken
   * back first, through `links`.
   */
  move(opts: { signal?: AbortSignal; links?: MoveLinkKit } = {}): Promise<PreviousMoveOutcome> {
    if (this.running) {
      if (this.running !== this.stale) return this.running
      const again = () => this.move(opts)
      return this.running.then(again, again)
    }
    const controller = new AbortController()
    if (opts.signal?.aborted) controller.abort()
    opts.signal?.addEventListener("abort", () => controller.abort(), { once: true })
    const { cap } = this.state.get()
    const run: Promise<PreviousMoveOutcome> = this.runMove(
      this.life,
      cap,
      controller.signal,
      opts.links,
    )
      .catch((error: unknown) => ({ kind: "failed" as const, error }))
      .then(async (outcome) => {
        // The holdings are read before the move shows as over, so the sheet never offers the
        // moved funds again. A finished move whose read fell short drops the amounts it moved.
        const read = await this.refreshed()
        const done = outcome.kind === "done"
        const stale = this.stale === run
        if (stale) this.stale = undefined
        if (this.running === run) {
          this.running = undefined
          this.abortRun = undefined
        }
        const moving = !!this.running
        if (stale) {
          this.patch({ moving })
          return outcome
        }
        const state = this.state.get()
        this.patch({
          lastResult: outcome,
          moving,
          moved: done,
          run:
            done || !state.run ? undefined : atRest(state.run, read ? state.holdings : undefined),
          forecast: undefined,
          ...(done && !read ? { holdings: undefined } : {}),
          ...streak(state, outcome),
        })
        // After the cap is stored: the next move's count is planned under it.
        if (!done) this.startForecast()
        return outcome
      })
    this.running = run
    this.abortRun = controller
    this.forecasts++
    this.patch({ moving: true, moved: false, run: undefined })
    return run
  }

  /**
   * The previous account as the payer of a refund of a paylink it made. Only a session opened with
   * the sign-up passkey signs for it.
   */
  async linkPayer(wallet: ObsidionWallet): Promise<LinkPayer> {
    const previous = await (await this.current(wallet)).found
    if (!previous) throw new WalletError("invariant", "no previous account made the link")
    if (!previous.signs) throw new WalletError("invariant", "a backup session cannot sign for it")
    return payerOf(previous, await this.registered(previous))
  }

  /**
   * The check's claims and settle passes, then its read. A wallet with no previous account has
   * nothing to read.
   */
  private async claimAndRead(wallet: ObsidionWallet): Promise<true> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return true
    const account = await this.registered(previous)
    const claims = await this.parts.pipeline?.passFor(previous.address, (l2Token) =>
      l2TokenService(this.parts.session.page, account, l2Token),
    )
    await this.parts.settleMoves()
    await this.read(life, previous, account)
    if (life === this.life) this.patch({ claimsIncomplete: !claims?.completed })
    return true
  }

  /** The life of the session signed in on `wallet`; a new signer or wallet starts a new one. */
  private async current(wallet: ObsidionWallet): Promise<Life> {
    const signer = (await this.parts.session.auth.sessionKeys())?.authProvider
    const life = this.life
    if (life?.wallet === wallet && life.signer === signer) return life
    if (life) this.endRun()
    const next: Life = { wallet, signer, found: Promise.resolve(undefined) }
    this.life = next
    // An earlier lifetime's run and count are not this one's, even at the same address.
    this.forecasts++
    if (this.state.get().run || this.state.get().forecast)
      this.patch({ run: undefined, forecast: undefined })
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

  /** Clears the state and the saved address: the session's record names no previous account. */
  private async forget(life: Life): Promise<void> {
    await this.parts.saved.save(undefined)
    if (life === this.life && this.state.get() !== NONE) this.store.set(NONE)
  }

  /** The previous account of the session's record. */
  private async find(life: Life): Promise<Previous | undefined> {
    const { session } = this.parts
    const keys = await unlockedSessionKeys(session, life.wallet)
    if (!keys) {
      if (life === this.life && this.state.get() !== NONE) this.store.set(NONE)
      return undefined
    }
    const sessionAddress = keys.account.getAddress()
    const record = await session.auth.accountRecord(sessionAddress.toString())
    const root = record && previousRootKey(record)
    if (!record || !root) {
      await this.forget(life)
      return undefined
    }
    const address = await life.wallet.deriveAccountAddress(keys.secretKey, [root])
    if (address.equals(sessionAddress)) {
      await this.forget(life)
      return undefined
    }
    const previous: Previous = {
      wallet: life.wallet,
      session,
      signer: keys.authProvider,
      record,
      root,
      address,
      signs: normalizePubkeyHex(keys.pubkeyHex) === root,
      dust: new Map(),
      outcomes: chunkOutcomes(session.page, life.wallet),
    }
    const key = address.toString()
    await this.parts.saved.save(key)
    if (life === this.life) {
      const state = this.state.get()
      const { holdings, claimsIncomplete, links, linkHold, refusals, cap } =
        state.address === key ? state : NONE
      this.patch({
        holdings,
        claimsIncomplete,
        links,
        linkHold,
        address: key,
        signs: previous.signs,
        refusals,
        cap,
      })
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
    const { auth, page } = previous.session
    return singleKeyAccount(
      {
        wallet: previous.wallet,
        session: auth,
        registering: page.sponsors.registering,
      },
      previous.record,
      previous.root,
      previous.signs ? "sign" : "held",
    )
  }

  /** What the account holds of each token, which syncs its notes, and its open paylinks. */
  private async read(life: Life, previous: Previous, account: ObsidionAccount): Promise<void> {
    const holdings = await Promise.all(
      (
        await tokensOf(previous)
      ).map(async (token): Promise<PreviousHolding> => {
        const service = await l2TokenService(previous.session.page, account, token.l2Token)
        const [amount, dust] = await Promise.all([
          service.getBalance(),
          dustOf(previous, account, token),
        ])
        const value =
          token.kind === "savings"
            ? await savingsValue(this.parts, token.l2Token, amount)
            : undefined
        return {
          kind: token.kind,
          token: token.l2Token,
          amount,
          dust,
          ...(value === undefined ? {} : { value }),
        }
      }),
    )
    const { open, hold } = await linksOf(previous)
    if (life === this.life) this.patch({ holdings, links: open.length, linkHold: hold })
  }

  /** Reads the holdings again once a move ends. */
  private async refresh(): Promise<void> {
    const life = this.life
    const previous = await life?.found
    if (life && previous) await this.read(life, previous, await this.registered(previous))
  }

  /** Whether the holdings were read again within {@link REFRESH_WAIT_MS}. */
  private async refreshed(): Promise<boolean> {
    const read = this.refresh().then(() => true)
    const bounded = within(read, "previous account refresh", { ms: REFRESH_WAIT_MS })
    return (await bestEffort("balance.unread", bounded)) === true
  }

  private async runMove(
    life: Life | undefined,
    cap: bigint | undefined,
    signal: AbortSignal,
    kit: MoveLinkKit | undefined,
  ): Promise<PreviousMoveResult> {
    if (!life) throw new WalletError("account.locked", "no unlocked life to move from")
    const previous = await life.found
    // The sheet offers the move only once a check found funds there, on the first passkey.
    if (!previous) throw new WalletError("invariant", "no previous account to move from")
    if (!previous.signs) throw new WalletError("invariant", "a backup session cannot move it")
    const account = await this.registered(previous)
    const { open } = await linksOf(previous)
    const { holdings } = this.state.get()
    // The refunds land in Main's token, so after any Main moves whatever the check found there.
    const held = open.length > 0 ? holdings?.filter(({ kind }) => kind !== "main") : holdings
    const tokens = tokensToMove(await tokensOf(previous), held)
    let run: MoveRun = {
      rows: [
        ...(open.length > 0 ? [{ kind: "links" as const, count: open.length, moved: 0 }] : []),
        ...tokens.map(({ kind, l2Token }) => ({ kind, token: l2Token, moved: 0 })),
      ],
      approvals: 0,
    }
    const publish = (next: MoveRun) => {
      run = next
      if (life === this.life) this.patch({ run })
    }
    publish(run)
    /** The hashes this run sent, and the ones whose end it has counted. */
    const ours = new Set<string>()
    const counted = new Set<string>()
    /** What the sends of the row `match` picks report, and its end. */
    const watchOf = (match: (row: MoveRunRow) => boolean) => {
      const rows = (change: (row: MoveRunRow) => MoveRunRow) =>
        run.rows.map((row) => (match(row) ? change(row) : row))
      const phase = () => run.rows.find(match)?.phase
      const watch: MoveWatch = {
        sending: () =>
          publish({
            ...run,
            approvals: run.approvals + 1,
            rows: rows((row) => ({ ...row, phase: "preparing" })),
          }),
        sent: (txHash) => void ours.add(txHash),
        asked: (txHash) => {
          if (!ours.has(txHash)) {
            if (!run.earlier) publish({ ...run, earlier: true })
          } else if (phase() !== "confirming") {
            publish({ ...run, rows: rows((row) => ({ ...row, phase: "confirming" })) })
          }
        },
        // Counted once per hash, from what the chain says of it: a reverted or expired transfer
        // ends the wait and moves nothing.
        settled: (txHash, outcome) => {
          if (counted.has(txHash)) return
          counted.add(txHash)
          if (!ours.has(txHash)) return publish({ ...run, earlier: false })
          const more = movedFunds(outcome) ? 1 : 0
          publish({
            ...run,
            rows: rows(({ phase, ...row }) => ({ ...row, moved: row.moved + more })),
          })
        },
      }
      const done = () =>
        publish({ ...run, rows: rows(({ phase, ...row }) => ({ ...row, done: true })) })
      return { watch, done }
    }
    if (open.length > 0) {
      if (!kit) throw new WalletError("wallet.notReady", "no paylink calls to take the links back")
      const { watch, done } = watchOf((row) => row.kind === "links")
      const deps = linkDeps(this.reads, kit, previous, account, open, watch)
      const result = await takeBackPreviousLinks(deps, signal)
      if (result.kind !== "done") return result
      done()
    }
    for (const token of tokens) {
      const { watch, done } = watchOf((row) => row.kind !== "links" && row.token === token.l2Token)
      const deps = await moveDeps(this.reads, this.parts, previous, account, token, cap, watch)
      const result = await movePreviousBalance(deps, signal)
      if (result.kind !== "done") return result
      done()
    }
    return { kind: "done" }
  }

  /** Counts the forecasts started, so one a check or a move overtook is dropped. */
  private forecasts = 0

  /**
   * Plans the approvals a move takes, apart from every check and move: neither waits for it, and
   * one that fails or stalls leaves no count.
   */
  private startForecast(): void {
    const started = ++this.forecasts
    const life = this.life
    void bestEffort("balance.unread", this.planned(life)).then((forecast) => {
      if (started === this.forecasts && life === this.life && forecast) this.patch({ forecast })
    })
  }

  /** The move's plan over the balances worth moving, under the cap the move takes. */
  private async planned(life: Life | undefined): Promise<MoveForecast | undefined> {
    const previous = await life?.found
    // The shape is read only while no spend of the account is in flight.
    if (!life || !previous || !previous.signs || this.running) return undefined
    if (await this.parts.saved.move(previous.address.toString())) return undefined
    const { holdings, cap } = this.state.get()
    const refunds = (await linksOf(previous)).open.map((link) => link.amountAtomic)
    const worth = (holdings ?? []).filter(({ amount, dust }) => !isDust(amount, dust))
    const tokens = (await tokensOf(previous)).filter(
      ({ kind, l2Token }) =>
        (kind === "main" && refunds.length > 0) || worth.some((h) => sameToken(h.token, l2Token)),
    )
    if (tokens.length === 0) return undefined
    const account = await this.registered(previous)
    const contractService = await previous.session.contractService.ready()
    const plans = await Promise.all(
      tokens.map(async (token) => {
        const [read, most, dust] = await Promise.all([
          this.reads
            .getOxideToken(previous.wallet, contractService, token.l2Token)
            .then((oxide) => readSpendShape(previous.wallet, oxide, account.getAddress())),
          cap ?? moveCap(previous.session.page.chain, token.l2Token),
          dustOf(previous, account, token),
        ])
        // Main's shape once the links' refunds land in it, one note each.
        const shape = token.kind === "main" ? withNotes(read, refunds) : read
        const plan = planMove(shape, most, unreadDeposits(shape))
        // The move stops once what is left is dust, so a last chunk of dust asks for nothing.
        let left = shape.balance
        let sends = 0
        for (const chunk of plan.chunks) {
          if (isDust(left, dust)) break
          left -= chunk.amount
          sends++
        }
        return { sends, upper: plan.bound === "upper" }
      }),
    )
    return {
      approvals: refunds.length + plans.reduce((n, plan) => n + plan.sends, 0),
      upper: plans.some((plan) => plan.upper),
    }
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

/** The tokens a backup add moves, Main's first: the ones the previous account can hold. */
function tokensOf(previous: Previous): Promise<HeldToken[]> {
  previous.tokens ??= backupMoveTokens(previous.session.page.chain).then(
    (tokens) => tokens.map((l2Token, i) => ({ kind: i === 0 ? "main" : "savings", l2Token })),
    (err: unknown) => {
      previous.tokens = undefined
      throw err
    },
  )
  return previous.tokens
}

/**
 * The open paylinks the account made, from this device's links, and why a move leaves one. A link
 * whose refund is out is not open: its refund is never sent twice.
 */
async function linksOf(
  previous: Previous,
): Promise<{ open: PaylinkRecord[]; hold?: BackupLinkHold }> {
  const [main] = await tokensOf(previous)
  const { open, hold } = await openLinksOf(previous.session, {
    account: previous.address.toString(),
    network: previous.wallet.networkId,
    token: main!.l2Token,
  })
  const unsent = open.filter((link) => !link.refundTxHash)
  return hold ? { open: unsent, hold } : { open: unsent }
}

/** The account as the payer of a paylink call, in Main's token, which its links escrow. */
async function payerOf(previous: Previous, account: ObsidionAccount): Promise<LinkPayer> {
  const [main] = await tokensOf(previous)
  return linkPayer(previous.session.page, account, main!.l2Token)
}

/** `token`'s dust floor, read once per account. */
function dustOf(previous: Previous, account: ObsidionAccount, token: HeldToken): Promise<bigint> {
  const key = token.l2Token.toLowerCase()
  let dust = previous.dust.get(key)
  if (!dust) {
    dust = l2TokenService(previous.session.page, account, token.l2Token).then(async (service) =>
      dustFloor((await service.fetchTokenInformation()).decimals),
    )
    dust.catch(() => previous.dust.delete(key))
    previous.dust.set(key, dust)
  }
  return dust
}

/** `shares` of the vault whose share token is `token`, at its price; undefined where unread. */
async function savingsValue(
  parts: Pick<PreviousAccountParts, "savingsValue">,
  token: string,
  shares: bigint,
): Promise<bigint | undefined> {
  if (shares === 0n) return 0n
  return bestEffort("balance.unread", parts.savingsValue(token, shares))
}

/**
 * The forward's dependencies for one token: the rotation's send sequence with the previous account
 * acting, to the live session account, which must derive from its record's set, differ from the
 * source, and be the account the L1 user record names.
 */
async function moveDeps(
  reads: PreviousAccountReads,
  parts: Pick<PreviousAccountParts, "saved" | "session" | "savingsValue">,
  previous: Previous,
  account: ObsidionAccount,
  token: HeldToken,
  cap: bigint | undefined,
  watch: MoveWatch,
): Promise<PreviousMoveDeps> {
  const {
    saved,
    session: { page },
  } = parts
  const { wallet, session } = previous
  const keys = await unlockedSessionKeys(session, wallet)
  if (!keys) throw new WalletError("account.locked", "no unlocked session to move into")
  if (keys.authProvider !== previous.signer)
    throw new WalletError("aborted", "a new session took over")
  const destination = keys.account.getAddress()
  const contractService = await session.contractService.ready()
  let named: Promise<boolean> | undefined
  return {
    saved,
    operations: session.operations,
    address: previous.address.toString(),
    destination: destination.toString(),
    shape: async () =>
      readSpendShape(
        wallet,
        await reads.getOxideToken(wallet, contractService, token.l2Token),
        account.getAddress(),
      ),
    cap: cap ?? (await moveCap(session.page.chain, token.l2Token)),
    dust: await dustOf(previous, account, token),
    // Only the user's Move tap runs the move, so each chunk is the user's Operation.
    send: async (amount, operationId, onTxHash, signal) => {
      const [tokenService, sponsor] = await Promise.all([
        sponsoredTokenService(session.page, account, token.l2Token),
        session.page.sponsors.context(
          { session, wallet, account, contractService },
          RAIL_REGISTERED,
        ),
      ])
      if (signal.aborted) throw new WalletError("aborted", "the move was stopped")
      watch.sending()
      await runMoveSend(
        session,
        flowCancelled(session.page.platform),
        wallet.node,
        {
          operationId,
          prompt: true,
          onTxHash: async (txHash, meta) => {
            watch.sent(txHash)
            await onTxHash(txHash, meta)
          },
        },
        moveSummary(
          token.kind === "main" ? amount : await savingsValue(parts, token.l2Token, amount),
          "fromPreviousAccount",
        ),
        (sent) =>
          tokenService.sendTokenSponsored(destination, amount.toString(), sponsor, {
            userAccount: account,
            useRawAmount: true,
            operationId,
            onTxHash: sent,
            signal,
          }),
      )
      session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    },
    // Asked only of a transfer already out, this run's or one an earlier run left in flight.
    settled: async (txHash, expiresAtMs, signal) => {
      watch.asked(txHash)
      const outcome = await settledOutcome(previous.outcomes(txHash, expiresAtMs), signal)
      if (outcome) watch.settled(txHash, outcome)
      return outcome
    },
    destinationOk: async () => {
      const record = await session.auth.accountRecord(destination.toString())
      if (!record?.passkeySet) return false
      const derived = await wallet.deriveAccountAddress(keys.secretKey, record.passkeySet)
      if (!derived.equals(destination) || destination.equals(previous.address)) return false
      named ??= namedOnL1(reads, previous, keys.secretKey, destination.toString())
      return named
    },
    now: () => page.now(),
  }
}

/**
 * Taking back the account's open links `open`: one refund each, as the user's Operation, signed as
 * the account, waited on like a chunk.
 */
function linkDeps(
  reads: PreviousAccountReads,
  kit: MoveLinkKit,
  previous: Previous,
  account: ObsidionAccount,
  open: readonly PaylinkRecord[],
  watch: MoveWatch,
): PreviousLinksDeps {
  const { wallet, session } = previous
  const rows = new Map(
    open.flatMap((row) => {
      const link = row.paylink && linkFragmentOf(row.paylink)
      return link ? [[link, row] as const] : []
    }),
  )
  return {
    links: async () => [...rows.keys()],
    refundable: async (link) =>
      reads.linkRefundable(
        { session, wallet, contractService: await session.contractService.ready() },
        rows.get(link) ?? null,
        link,
      ),
    refund: async (link, operationId, onTxHash) => {
      const payer = await payerOf(previous, account)
      watch.sending()
      await reads.recoverSponsoredLink(
        { ...kit, ...payer },
        link,
        undefined,
        async (txHash, meta) => {
          watch.sent(txHash)
          await onTxHash(txHash, meta)
        },
        undefined,
        { operationId, background: false, begun: async () => undefined },
      )
    },
    settled: async (txHash, expiresAtMs, signal) => {
      watch.asked(txHash)
      const outcome = await settledOutcome(previous.outcomes(txHash, expiresAtMs), signal)
      if (outcome) watch.settled(txHash, outcome)
      return outcome
    },
    now: () => session.page.now(),
  }
}

/** Where each chunk sent from the account stands, read again while a move waits on it. */
function chunkOutcomes(
  page: WatcherPage,
  wallet: ObsidionWallet,
): Query<[string, number], TxOutcome> {
  const node = walletOutcomeNode(wallet)
  return page.query<[string, number], TxOutcome>("previousMoveOutcome", {
    load: (txHash, expiresAtMs) => txOutcome(node, txHash, expiresAtMs, page.now()),
    poll: PREVIOUS_MOVE_POLL_MS,
    final: chunkSettled,
  })
}

/**
 * The chunk's outcome once it settled, polled while waited on. A stop reads it once more, so a
 * transfer that settled as the move stopped still counts; undefined when it still hasn't.
 */
function settledOutcome(
  entry: QueryEntry<TxOutcome>,
  signal: AbortSignal,
): Promise<TxOutcome | undefined> {
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      off()
      signal.removeEventListener("abort", stopped)
      settle()
    }
    const end = (outcome: TxOutcome) =>
      finish(() => resolve(chunkSettled(outcome) ? outcome : undefined))
    const stopped = () => {
      entry.refresh()
      entry.read().then(end, (err: unknown) => finish(() => reject(err)))
    }
    const check = () => {
      const state = entry.get()
      if (state.status === "ready" && chunkSettled(state.value)) end(state.value)
    }
    const off = entry.subscribe(check)
    if (signal.aborted) return stopped()
    signal.addEventListener("abort", stopped)
    check()
  })
}

/** Whether the L1 user record of the MSK's bootstrap owner names `l2Address` on this rollup. */
async function namedOnL1(
  reads: PreviousAccountReads,
  { wallet, session }: Previous,
  secretKey: Fr,
  l2Address: string,
): Promise<boolean> {
  const contractService = await session.contractService.ready()
  const generations = await session.page.oxideGenerations(wallet, contractService)
  const outcome = await reads.resolveOxideIdentity(
    { ...generations, admissibleRollupVersions: new Set([generations.rollupVersion]) },
    deriveBootstrapKey(secretKey).address,
    l2Address,
  )
  return outcome.kind === "verified"
}
