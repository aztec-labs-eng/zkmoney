import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  batch,
  derived,
  liveStore,
  memoryStore,
  operationsSettle,
  provingMarks,
  runOperation,
  service,
  serviceStatus,
  startRuntime,
  task,
  transferScanTask,
  userFlowActive,
  valueOf,
  within,
  type Backoff,
  type Database,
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
  EngineFailure,
  EngineMethod,
  EngineRequests,
  EngineState,
  PasskeyAssertion,
  ProtocolVersion,
} from "../protocol"
import type { AccountActivity } from "./activity"
import type { ClaimTag } from "./claim"
import type { AccountContacts } from "./contacts"
import { heldPasskey } from "./passkeyCreation"
import type { Paid, Payments } from "./payments"
import type { AccountRegistration } from "./registration"
import { keptAnswers } from "./signIn"
import { openSignup, type RegistrationAsks } from "./signup"

/** How a pass over an account's deposits ended. */
export type DepositPass =
  /** The PXE holds every deposit the chain holds for the account. */
  | "stored"
  /** A swept deposit has not reached L2, so a later pass stores it. */
  | "settling"
  /** A part of the pass failed or gave up. */
  | "short"

export interface AccountBalance {
  atomic: bigint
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
  balance(): Promise<AccountBalance>
  activity: AccountActivity
  contacts: AccountContacts
  /** The account's payments, each from its request until the chain settles it. */
  operations: Operations
  milestones: Milestones
  /** Where a sent payment's receipt is read. */
  node: ObsidionWallet["node"]
  /** Claims a tag for the account at the claim server, and files the registration it starts. */
  claim: ClaimTag
  /** The account's registration, which carries a claimed tag until it is the account's. */
  registration: AccountRegistration
  /** The tag the claim ledger holds for the account, when no deposit has registered one yet. */
  reserved?: string
}

/** The account a passkey's answer opens, before it joins the PXE. */
export interface FoundAccount {
  /** The PXE holds another account's data, which this account must not join. */
  stale: boolean
  /**
   * Set when the passkey carries none of the account's tags, which the person types: the account
   * under that tag. A tag that isn't the account's fails with `onboarding.tagMismatch`.
   */
  withTag?(tag: string): FoundAccount
  /** Registers the account in the PXE. */
  open(): Promise<OpenedAccount>
}

/** What the engine needs of the wallet once it has booted. */
export interface BootedWallet
  extends Required<Pick<EngineState, "store" | "rollupAddress" | "identity">> {
  blockNumber(): Promise<number>
  /** `earlier` is the same passkey's answer before, when that one found no key on Ethereum. */
  find(assertion: PasskeyAssertion, earlier?: PasskeyAssertion): Promise<FoundAccount>
  /** The claim server and the bridge a sign-up draws and checks its tag with. */
  names: NamePage
  /** The scope of the wallet's store that keeps a sign-up across the app's close. */
  signupStore: Database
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
const BALANCE_MS = 15_000
const BALANCE_RETRY: Backoff = { baseMs: 4_000, maxMs: 60_000 }
/** A link's claim is someone else's transaction, which only a pass over the links finds. */
const LINKS_MS = 60_000
const LINKS_BACKOFF: Backoff = { baseMs: 15_000, maxMs: 300_000 }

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

// A balance poll republishes an equal value, which the app need not hear again.
const sameState = (a: EngineState, b: EngineState) => JSON.stringify(a) === JSON.stringify(b)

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
  /** A sign-in's account while the person types the tag its passkey doesn't carry. */
  const awaiting = memoryStore<
    | {
        withTag: NonNullable<FoundAccount["withTag"]>
        confirming?: true
        refusal?: "tagMismatch"
        failure?: EngineFailure
      }
    | undefined
  >(undefined)
  const account = service(
    "account",
    { from: [wallet], when: derived([opened], (held) => held !== undefined), retry: "manual" },
    async () => signedIn(),
  )
  /** The last pass stored every deposit, and the balance was read since the last one stored. */
  const replayed = memoryStore(false)
  const balance = deps.query<[], AccountBalance>("balance", {
    load: async (signal) => {
      const held = await account.ready(signal)
      const read = await held.balance()
      held.milestones.mark("firstBalance")
      return read
    },
    poll: BALANCE_MS,
    stale: BALANCE_MS,
    retry: BALANCE_RETRY,
  })
  const deposits = task("deposits", {
    needs: { account },
    every: DEPOSITS_MS,
    backoff: DEPOSITS_BACKOFF,
    async run({ account: held, signal }) {
      const reread = async () => {
        // The figure shown predates the deposit just stored, until this read lands.
        replayed.set(false)
        balance().refresh()
        await within(balance().read(signal), "balance", { signal })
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
  const transfers = transferScanTask({ account }, (pass, { account: held }) =>
    held.activity.scan(pass),
  )
  const links = task("paylinks", {
    needs: { account },
    every: LINKS_MS,
    backoff: LINKS_BACKOFF,
    async run({ account: held, signal }) {
      await within(held.activity.links(signal), "paylinks", { signal })
    },
  })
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

  /** A list of the signed-in account's, from its sign-in on. */
  const listOf = <T>(pick: (held: OpenedAccount) => ReadonlyStore<T>) =>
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
  const activity = listOf((held) => held.activity.list)
  const contacts = listOf((held) => held.contacts.list)
  const name = listOf((held) => held.name)
  const registration = listOf((held) => held.registration.state)

  const state = derived(
    [
      wallet,
      opened,
      fromSignIn,
      balance(),
      replayed,
      activity,
      contacts,
      signup.state,
      name,
      registration,
      awaiting,
    ],
    (
      booted,
      held,
      signedInHere,
      read,
      complete,
      list,
      people,
      signingUp,
      named,
      registering,
      waiting,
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
      ...(held && {
        account: {
          address: held.address,
          ...(named && { tag: named }),
          ...(read.status === "ready" && {
            balance: {
              atomic: read.value.atomic.toString(),
              decimals: read.value.decimals,
              symbol: read.value.symbol,
              // A figure whose last read failed may predate a stored deposit.
              complete: complete && read.error === undefined,
            },
          }),
          ...(list && { activity: list }),
          ...(people && { contacts: people }),
        },
      }),
      ...(waiting && {
        signIn: {
          step: "needsTag",
          confirming: waiting.confirming === true,
          ...(waiting.refusal && { refusal: waiting.refusal }),
          ...(waiting.failure && { failure: waiting.failure }),
        },
      }),
      ...(!signedInHere && { signup: signingUp }),
      ...(registering && { registration: registering }),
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
   * Opens `found` in this page's PXE and starts the page's tasks over it. A sign-up that never paid
   * claims its reserved tag again first, as the web wallet's sign-in does, and the registration
   * carries it from there.
   */
  const opening = async (found: FoundAccount, bySignIn: boolean): Promise<OpenedAccount> => {
    const held = await found.open()
    try {
      if (!closed && held.reserved)
        await held.claim({ tag: held.reserved, asks: deps.asks }, () => undefined)
      if (closed) throw new WalletError("aborted", "the engine closed")
    } catch (e) {
      held.milestones.stop()
      throw e
    }
    batch(() => {
      opened.set(held)
      fromSignIn.set(bySignIn)
      awaiting.set(undefined)
    })
    runtime = startRuntime(
      [deposits, transfers, links, settle, sweep, marks, ...held.registration.tasks],
      {
        ...deps.runtime,
        milestones: held.milestones,
      },
    )
    return held
  }
  /**
   * Opens the account `find` names, in this page's PXE, which is emptied first when it holds
   * another's. An account whose passkey carries none of its tags waits for the person to type it,
   * and opens with `confirmTag`: none opens here.
   */
  const enter = async (
    find: (booted: BootedWallet) => Promise<FoundAccount>,
    bySignIn: boolean,
  ): Promise<OpenedAccount | undefined> => {
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    entered = true
    try {
      // A new lookup drops the account an earlier one left waiting for its tag.
      awaiting.set(undefined)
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
      if (found.withTag) {
        if (closed) throw new WalletError("aborted", "the engine closed")
        entered = false
        awaiting.set({ withTag: found.withTag })
        return undefined
      }
      return await opening(found, bySignIn)
    } catch (e) {
      entered = false
      throw e
    }
  }
  const answers = keptAnswers()
  /** The passkey a sign-up created, until the account that follows opens with it. */
  const created = heldPasskey()
  const createPasskey = async (ceremony: PasskeyCeremony | undefined, name: string) => {
    // The app signs with the passkey it creates, so it must not replace a signed-in account's.
    if (entered) throw new WalletError("invariant", "an account has signed in on this page")
    if (!ceremony) throw new WalletError("invariant", "no app to ask for a passkey")
    // The app then signs with the new passkey, so a sign-in's account must not open after it.
    awaiting.set(undefined)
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
   * would outlast it.
   */
  const pay = async <T extends { txHash: string }>(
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
        const { included: inBlock, ...paid } = await run(held, op.operationId)
        included = inBlock
        op.leaveToChain(paid.txHash)
        return paid
      },
    )
    void included.finally(() => {
      // The operation, the figure and the activity move only now.
      void runtime?.wake(settle)
      balance().refresh()
      void runtime?.wake(transfers)
      void runtime?.wake(links)
    })
    return made as unknown as T
  }
  const handlers: Handlers = {
    blockNumber: async () => (await wallet.ready()).blockNumber(),
    async signIn(assertion) {
      // A PXE emptied for this account boots the wallet again, and its lookup keeps the answer.
      const held = await answers(assertion, (earlier) =>
        enter((booted) => booted.find(assertion, earlier), true),
      )
      if (!held) return { needsTag: true }
      signup.end()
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
      pay("send", `$${payment.amount} to @${payment.tag}`, (held, operationId) =>
        held.send(payment, operationId),
      ),
    createPaylink: (payment) =>
      pay("paylink-create", `$${payment.amount} paylink`, (held, operationId) =>
        held.createPaylink(payment, operationId),
      ),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
    async signInAction(action) {
      const waiting = awaiting.get()
      if (!waiting || waiting.confirming)
        throw new WalletError("invariant", "no sign-in waits for its tag")
      if (action.action === "cancel") {
        awaiting.set(undefined)
        return null
      }
      const { withTag } = waiting
      let found: FoundAccount
      try {
        found = withTag(action.tag)
      } catch (e) {
        if (!(e instanceof WalletError && e.code === "onboarding.tagMismatch")) throw e
        awaiting.set({ withTag, refusal: "tagMismatch" })
        return null
      }
      // A sign-in or a sign-up that opened an account meanwhile would have dropped this one.
      entered = true
      awaiting.set({ withTag, confirming: true })
      try {
        await opening(found, true)
      } catch (e) {
        entered = false
        if (closed) throw e
        awaiting.set({ withTag, failure: failureOf(e) })
        return null
      }
      signup.end()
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
    close() {
      closed = true
      awaiting.set(undefined)
      runtime?.stop()
      opened.get()?.milestones.stop()
      account.close()
      signup.close()
      wallet.close()
    },
  }
}
