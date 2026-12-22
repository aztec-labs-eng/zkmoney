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
  txOutcome,
  unreadDeposits,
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
import { backupMoveTokens, moveCap, type MoveReads } from "./backupMoveTokens"
import { moveSummary } from "./fundingFigures"
import { runMoveSend } from "./moveSendOperation"
import { sponsoredTokenService, walletOutcomeNode, type SponsoredSendPage } from "./sponsoredSends"

type WatcherPage = SponsoredSendPage &
  Pick<Page, "oxideGenerations" | "query" | "now" | "prover" | "platform"> & { chain: MoveReads }

export interface PreviousAccountParts {
  session: SponsorParts & Pick<Session, "contractService" | "operations"> & { page: WatcherPage }
  saved: SavedPreviousAccount
  pipeline: {
    passFor(
      recipient: AztecAddress,
      tokenServiceFor: (
        l2Token: string,
      ) => Promise<Pick<TokenService, "storeSweptDeposit" | "getTokenContract">>,
    ): Promise<{ completed: boolean }>
    historyFor(recipient: AztecAddress): Promise<{ completed: boolean }>
  } | null
  savingsValue(token: string, shares: bigint): Promise<bigint | undefined>
}

const sameToken = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export type PreviousMoveOutcome = PreviousMoveResult | { kind: "failed"; error: unknown }

export interface PreviousHolding {
  kind: "main" | "savings"
  token: string
  amount: bigint
  dust: bigint
  value?: bigint
}

export interface MoveRunRow {
  kind: PreviousHolding["kind"]
  token: string
  moved: number
  phase?: "preparing" | "confirming"
  done?: boolean
}

export interface MoveRun {
  rows: readonly MoveRunRow[]
  approvals: number
  earlier?: boolean
}

export interface MoveForecast {
  approvals: number
  upper: boolean
}

interface MoveWatch {
  sending(): void
  sent(txHash: string): void
  asked(txHash: string): void
  settled(txHash: string, outcome: TxOutcome): void
}

const movedFunds = (outcome: TxOutcome) =>
  outcome.kind === "mined" || (outcome.kind === "included" && outcome.effect === "success")

const atRest = ({ rows, approvals }: MoveRun, holdings?: readonly PreviousHolding[]): MoveRun => ({
  rows: rows.map(({ kind, token, moved, done }) => {
    const left = holdings?.find((holding) => sameToken(holding.token, token))
    const emptied = moved > 0 && left !== undefined && isDust(left.amount, left.dust)
    return { kind, token, moved, ...((done || emptied) && { done: true }) }
  }),
  approvals,
})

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
  address?: string
  holdings?: readonly PreviousHolding[]
  claimsIncomplete?: boolean
  checking: boolean
  checkFailed?: boolean
  signs: boolean
  moving: boolean
  run?: MoveRun
  forecast?: MoveForecast
  moved?: boolean
  lastResult?: PreviousMoveOutcome
  refusals: number
  cap?: bigint
}

const NONE: PreviousAccountState = { signs: false, moving: false, checking: false, refusals: 0 }

const REFRESH_WAIT_MS = 15_000

const PREVIOUS_MOVE_POLL_MS = 15_000

export function dustFloor(decimals: number): bigint {
  const zero = usdAtomicFloor(0n, decimals)
  let unit = 1n
  while (usdAtomicFloor(unit, decimals) === zero) unit *= 10n
  return unit
}

interface Previous {
  wallet: ObsidionWallet
  session: PreviousAccountParts["session"]
  signer: AlphaAuthProvider
  record: RecoveryMetadata
  root: string
  address: AztecAddress
  signs: boolean
  registered?: Promise<ObsidionAccount>
  tokens?: Promise<HeldToken[]>
  dust: Map<string, Promise<bigint>>
  outcomes: Query<[string, number], TxOutcome>
}

interface HeldToken {
  kind: PreviousHolding["kind"]
  l2Token: string
}

interface Life {
  wallet: ObsidionWallet
  signer?: AlphaAuthProvider
  found: Promise<Previous | undefined>
}

type Streak = Pick<PreviousAccountState, "refusals" | "cap">

export interface PreviousAccountReads {
  resolveOxideIdentity: typeof resolveOxideIdentity
  getOxideToken: typeof getOxideToken
}

const READS: PreviousAccountReads = { resolveOxideIdentity, getOxideToken }

export class PreviousAccountWatcher {
  constructor(
    private readonly parts: PreviousAccountParts,
    private readonly reads: PreviousAccountReads = READS,
  ) {}

  private readonly store = memoryStore(NONE)
  readonly state = this.store.readonly
  private life?: Life
  private checkRun?: Promise<void>
  private running?: Promise<PreviousMoveOutcome>
  private stale?: Promise<PreviousMoveOutcome>
  private abortRun?: AbortController

  stop(): void {
    this.life = undefined
    this.checkRun = undefined
    this.endRun()
    this.store.set(NONE)
  }

  async locate(wallet: ObsidionWallet): Promise<string | undefined> {
    return (await (await this.current(wallet)).found)?.address.toString()
  }

  async registeredAddress(wallet: ObsidionWallet): Promise<string | undefined> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return undefined
    await this.registered(previous)
    if (life !== this.life) throw new WalletError("aborted", "a new session took over")
    return previous.address.toString()
  }

  async readHistory(wallet: ObsidionWallet): Promise<boolean> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return true
    await this.registered(previous)
    const history = await this.parts.pipeline?.historyFor(previous.address)
    return !!history?.completed
  }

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
      .then(async (outcome) => {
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
        if (!done) this.startForecast()
        return outcome
      })
    this.running = run
    this.abortRun = controller
    this.forecasts++
    this.patch({ moving: true, moved: false, run: undefined })
    return run
  }

  private async claimAndRead(wallet: ObsidionWallet): Promise<true> {
    const life = await this.current(wallet)
    const previous = await life.found
    if (!previous) return true
    const account = await this.registered(previous)
    const claims = await this.parts.pipeline?.passFor(previous.address, (l2Token) =>
      l2TokenService(this.parts.session.page, account, l2Token),
    )
    await this.read(life, previous, account)
    if (life === this.life) this.patch({ claimsIncomplete: !claims?.completed })
    return true
  }

  private async current(wallet: ObsidionWallet): Promise<Life> {
    const signer = (await this.parts.session.auth.sessionKeys())?.authProvider
    const life = this.life
    if (life?.wallet === wallet && life.signer === signer) return life
    if (life) this.endRun()
    const next: Life = { wallet, signer, found: Promise.resolve(undefined) }
    this.life = next
    this.forecasts++
    if (this.state.get().run || this.state.get().forecast)
      this.patch({ run: undefined, forecast: undefined })
    next.found = this.find(next)
    next.found.catch(() => {
      if (this.life === next) this.life = undefined
    })
    return next
  }

  private endRun(): void {
    this.stale = this.running
    this.abortRun?.abort()
  }

  private async forget(life: Life): Promise<void> {
    await this.parts.saved.save(undefined)
    if (life === this.life && this.state.get() !== NONE) this.store.set(NONE)
  }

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
      const { holdings, claimsIncomplete, refusals, cap } = state.address === key ? state : NONE
      this.patch({ holdings, claimsIncomplete, address: key, signs: previous.signs, refusals, cap })
    }
    return previous
  }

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
    if (life === this.life) this.patch({ holdings })
  }

  private async refresh(): Promise<void> {
    const life = this.life
    const previous = await life?.found
    if (life && previous) await this.read(life, previous, await this.registered(previous))
  }

  private async refreshed(): Promise<boolean> {
    const read = this.refresh().then(() => true)
    const bounded = within(read, "previous account refresh", { ms: REFRESH_WAIT_MS })
    return (await bestEffort("balance.unread", bounded)) === true
  }

  private async runMove(
    life: Life | undefined,
    cap: bigint | undefined,
    signal: AbortSignal,
  ): Promise<PreviousMoveResult> {
    if (!life) throw new WalletError("account.locked", "no unlocked life to move from")
    const previous = await life.found
    if (!previous) throw new WalletError("invariant", "no previous account to move from")
    if (!previous.signs) throw new WalletError("invariant", "a backup session cannot move it")
    const account = await this.registered(previous)
    const tokens = tokensToMove(await tokensOf(previous), this.state.get().holdings)
    let run: MoveRun = {
      rows: tokens.map(({ kind, l2Token }) => ({ kind, token: l2Token, moved: 0 })),
      approvals: 0,
    }
    const publish = (next: MoveRun) => {
      run = next
      if (life === this.life) this.patch({ run })
    }
    publish(run)
    const ours = new Set<string>()
    const counted = new Set<string>()
    for (const token of tokens) {
      const rows = (change: (row: MoveRunRow) => MoveRunRow) =>
        run.rows.map((row) => (row.token === token.l2Token ? change(row) : row))
      const phase = () => run.rows.find((row) => row.token === token.l2Token)?.phase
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
        settled: (txHash, outcome) => {
          if (counted.has(txHash)) return
          counted.add(txHash)
          if (!ours.has(txHash)) return publish({ ...run, earlier: false })
          const more = movedFunds(outcome) ? 1 : 0
          publish({
            ...run,
            rows: rows(({ kind, token, moved }) => ({ kind, token, moved: moved + more })),
          })
        },
      }
      const deps = await moveDeps(this.reads, this.parts, previous, account, token, cap, watch)
      const result = await movePreviousBalance(deps, signal)
      if (result.kind !== "done") return result
      publish({
        ...run,
        rows: rows(({ kind, token, moved }) => ({ kind, token, moved, done: true })),
      })
    }
    return { kind: "done" }
  }

  private forecasts = 0

  private startForecast(): void {
    const started = ++this.forecasts
    const life = this.life
    void bestEffort("balance.unread", this.planned(life)).then((forecast) => {
      if (started === this.forecasts && life === this.life && forecast) this.patch({ forecast })
    })
  }

  private async planned(life: Life | undefined): Promise<MoveForecast | undefined> {
    const previous = await life?.found
    if (!life || !previous || !previous.signs || this.running) return undefined
    if (await this.parts.saved.move(previous.address.toString())) return undefined
    const { holdings, cap } = this.state.get()
    const worth = (holdings ?? []).filter(({ amount, dust }) => !isDust(amount, dust))
    const tokens = (await tokensOf(previous)).filter(({ l2Token }) =>
      worth.some((h) => sameToken(h.token, l2Token)),
    )
    if (tokens.length === 0) return undefined
    const account = await this.registered(previous)
    const contractService = await previous.session.contractService.ready()
    const plans = await Promise.all(
      tokens.map(async (token) => {
        const [shape, most, dust] = await Promise.all([
          this.reads
            .getOxideToken(previous.wallet, contractService, token.l2Token)
            .then((oxide) => readSpendShape(previous.wallet, oxide, account.getAddress())),
          cap ?? moveCap(previous.session.page.chain, token.l2Token),
          dustOf(previous, account, token),
        ])
        const plan = planMove(shape, most, unreadDeposits(shape))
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
      approvals: plans.reduce((n, plan) => n + plan.sends, 0),
      upper: plans.some((plan) => plan.upper),
    }
  }

  private patch(fields: Partial<PreviousAccountState>): void {
    this.store.set({ ...this.store.get(), ...fields })
  }
}

function streak(state: PreviousAccountState, outcome: PreviousMoveOutcome): Streak {
  if (outcome.kind === "done") return { refusals: 0, cap: undefined }
  if (outcome.kind === "refused" && outcome.reason === "spend") {
    return { refusals: state.refusals + 1, cap: outcome.amount / 2n }
  }
  return { refusals: state.refusals, cap: state.cap }
}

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

async function savingsValue(
  parts: Pick<PreviousAccountParts, "savingsValue">,
  token: string,
  shares: bigint,
): Promise<bigint | undefined> {
  if (shares === 0n) return 0n
  return bestEffort("balance.unread", parts.savingsValue(token, shares))
}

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
