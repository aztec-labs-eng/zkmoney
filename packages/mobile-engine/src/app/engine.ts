import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  batch,
  derived,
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
  type Milestones,
  type NamePage,
  type Operations,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type Runtime,
  type RuntimeDeps,
  type Task,
} from "@obsidion/front-core"
import {
  PasskeyPolicyError,
  decodeUserHandle,
  hexToBytes,
  markPasskeyWritten,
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
  EngineRequests,
  EngineState,
  PasskeyAssertion,
  ProtocolVersion,
} from "../protocol"
import { accountActions } from "./actions"
import type { AccountActivity } from "./activity"
import type { ClaimTag } from "./claim"
import type { AccountContacts } from "./contacts"
import type { Lifecycle } from "./lifecycle"
import { heldPasskey } from "./passkeyCreation"
import type { Paid, Payments } from "./payments"
import type { AccountReceiveCode } from "./receiveCode"
import type { AccountRequests } from "./requests"
import type { AccountRegistration } from "./registration"
import { openSignup, type RegistrationAsks } from "./signup"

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
  /** The account's name, which a registration that settles on the page sets. */
  name: ReadonlyStore<string | undefined>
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
  requests: AccountRequests
  /** The account's payments, each from its request until the chain settles it. */
  operations: Operations
  /** Runs the ClaimFPC refuel checks the account's mined batches owe. */
  refuels: Task
  milestones: Milestones
  /** Where a sent payment's receipt is read. */
  node: ObsidionWallet["node"]
  /** Claims a tag for the account at the claim server, and files the registration it starts. */
  claim: ClaimTag
  /** The account's registration, which carries a claimed tag until it is the account's. */
  registration: AccountRegistration
  /** Receive's code, which anyone can pay. */
  receiveCode: AccountReceiveCode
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
  /** The claim server and the bridge a sign-up draws and checks its tag with. */
  names: NamePage
  /** The account of a passkey a sign-up created. */
  create(passkey: PasskeyCreation): Promise<FoundAccount>
  /** Closes the PXE's store and the wallet's. A second call does nothing. */
  stop(): Promise<void>
}

export interface EngineDeps {
  build: string
  network: string
  threads: boolean
  prover: EngineState["prover"]
  /** What a registration of each kind is asked to deposit. */
  asks: RegistrationAsks
  /** The page's one prover: each payment runs as its user flow and reports its stages to it. */
  gate: Prover
  boot(): Promise<BootedWallet>
  query: QueryFactory
  /** The app's lifecycle. Its `visible` is the one `query` and `runtime` pause on. */
  lifecycle: Lifecycle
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
  /** Hears what the app says about itself. */
  lifecycle(event: AppEvent): void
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
  const signup = openSignup({
    wallet,
    query: deps.query,
    asks: deps.asks,
    failureOf,
    async open(tag) {
      const passkey = created.take()
      if (!passkey) throw new WalletError("invariant", "no passkey was created for the sign-up")
      try {
        if (decodeUserHandle(passkey.created.userHandle) !== tag)
          throw new WalletError("onboarding.tagMismatch", undefined, { data: { handle: tag } })
        await enter((booted) => booted.create(passkey), false)
      } catch (e) {
        // iOS made the passkey once, so another try opens the same one.
        created.hold(passkey)
        throw e
      }
    },
    claim: (claim, onStage) => signedIn().claim(claim, onStage),
  })
  const opened = memoryStore<OpenedAccount | undefined>(undefined)
  /** The account came from a sign-in, which ends the sign-up. */
  const fromSignIn = memoryStore(false)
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
  const requests = ofAccount((held) => held.requests.list)
  const actions = ofAccount((held) => accountActions(held.address))
  const name = ofAccount((held) => held.name)
  const registration = ofAccount((held) => held.registration.state)
  const receiveCode = ofAccount((held) => held.receiveCode.state)

  const state = derived(
    [
      wallet,
      opened,
      fromSignIn,
      figure,
      replayed,
      storedAt,
      activity,
      contacts,
      requests,
      actions,
      feeCap(),
      signup.state,
      name,
      registration,
      receiveCode,
      deps.lifecycle.busy,
    ],
    (
      booted,
      held,
      signedInHere,
      view,
      stored,
      depositAt,
      list,
      people,
      asked,
      verdicts,
      cap,
      signingUp,
      named,
      registering,
      code,
      busy,
    ): EngineState => ({
      protocol: PROTOCOL,
      build: deps.build,
      network: deps.network,
      threads: deps.threads,
      prover: deps.prover,
      wallet: serviceStatus(booted),
      ...(booted.status === "failed" && { failure: toFailure(booted.error) }),
      ...(booted.status === "ready" && {
        store: booted.value.store,
        rollupAddress: booted.value.rollupAddress,
        identity: booted.value.identity,
      }),
      ...(held && cap.status === "ready" && { feesAboveCap: cap.value }),
      ...(held && {
        account: {
          address: held.address,
          ...(named && { tag: named }),
          // A figure read before the last deposit was stored may lack it.
          ...(view &&
            balanceOf(held.balance, view, stored && (depositAt ?? 0) <= (view.readAt ?? 0))),
          ...(list && { activity: list }),
          ...(people && { contacts: people }),
          ...(asked && { requests: asked }),
          ...(verdicts && { actions: verdicts }),
          ...(code && { receiveCode: code }),
        },
      }),
      ...(!signedInHere && { signup: signingUp }),
      ...(registering && { registration: registering }),
      ...(busy && { busy }),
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
  /**
   * Opens the account `find` names, in this page's PXE, which is emptied first when it holds
   * another's, and starts the page's tasks over it.
   */
  const enter = async (
    find: (booted: BootedWallet) => Promise<FoundAccount>,
    bySignIn: boolean,
  ): Promise<OpenedAccount> => {
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    entered = true
    try {
      let found = await find(await wallet.ready())
      if (found.stale) {
        try {
          await wipe()
        } finally {
          // Also after a failed wipe, whose wallet has stopped.
          wallet.retry()
        }
        found = await find(await wallet.ready())
        if (found.stale)
          throw new WalletError("invariant", "the emptied PXE still holds another account")
      }
      const held = await found.open()
      if (closed) {
        held.milestones.stop()
        throw new WalletError("aborted", "the engine closed")
      }
      // No Savings moves to replay and no old versions to read: the boot sync waits on neither.
      held.milestones.mark("movesReplayed")
      held.milestones.mark("oldVersionsRead")
      batch(() => {
        opened.set(held)
        fromSignIn.set(bySignIn)
      })
      runtime = startRuntime(
        [
          deposits,
          held.activity.scan.task,
          links.task,
          settle,
          sweep,
          marks,
          held.requests.approvals,
          held.refuels,
          ...held.registration.tasks,
          held.receiveCode.task,
        ],
        {
          ...deps.runtime,
          milestones: held.milestones,
        },
      )
      return held
    } catch (e) {
      entered = false
      throw e
    }
  }
  /** The passkey a sign-up created, until the account that follows opens with it. */
  const created = heldPasskey()
  const createPasskey = async (ceremony: PasskeyCeremony | undefined, name: string) => {
    // The app signs with the passkey it creates, so it must not replace a signed-in account's.
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    const passkey = await signup.creatingPasskey((stage) =>
      deps.createPasskey(
        {
          create: (request) => (stage("passkey"), ceremony.create(request)),
          assert: (request) => (stage("confirming"), ceremony.assert(request)),
        },
        name,
      ),
    )
    // A sign-in while iOS made it: the app would sign that account's payments with this passkey.
    // iOS has saved it by now, so the refusal says so.
    if (entered)
      throw markPasskeyWritten(
        new WalletError("invariant", "an account signed in while the passkey was made"),
      )
    created.hold(passkey)
    return null
  }
  /**
   * A payment is an operation of the account's, from its request until the chain settles it. The
   * reply comes once the node has the transaction, and the next payment is refused until then: the
   * sdk holds a send until the one before it is in a block, and the app allows a signature for two
   * minutes from the tap (docs/mobile/README.md, "Signing a payment"), so a payment that waited
   * would outlast it. The app holds background time while the payment proves and the node takes
   * it: once the node has it, the chain needs nothing more of the page.
   */
  const pay = async <T extends { txHash: string }>(
    reason: BusyWork,
    flow: "send" | "paylink-create",
    summary: string,
    run: (held: OpenedAccount, operationId: string) => Promise<Paid<T>>,
  ): Promise<T> => {
    const held = signedIn()
    const { operations } = held
    await operations.ready
    // No await from this check to the gate's count, which `runOperation` raises at once.
    if (userFlowActive(deps.gate.state.get()) || operations.running.get().length > 0)
      throw new WalletError("operation.running")
    let included = Promise.resolve()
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
    void included.finally(() => {
      // The operation, the figure and the activity move only now.
      void runtime?.wake(settle)
      void runtime?.wake(held.activity.scan.task)
      void runtime?.wake(links.task)
    })
    return made as unknown as T
  }
  const handlers: Handlers = {
    blockNumber: async () => (await wallet.ready()).blockNumber(),
    async signIn(assertion) {
      const held = await enter((booted) => booted.find(assertion), true)
      const tag = held.name.get()
      return { address: held.address, ...(tag && { tag }) }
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
      pay("send", "send", `$${payment.amount} to @${payment.tag}`, (held, operationId) =>
        held.send(payment, operationId),
      ),
    voucherAvailable: async () => signedIn().voucherAvailable(),
    createPaylink: (payment) =>
      pay("createPaylink", "paylink-create", `$${payment.amount} paylink`, (held, operationId) =>
        held.createPaylink(payment, operationId),
      ),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
    async setReceiveCode(form) {
      await signedIn().receiveCode.set(form)
      return null
    },
    async clearReceiveCode() {
      await signedIn().receiveCode.clear()
      return null
    },
    async showNextCode() {
      signedIn().receiveCode.showNext()
      return null
    },
    async signupAction(action) {
      // The sign-up's own account claims its tag once open, and only the sign-up's claim runs then.
      if (entered && action.action !== "claim")
        throw new WalletError("invariant", "an account has signed in on this page")
      return signup.act(action)
    },
    async registrationAction(action) {
      const held = signedIn()
      const wake = (task: Task) => runtime?.wake(task) ?? Promise.resolve()
      // What reached the address since the last scan, before the check reads it.
      await wake(deposits)
      return held.registration.act(action, wake)
    },
    async depositAction({ action }) {
      signedIn()
      throw new WalletError("invariant", `the page serves no deposit ${action} yet`)
    },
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
      opened.get()?.receiveCode.dispose()
      for (const need of Object.values(linkNeeds)) need.close()
      account.close()
      signup.close()
      wallet.close()
    },
  }
}
