import { bestEffort, bestEffortSync, toFailure, WalletError } from "@obsidion/core/errors"
import {
  derived,
  liveStore,
  memoryStore,
  normalizeTag,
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
  type Milestones,
  type Operations,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type Runtime,
  type RuntimeDeps,
  type Task,
} from "@obsidion/front-core/headless"
import {
  PasskeyPolicyError,
  decodeUserHandle,
  hexToBytes,
  passkeyWritten,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import { nextOperationId, type ObsidionWallet } from "@obsidion/sdk"
import { recordedCeremony } from "../platform/passkeyCeremony"
import type {
  AppEvent,
  BusyWork,
  EngineAccount,
  EngineFailure,
  EngineMethod,
  EnginePrefs,
  EngineRequests,
  EngineSignIn,
  EngineState,
  PasskeyAssertion,
  ProtocolVersion,
  SignInStep,
} from "../protocol"
import { accountActions } from "./actions"
import type { AccountActivity } from "./activity"
import type { AccountContacts } from "./contacts"
import type { Lifecycle } from "./lifecycle"
import { heldPasskey } from "./passkeyCreation"
import type { Inclusion, PaymentStage } from "./paymentStage"
import type { Paid, Payments } from "./payments"
import { unreachable } from "./reach"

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
  /** Where a sent payment's receipt is read. */
  node: ObsidionWallet["node"]
}

/** The account a passkey's answer opens, before it joins the PXE. */
export interface FoundAccount {
  /** The PXE holds another account's data, which this account must not join. */
  stale: boolean
  /** Registers the account in the PXE. */
  open(): Promise<OpenedAccount>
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
  /** The app's lifecycle. Its `visible` is the one `query` and `runtime` pause on. */
  lifecycle: Lifecycle
  runtime: Omit<RuntimeDeps, "milestones">
  /**
   * Deletes what the page keeps on disk, and the key it was encrypted with. It rejects while a
   * store is open.
   */
  removeData(): Promise<void>
  /** Reloads the page, once the reply to the request in flight is out. */
  reload(): void
  /** The app's passkey sheet. A plain browser has none. */
  ceremony: PasskeyCeremony | undefined
  /** A new passkey for `name` over `ceremony`, under the build's domain (`passkeyCreation.ts`). */
  createPasskey(ceremony: PasskeyCeremony, name: string): Promise<PasskeyCreation>
  /** The phone's settings, kept apart from the data a sign-out deletes. */
  prefs: { read(): EnginePrefs; write(prefs: EnginePrefs): void }
  /** Where the account's payment stands. The account's signer and the app's prover move it too. */
  payment: PaymentStage
}

/** The page's wallet, as the app sees it. */
export interface Engine {
  state: ReadonlyStore<EngineState>
  /**
   * Answers a request from the bridge. `params` and the reply, an `EngineReply`, are JSON text.
   * Never rejects: a failure is a reply.
   */
  request(method: string, params: string): Promise<string>
  /** Hears what the app says about itself. */
  lifecycle(event: AppEvent): void
  close(): void
}

const PROTOCOL: ProtocolVersion = 2

// A phone loses its network often, so a failed boot tries again without the app asking.
const BOOT_RETRY: Backoff = { baseMs: 2_000, maxMs: 30_000 }
/** A deposit takes minutes to settle on L2, so a pass a minute finds it soon enough. */
const DEPOSITS_MS = 60_000
/** While a swept deposit is on its way to L2, which takes a few blocks. */
const SETTLING_MS = 15_000
const DEPOSITS_BACKOFF: Backoff = { baseMs: 12_000, maxMs: 300_000 }
/** As often as the web wallet reads it. */
const FEE_CAP_MS = 60_000
/** How long a payment's ending waits for the balance read after its block. */
const BALANCE_MS = 15_000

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

const failureOf = (e: unknown): EngineFailure => ({
  ...toFailure(e),
  ...(e instanceof PasskeyPolicyError && { refusal: { name: e.name, message: e.message } }),
  ...(passkeyWritten(e) && { passkeyWritten: true as const }),
  ...(unreachable(e) && { unreachable: true as const }),
})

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
  /** When the account in `opened` opened. */
  const openedAt = memoryStore<number | undefined>(undefined)
  /** The sign-in that runs, from its request until its account opens. */
  const signingIn = memoryStore<EngineSignIn | undefined>(undefined)
  const prefs = memoryStore(deps.prefs.read())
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
  const sweep = task("operationsSweep", {
    needs: { account },
    every: "once",
    run: ({ account: held }) => held.operations.sweep(loadedAt, deps.runtime.now()),
  })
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

  const state = derived(
    [
      wallet,
      opened,
      openedAt,
      signingIn,
      figure,
      replayed,
      storedAt,
      activity,
      contacts,
      actions,
      feeCap(),
      deps.lifecycle.busy,
      prefs,
      deps.payment.payment,
    ],
    (
      booted,
      held,
      at,
      entering,
      view,
      stored,
      depositAt,
      list,
      people,
      verdicts,
      cap,
      busy,
      set,
      paid,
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
      ...(entering && { signIn: entering }),
      ...(held && {
        account: {
          address: held.address,
          ...(held.tag && { tag: held.tag }),
          ...(at !== undefined && { openedAt: at }),
          // A figure read before the last deposit was stored may lack it.
          ...(view &&
            balanceOf(held.balance, view, stored && (depositAt ?? 0) <= (view.readAt ?? 0))),
          ...(list && { activity: list }),
          ...(people && { contacts: people }),
          ...(verdicts && { actions: verdicts }),
          ...(paid && { payment: paid }),
        },
      }),
      ...(busy && { busy }),
      prefs: set,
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
   * A payment is an operation of the account's, from its request until the chain settles it, and
   * the page refuses the next payment until its transaction is in a block, reverted in one or
   * dropped, also past the five minutes after which the page tells the app no block has it yet.
   * The sdk holds a send until the one before it is in a block, and the app allows a signature for
   * two minutes from its request (docs/mobile/README.md, "Signing a payment"), so a payment that
   * waited would outlast it.
   */
  let paying = false
  /**
   * The app holds background time while the payment proves and the node takes it: once the node
   * has it, the chain needs nothing more of the page. The payment's stage follows it to its block.
   */
  const pay = async <T extends { txHash: string }>(
    reason: BusyWork,
    flow: "send" | "paylink-create",
    summary: string,
    { amount, tag }: { amount: string; tag?: string },
    run: (held: OpenedAccount, operationId: string) => Promise<Paid<T>>,
  ): Promise<T> => {
    const held = signedIn()
    const { operations } = held
    await operations.ready
    // No await from this check to the gate's count, which `runOperation` raises at once.
    if (paying || userFlowActive(deps.gate.state.get()) || operations.running.get().length > 0)
      throw new WalletError("operation.running")
    const payee = typeof tag === "string" ? normalizeTag(tag) : null
    paying = true
    deps.payment.hear({ kind: "begin", work: reason, amount, ...(payee && { tag: payee }) })
    try {
      let included!: Promise<Inclusion>
      const made = await runOperation(
        { operations, page: { prover: deps.gate, now: deps.runtime.now } },
        { operationId: nextOperationId(flow), flow, summary },
        async (op) => {
          const { included: inBlock, ...paid } = await deps.lifecycle.backgroundWork(reason, () =>
            run(held, op.operationId),
          )
          included = inBlock
          op.leaveToChain(paid.txHash)
          return paid
        },
      )
      deps.payment.hear({ kind: "sent", txHash: made.txHash })
      void included.then(async (first) => {
        // Past five minutes, Wallet says no block has it yet, and the page watches it until it ends.
        if (first === "unknown")
          deps.payment.hear({ kind: "included", txHash: made.txHash, inclusion: first })
        const inclusion = first === "unknown" ? await held.watch(made.txHash) : first
        // The operation, the figure and the activity move only now. The app hears the block with
        // the figure after it, or without it once that read fails or runs past a poll.
        void runtime?.wake(settle)
        void runtime?.wake(held.activity.scan.task)
        void runtime?.wake(links.task)
        await bestEffort(
          "balance.unread",
          within(held.activity.scan.refreshBalance(), "balance", { ms: BALANCE_MS }),
        )
        paying = false
        deps.payment.hear({ kind: "included", txHash: made.txHash, inclusion })
      })
      return made as unknown as T
    } catch (e) {
      paying = false
      const failure = failureOf(e)
      deps.payment.hear({ kind: failure.code === "aborted" ? "aborted" : "failed", failure })
      throw e
    }
  }
  const handlers: Handlers = {
    blockNumber: async () => (await wallet.ready()).blockNumber(),
    async signIn(assertion) {
      if (entered) throw new WalletError("invariant", "an account has signed in on this page")
      entered = true
      /** The app draws each step, timed from when it began. */
      const step = (next: SignInStep) => {
        if (signingIn.get()?.step !== next) signingIn.set({ step: next, since: deps.runtime.now() })
      }
      try {
        // The app may ask for the passkey while the wallet boots, and its answer waits here.
        step(valueOf(wallet) ? "finding" : "waiting")
        const booted = await wallet.ready()
        step("finding")
        let found = await booted.find(assertion)
        if (found.stale) {
          step("clearing")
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
        step("opening")
        const held = await found.open()
        if (closed) {
          held.milestones.stop()
          throw new WalletError("aborted", "the engine closed")
        }
        // No Savings moves to replay and no old versions to read: the boot sync waits on neither.
        held.milestones.mark("movesReplayed")
        held.milestones.mark("oldVersionsRead")
        openedAt.set(deps.runtime.now())
        opened.set(held)
        runtime = startRuntime(
          [deposits, held.activity.scan.task, links.task, settle, sweep, marks, held.refuels],
          {
            ...deps.runtime,
            milestones: held.milestones,
          },
        )
        return { address: held.address, ...(held.tag && { tag: held.tag }) }
      } catch (e) {
        entered = false
        throw e
      } finally {
        signingIn.set(undefined)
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
      pay("send", "send", `$${payment.amount} to @${payment.tag}`, payment, (held, operationId) =>
        held.send(payment, operationId),
      ),
    voucherAvailable: async () => signedIn().voucherAvailable(),
    createPaylink: (payment) =>
      pay(
        "createPaylink",
        "paylink-create",
        `$${payment.amount} paylink`,
        payment,
        (held, operationId) => held.createPaylink(payment, operationId),
      ),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
    async savePrefs(changes) {
      const next = { ...prefs.get(), ...changes }
      prefs.set(next)
      bestEffortSync(() => deps.prefs.write(next), undefined)
      return null
    },
    // A stand-in until the shared scan reader lands: the page reads no code yet (MOB-78).
    readScan: async () => ({ kind: "error", reason: "unsupported" }),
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
    lifecycle: deps.lifecycle.hear,
    close() {
      closed = true
      runtime?.stop()
      opened.get()?.milestones.stop()
      opened.get()?.activity.scan.dispose()
      for (const need of Object.values(linkNeeds)) need.close()
      account.close()
      wallet.close()
    },
  }
}
