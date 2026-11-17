import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  interruptedSweep,
  liveStore,
  memoryStore,
  operationsSettle,
  paylinkSweep,
  provingMarks,
  runOperation,
  selectHomeMain,
  service,
  serviceStatus,
  startRuntime,
  task,
  userFlowActive,
  valueOf,
  within,
  type BalanceStore,
  type BalanceView,
  type Backoff,
  type AddressScreener,
  type Milestones,
  type OperationHandle,
  type Operations,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type Runtime,
  type RuntimeDeps,
  type Task,
  type WithdrawalRecord,
  type Withdrawals,
  type WithdrawPlan,
  type WithdrawStage,
} from "@obsidion/front-core"
import {
  decodeUserHandle,
  hexToBytes,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import { nextOperationId, type ObsidionWallet } from "@obsidion/sdk"
import { formatUnits } from "viem"
import { recordedCeremony } from "../platform/passkeyCeremony"
import type {
  EngineAccount,
  EngineMethod,
  EngineRequests,
  EngineSavings,
  EngineState,
  PasskeyAssertion,
  ProtocolVersion,
} from "../protocol"
import { accountActions } from "./actions"
import type { AccountActivity } from "./activity"
import type { AccountContacts } from "./contacts"
import { failureOf } from "./failure"
export { failureOf }
import { openMoveFlows, type MoveReads } from "./move"
import type { SavingsTasks } from "./moves"
import { heldPasskey } from "./passkeyCreation"
import type { Paid, Payments } from "./payments"
import type { Recipients } from "./recipients"
import {
  openWithdrawFlows,
  type WithdrawAccount,
  type WithdrawFacts,
  type WithdrawQuoteReads,
  type WithdrawSent,
} from "./withdraw"
import type { WithdrawalTasks } from "./withdrawals"

/** How a pass over an account's deposits ended. */
export type DepositPass =
  /** The PXE holds every deposit the chain holds for the account. */
  | "stored"
  /** A swept deposit has not reached L2, so a later pass stores it. */
  | "settling"
  /** A part of the pass failed or gave up. */
  | "short"

/** Main's figure over its stored reads: each pass of the transfer scan stores one. */
export interface AccountBalance {
  view: ReadonlyStore<BalanceView>
  /** The reads the scan stores: Main's, and each token a later Task adds through `alsoRead`. */
  store: BalanceStore
  symbol: string
  decimals: number
}

/** A signed-in account, registered in the PXE. */
export interface OpenedAccount extends Payments {
  address: string
  tag?: string
  /**
   * Stores in the PXE the deposits the chain holds for the account, which a PXE that never held
   * them lacks. It awaits `reread` once a deposit is stored, before it records the deposit.
   */
  replayDeposits(signal: AbortSignal, reread: () => Promise<void>): Promise<DepositPass>
  balance: AccountBalance
  activity: AccountActivity
  /** What the paylink sweep runs its passes over. */
  services: Parameters<AccountActivity["links"]>[0]
  contacts: AccountContacts
  /** The account's payments, each from its request until the chain settles it. */
  operations: Operations
  /** Runs the ClaimFPC refuel checks the account's mined batches owe. */
  refuels: Task
  milestones: Milestones
  /** The account's withdrawals: a relaunch fails one whose burn an earlier launch never sent. */
  withdrawals: Withdrawals
  /** Its withdrawals' tracker, reorg pass and rescan, which run beside the page's Tasks. */
  withdrawalTasks: WithdrawalTasks
  /** Its Savings: the share tokens' lookup, and its moves' settle pass and replay. */
  savingsTasks: SavingsTasks
  /** Its Savings lines; undefined until they are read. */
  savings: ReadonlyStore<EngineSavings | undefined>
  /** What a move between Main and Savings reads. */
  moves: MoveReads
  /** What the network offers a withdrawal of the account's token. */
  readWithdrawFacts(signal: AbortSignal): Promise<WithdrawFacts>
  /** What a withdraw flow prices its burn with. */
  withdrawQuotes: WithdrawQuoteReads
  /** The app's passkey sheet is up for one of the account's signatures. */
  prompting: ReadonlyStore<boolean>
  /**
   * Burns a withdrawal's plan as `op`. `onSent` hears the record once the node has the burn,
   * and the burn resolves once it is in a block or left to the chain.
   */
  burnWithdrawal(
    op: OperationHandle,
    plan: WithdrawPlan,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
    onSent: (sent: WithdrawSent) => void,
  ): Promise<WithdrawalRecord>
  /** A recipient's ENS name, screening and use of Ethereum, before a withdrawal pays it. */
  recipients: Recipients
  /** Where a sent payment's receipt is read. */
  node: ObsidionWallet["node"]
}

/** The account a passkey's answer opens, before it joins the PXE. */
export interface FoundAccount {
  /** The PXE holds another account's data, which this account must not join. */
  stale: boolean
  /** Registers the account in the PXE. `wake` runs one of its Tasks now. */
  open(wake: (task: Task) => void): Promise<OpenedAccount>
}

/** What the engine needs of the wallet once it has booted. */
export interface BootedWallet
  extends Required<Pick<EngineState, "store" | "rollupAddress" | "identity">> {
  blockNumber(): Promise<number>
  /** Whether network fees are above what the ClaimFPC sponsors, which then refuses every payment. */
  feesAboveCap(): Promise<boolean>
  find(assertion: PasskeyAssertion): Promise<FoundAccount>
  /** Closes the PXE's store and the wallet's. A second call does nothing. */
  stop(): Promise<void>
}

export interface EngineDeps {
  build: string
  network: string
  threads: boolean
  prover: EngineState["prover"]
  /** The page's one prover: each payment runs as its user flow and reports its stages to it. */
  gate: Prover
  boot(): Promise<BootedWallet>
  query: QueryFactory
  runtime: Omit<RuntimeDeps, "milestones">
  /** Deletes what the page keeps on disk. It rejects while a store is open. */
  removeData(): Promise<void>
  /** Reloads the page, once the reply to the request in flight is out. */
  reload(): void
  /** The app's passkey sheet. A plain browser has none. */
  ceremony: PasskeyCeremony | undefined
  /** A new passkey for `name` over `ceremony`, under the build's domain (`passkeyCreation.ts`). */
  createPasskey(ceremony: PasskeyCeremony, name: string): Promise<PasskeyCreation>
}

/** The page's wallet, as the app sees it. */
export interface Engine {
  state: ReadonlyStore<EngineState>
  /**
   * Answers a request from the bridge. `params` and the reply, an `EngineReply`, are JSON text.
   * Never rejects: a failure is a reply.
   */
  request(method: string, params: string): Promise<string>
  close(): void
}

const PROTOCOL: ProtocolVersion = 1

// A phone loses its network often, so a failed boot tries again without the app asking.
const BOOT_RETRY: Backoff = { baseMs: 2_000, maxMs: 30_000 }
/** A deposit takes minutes to settle on L2, so a pass a minute finds it soon enough. */
const DEPOSITS_MS = 60_000
/** While a swept deposit is on its way to L2, which takes a few blocks. */
const SETTLING_MS = 15_000
const DEPOSITS_BACKOFF: Backoff = { baseMs: 12_000, maxMs: 300_000 }
/** As often as the web wallet reads it. */
const FEE_CAP_MS = 60_000
const WITHDRAW_FACTS_RETRY: Backoff = { baseMs: 4_000, maxMs: 60_000 }

type Handlers = {
  [M in EngineMethod]: (params: EngineRequests[M]["params"]) => Promise<EngineRequests[M]["result"]>
}

function parse(params: string): unknown {
  try {
    return JSON.parse(params)
  } catch (cause) {
    throw new WalletError("invariant", "the request's params are not JSON", { cause })
  }
}

// A scan pass republishes an equal figure, which the app need not hear again.
const sameState = (a: EngineState, b: EngineState) => JSON.stringify(a) === JSON.stringify(b)

/** As the web wallet's Home: the page follows no funds on their way yet, and holds no upgrade. */
const HOME = { arriving: 0n, lock: { checked: true, held: false }, upgradesLoaded: true }

/** Main's figure as the app shows it, once one may replace the placeholder. */
function balanceOf(
  { symbol, decimals }: AccountBalance,
  view: BalanceView,
  complete: boolean,
): Pick<EngineAccount, "balance"> {
  const { shown, known, updating } = selectHomeMain(view, HOME)
  if (!known || shown === undefined) return {}
  const { syncing, progress } = view
  return {
    balance: { atomic: shown.toString(), decimals, symbol, complete, syncing, progress, updating },
  }
}

export function createEngine(deps: EngineDeps): Engine {
  const wallet = service<[], BootedWallet>(
    "wallet",
    { from: [], dispose: (booted) => booted.stop(), retry: BOOT_RETRY },
    () => deps.boot(),
  )
  const opened = memoryStore<OpenedAccount | undefined>(undefined)
  const account = service(
    "account",
    { from: [wallet], when: derived([opened], (held) => held !== undefined), retry: "manual" },
    async () => signedIn(),
  )
  /** The last pass stored every deposit, and the running one has not reread after a store. */
  const replayed = memoryStore(false)
  /** When a pass last stored a deposit. */
  const storedAt = memoryStore<number | undefined>(undefined)
  /** Read only while an account is signed in: only its payments meet the cap. */
  const feeCap = deps.query<[], boolean>("sponsoredFeeCap", {
    load: async (signal) => {
      await account.ready(signal)
      return (await wallet.ready(signal)).feesAboveCap()
    },
    poll: FEE_CAP_MS,
  })
  const deposits = task("deposits", {
    needs: { account },
    every: DEPOSITS_MS,
    backoff: DEPOSITS_BACKOFF,
    async run({ account: held, signal }) {
      const reread = async () => {
        // The pass may store more, and the figure predates this one until a later read lands.
        replayed.set(false)
        storedAt.set(deps.runtime.now())
        await within(held.activity.scan.refreshBalance(), "balance", { signal })
      }
      let pass: DepositPass = "short"
      try {
        pass = await within(held.replayDeposits(signal, reread), "deposits", { signal })
      } finally {
        replayed.set(pass === "stored")
      }
      if (pass === "short") throw new WalletError("scan.incomplete")
      held.milestones.mark("depositsReplayed")
      if (pass === "settling") return { nextMs: SETTLING_MS }
    },
  })
  /** One of the signed-in account's services, which the paylink sweep needs. */
  const accountService = <K extends keyof OpenedAccount["services"]>(key: K) =>
    service(
      `paylinkSweep.${key}`,
      { from: [account], retry: "manual" },
      async ([held]) => held.services[key],
    )
  const linkNeeds = {
    wallet: accountService("wallet"),
    account: accountService("account"),
    token: accountService("token"),
    contractService: accountService("contractService"),
  }
  const links = paylinkSweep(
    linkNeeds,
    (services) => signedIn().activity.links(services),
    (task) => runtime?.wake(task) ?? Promise.resolve(),
  )
  const settle = operationsSettle({
    wallet: account,
    operations: { resolveSent: (node, at) => signedIn().operations.resolveSent(node, at) },
  })
  /** The page's payments all begin after this, so an earlier one left unsent was cut off. */
  const loadedAt = deps.runtime.now()
  const marks = provingMarks(deps.gate.progress, {
    apply: async (operationId, event) => opened.get()?.operations.apply(operationId, event),
  })
  /** Starts at sign-in, over the account's Milestones. */
  let runtime: Runtime | undefined
  /** A sign-in that lands after `close` starts nothing. */
  let closed = false

  /** A Store of the signed-in account's, from its sign-in on. */
  const ofAccount = <T>(pick: (held: OpenedAccount) => ReadonlyStore<T>) =>
    liveStore<T | undefined>(undefined, {
      whileSubscribed(set) {
        let follows = () => {}
        const follow = () => {
          follows()
          const held = opened.get()
          const list = held && pick(held)
          follows = list?.subscribe(() => set(list.get())) ?? (() => {})
          set(list?.get())
        }
        const stop = opened.subscribe(follow)
        follow()
        return () => {
          stop()
          follows()
        }
      },
    })
  const figure = ofAccount((held) => held.balance.view)
  const activity = ofAccount((held) => held.activity.list)
  const contacts = ofAccount((held) => held.contacts.list)
  const actions = ofAccount((held) => accountActions(held.address))
  const savings = ofAccount((held) => held.savings)
  const withdrawFacts = service(
    "withdrawFacts",
    { from: [account], retry: WITHDRAW_FACTS_RETRY },
    ([held], signal) => held.readWithdrawFacts(signal),
  )
  // Only a read from this launch counts, as the balance query's did.
  const mainBalance = derived(
    [figure],
    (view) => (view?.readThisSession && view.main ? { atomic: view.main.atomic } : undefined),
    (a, b) => a?.atomic === b?.atomic,
  )
  const withdraw = openWithdrawFlows({
    facts: withdrawFacts,
    // Only a read from this launch: the flow's spend checks never trust a stored figure.
    balance: derived(
      [figure],
      (view) => (view?.readThisSession && view.main ? { atomic: view.main.atomic } : undefined),
      (a, b) => a?.atomic === b?.atomic,
    ),
    failure: failureOf,
    recipients: () => signedIn().recipients,
  })
  const move = openMoveFlows({
    account: () => signedIn(),
    balance: mainBalance,
    failure: failureOf,
    claim() {
      refuseBusy(signedIn().operations)
      moving = true
      return () => void (moving = false)
    },
    settled() {
      const held = opened.get()
      if (held) settled(held)
    },
  })

  const state = derived(
    [
      wallet,
      opened,
      figure,
      replayed,
      storedAt,
      activity,
      contacts,
      actions,
      savings,
      feeCap(),
      withdraw.state,
      move.flow,
    ],
    (
      booted,
      held,
      view,
      stored,
      depositAt,
      list,
      people,
      verdicts,
      lines,
      cap,
      withdrawing,
      moving,
    ): EngineState => ({
      protocol: PROTOCOL,
      build: deps.build,
      network: deps.network,
      threads: deps.threads,
      prover: deps.prover,
      wallet: serviceStatus(booted),
      ...(booted.status === "failed" && { failure: failureOf(booted.error) }),
      ...(booted.status === "ready" && {
        store: booted.value.store,
        rollupAddress: booted.value.rollupAddress,
        identity: booted.value.identity,
      }),
      ...(held && cap.status === "ready" && { feesAboveCap: cap.value }),
      ...(held && {
        account: {
          address: held.address,
          ...(held.tag && { tag: held.tag }),
          // A figure read before the last deposit was stored may lack it.
          ...(view &&
            balanceOf(held.balance, view, stored && (depositAt ?? 0) <= (view.readAt ?? 0))),
          ...(list && { activity: list }),
          ...(people && { contacts: people }),
          ...(verdicts && { actions: verdicts }),
          ...(lines && { savings: moving ? { ...lines, move: { flow: moving } } : lines }),
          ...(withdrawing && { withdraw: withdrawing }),
        },
      }),
    }),
    sameState,
  )
  /** Deletes the page's data, behind a stopped wallet: an open store holds its files. */
  const wipe = async () => {
    await valueOf(wallet)?.stop()
    await deps.removeData()
  }
  /** A page opens one account: a second would share its PXE, and sign-out reloads the page. */
  let entered = false
  /** Fails at once with no account, where `account.ready()` would wait for a sign-in. */
  const signedIn = (): OpenedAccount => {
    const held = opened.get()
    if (!held) throw new WalletError("invariant", "no account is signed in")
    return held
  }
  /** The passkey a sign-up created, until the account that follows opens with it. */
  const created = heldPasskey()
  const createPasskey = async (ceremony: PasskeyCeremony | undefined, name: string) => {
    // The app signs with the passkey it creates, so it must not replace a signed-in account's.
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    created.hold(await deps.createPasskey(ceremony, name))
    return null
  }
  /**
   * One transaction at a time: the sdk holds a send until the one before it is in a block, and the
   * app allows a signature for two minutes from the tap (docs/mobile/README.md, "Signing a
   * payment"), so a transaction that waited would outlast it. With no await from this check to the
   * gate's count, which `runOperation` raises at once. A move reads its quote and builds its record
   * before its burn's operation begins, so its send holds `moving` until the node has the burn or the
   * send ends.
   */
  const refuseBusy = (operations: Operations) => {
    if (moving || userFlowActive(deps.gate.state.get()) || operations.running.get().length > 0)
      throw new WalletError("operation.running")
  }
  let moving = false
  /** Each moves the operation, the figure and the activity once its block is in. */
  const settled = (held: OpenedAccount) => {
    void runtime?.wake(settle)
    void runtime?.wake(held.activity.scan.task)
    void runtime?.wake(links.task)
  }
  /**
   * A payment is an operation of the account's, from its request until the chain settles it. The
   * reply comes once the node has the transaction, and the next transaction is refused until then.
   */
  const pay = async <T extends { txHash: string }>(
    flow: "send" | "paylink-create",
    summary: string,
    run: (held: OpenedAccount, operationId: string) => Promise<Paid<T>>,
  ): Promise<T> => {
    const held = signedIn()
    const { operations } = held
    await operations.ready
    refuseBusy(operations)
    let included = Promise.resolve()
    const made = await runOperation(
      { operations, page: { prover: deps.gate, now: deps.runtime.now } },
      { operationId: nextOperationId(flow), flow, summary },
      async (op) => {
        const { included: inBlock, ...paid } = await run(held, op.operationId)
        included = inBlock
        op.leaveToChain(paid.txHash)
        return paid
      },
    )
    void included.finally(() => settled(held))
    return made as unknown as T
  }
  /**
   * A withdrawal's burn is an operation of the account's too, refused while another transaction
   * runs, and holds the next one until its block is in, as the web wallet's does.
   */
  const withdrawing = (held: OpenedAccount): WithdrawAccount => ({
    quotes: held.withdrawQuotes,
    prompting: held.prompting,
    async burn(plan, screener, onStage, onSent) {
      const { operations } = held
      await operations.ready
      refuseBusy(operations)
      const amount = formatUnits(plan.burnAtomic, DEFAULT_DECIMALS)
      try {
        return await runOperation(
          { operations, page: { prover: deps.gate, now: deps.runtime.now } },
          {
            operationId: nextOperationId("withdraw"),
            flow: "withdraw",
            summary: `${amount} to ${plan.name?.trim() || "Ethereum"}`,
          },
          (op) => held.burnWithdrawal(op, plan, screener, onStage, onSent),
          (record) => record.l2TxHash,
        )
      } finally {
        settled(held)
      }
    },
  })
  const handlers: Handlers = {
    blockNumber: async () => (await wallet.ready()).blockNumber(),
    async signIn(assertion) {
      if (entered) throw new WalletError("invariant", "an account has signed in on this page")
      entered = true
      try {
        let found = await (await wallet.ready()).find(assertion)
        if (found.stale) {
          try {
            await wipe()
          } finally {
            // Also after a failed wipe, whose wallet has stopped.
            wallet.retry()
          }
          found = await (await wallet.ready()).find(assertion)
          if (found.stale)
            throw new WalletError("invariant", "the emptied PXE still holds another account")
        }
        const wake = (task: Task) => void runtime?.wake(task)
        const held = await found.open(wake)
        if (closed) {
          held.milestones.stop()
          throw new WalletError("aborted", "the engine closed")
        }
        // No old versions to read: the boot sync does not wait on them. The moves' replay marks its own.
        held.milestones.mark("oldVersionsRead")
        opened.set(held)
        // A burn a reorg reopens or fails moves the balance.
        const withdrawals = held.withdrawalTasks(
          wake,
          () => void held.activity.scan.refreshBalance(),
        )
        const savingsTasks = held.savingsTasks(wake)
        const sweep = interruptedSweep({
          wallet: account,
          operations: held.operations,
          withdrawals: held.withdrawals,
          activeSince: () => loadedAt,
          now: deps.runtime.now,
        })
        runtime = startRuntime(
          [
            deposits,
            held.activity.scan.task,
            links.task,
            settle,
            sweep,
            marks,
            held.refuels,
            ...withdrawals,
            ...savingsTasks,
          ],
          { ...deps.runtime, milestones: held.milestones },
        )
        return { address: held.address, ...(held.tag && { tag: held.tag }) }
      } catch (e) {
        entered = false
        throw e
      }
    },
    async signOut() {
      runtime?.stop()
      try {
        await wipe()
      } finally {
        // Also after a failed wipe: its wallet has stopped, and the reply says the data stayed.
        deps.reload()
      }
      return null
    },
    createPasskey: ({ name }) => createPasskey(deps.ceremony, name),
    async createPasskeyFromRecord(record) {
      const name = decodeUserHandle(hexToBytes(record.userHandle))
      if (!name) throw new WalletError("invariant", "the recorded passkey carries no name")
      return createPasskey(recordedCeremony(record), name)
    },
    findTag: async (query) => signedIn().findTag(query),
    addContact: async (contact) => signedIn().contacts.addContact(contact),
    renameContact: async (name) => signedIn().contacts.renameContact(name),
    removeContact: async (query) => signedIn().contacts.removeContact(query),
    send: (payment) =>
      pay("send", `$${payment.amount} to @${payment.tag}`, (held, operationId) =>
        held.send(payment, operationId),
      ),
    voucherAvailable: async () => signedIn().voucherAvailable(),
    createPaylink: (payment) =>
      pay("paylink-create", `$${payment.amount} paylink`, (held, operationId) =>
        held.createPaylink(payment, operationId),
      ),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
    resolveEns: async (params) => signedIn().recipients.resolveEns(params),
    screenAddress: async (params) => signedIn().recipients.screenAddress(params),
    checkAddress: async (params) => signedIn().recipients.checkAddress(params),
    withdrawOpen: async ({ entry }) => withdraw.open(entry, withdrawing(signedIn())),
    withdrawEvent: async ({ flowId, event }) => withdraw.event(flowId, event),
    withdraw: async ({ flowId }) => withdraw.withdraw(flowId),
    withdrawClose: async ({ flowId }) => withdraw.close(flowId),
    moveOpen: async ({ entry }) => move.open(entry),
    moveEvent: async ({ flowId, event }) => move.event(flowId, event),
    async moveSend({ flowId }) {
      await signedIn().operations.ready
      return move.send(flowId)
    },
    moveClose: async ({ flowId }) => move.close(flowId),
  }
  return {
    state,
    async request(method, params) {
      try {
        if (!Object.hasOwn(handlers, method)) {
          throw new WalletError("invariant", `no request named ${method}`)
        }
        const value = await handlers[method as EngineMethod](parse(params) as never)
        return JSON.stringify({ ok: true, value })
      } catch (e) {
        return JSON.stringify({ ok: false, failure: failureOf(e) })
      }
    },
    close() {
      closed = true
      runtime?.stop()
      opened.get()?.milestones.stop()
      opened.get()?.activity.scan.dispose()
      for (const need of Object.values(linkNeeds)) need.close()
      withdrawFacts.close()
      account.close()
      wallet.close()
    },
  }
}
