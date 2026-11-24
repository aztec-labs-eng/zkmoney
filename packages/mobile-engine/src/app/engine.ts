import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { bestEffort, bestEffortSync, toFailure, WalletError } from "@obsidion/core/errors"
import {
  createCatchUp,
  createMilestones,
  derived,
  liveStore,
  memoryStore,
  normalizeTag,
  service,
  serviceStatus,
  startRuntime,
  task,
  transferScanTask,
  valueOf,
  within,
  type Backoff,
  type Operations,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type Runtime,
  type RuntimeDeps,
  type Withdrawals,
} from "@obsidion/front-core/headless"
import {
  PasskeyPolicyError,
  decodeUserHandle,
  hexToBytes,
  passkeyWritten,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import { nextOperationId } from "@obsidion/sdk"
import {
  interruptedSweep,
  operationsSettle,
  provingMarks,
} from "@obsidion/wallet-features/engine/operations/operationsTasks"
import { runOperation, type OperationFlow } from "@obsidion/wallet-features/operations/operations"
import { recordedCeremony } from "../platform/passkeyCeremony"
import type {
  AppEvent,
  BusyWork,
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
import type { AccountActivity } from "./activity"
import type { AccountContacts } from "./contacts"
import type { Lifecycle } from "./lifecycle"
import { heldPasskey } from "./passkeyCreation"
import { paying, type Inclusion, type PaymentStage } from "./paymentStage"
import type { PaymentOperation, Payments } from "./payments"
import { unreachable } from "./reach"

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
  tag?: string
  /**
   * Stores in the PXE the deposits the chain holds for the account, which a PXE that never held
   * them lacks. It awaits `reread` once a deposit is stored, before it records the deposit.
   */
  replayDeposits(signal: AbortSignal, reread: () => Promise<void>): Promise<DepositPass>
  balance(): Promise<AccountBalance>
  activity: AccountActivity
  contacts: AccountContacts
  /** The account's operations: each payment is one, from its request until the chain ends it. */
  operations: Operations
  /** The account's withdrawals, which front-core's sweep of interrupted operations reads too. */
  withdrawals: Withdrawals
}

/** The account a passkey's answer opens, before it joins the PXE. */
export interface FoundAccount {
  /** The PXE holds another account's data, which this account must not join. */
  stale: boolean
  /** The account's tag, when the passkey carries it. */
  tag?: string
  /** The bare form of `typed` when it is the account's tag, undefined when it is not. */
  name(typed: string): string | undefined
  /** Registers the account in the PXE, named `tag`. */
  open(tag: string): Promise<OpenedAccount>
}

/** What the engine needs of the wallet once it has booted. */
export interface BootedWallet
  extends Required<Pick<EngineState, "store" | "rollupAddress" | "identity">> {
  /** The node, whose receipts end the account's sent operations. */
  node: Pick<AztecNode, "getTxReceipt">
  blockNumber(): Promise<number>
  find(assertion: PasskeyAssertion): Promise<FoundAccount>
  /** Closes the PXE's store and the wallet's. A second call does nothing. */
  stop(): Promise<void>
}

export interface EngineDeps {
  build: string
  network: string
  threads: boolean
  prover: EngineState["prover"]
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
  /**
   * The page's one prover. The wallet's sends take its turns, each payment runs as one of its user
   * flows, and its stages mark the payment's operation.
   */
  pageProver: Prover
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

const PROTOCOL: ProtocolVersion = 3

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

/** The flow each payment's operation names. */
const FLOWS = { send: "send", createPaylink: "paylink-create" } as const satisfies Record<
  BusyWork,
  OperationFlow
>

/** A closed passkey sheet sent nothing, so its payment's operation goes. */
const cancelled = (e: unknown) => toFailure(e).code === "aborted"

/**
 * How the operation `operationId` ended, once front-core's receipt pass ended it: in a block, or
 * dropped, which the pass also calls a transaction that reverted in its block.
 */
function endOf(operations: Pick<Operations, "view">, operationId: string): Promise<Inclusion> {
  return new Promise((resolve) => {
    let stop = () => {}
    const check = () => {
      const state = operations.view.get().records.find((r) => r.operationId === operationId)?.state
      if (state !== "settled" && state !== "failed") return
      stop()
      resolve(state === "settled" ? "mined" : "dropped")
    }
    stop = operations.view.subscribe(check)
    check()
  })
}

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

// A balance poll republishes an equal value, which the app need not hear again.
const sameState = (a: EngineState, b: EngineState) => JSON.stringify(a) === JSON.stringify(b)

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
  /** The last pass stored every deposit, and the balance was read since the last one stored. */
  const replayed = memoryStore(false)
  const balance = deps.query<[], AccountBalance>("balance", {
    load: async (signal) => (await account.ready(signal)).balance(),
    poll: BALANCE_MS,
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
  const milestones = createMilestones({
    catchUp: createCatchUp(),
    sinceLoad: deps.runtime.sinceLoad,
  })
  const runtime = startRuntime([deposits, transfers, links], { ...deps.runtime, milestones })
  /** The page starts no payment before this, so an operation one started earlier ended with it. */
  const startedAt = deps.runtime.now()
  /** The signed-in account's operation tasks, from its sign-in until the page closes. */
  let operating: Runtime | undefined
  const operate = ({ operations, withdrawals }: OpenedAccount) => {
    operating = startRuntime(
      [
        provingMarks(deps.pageProver.progress, operations),
        operationsSettle({ wallet, operations }),
        interruptedSweep({
          wallet,
          withdrawals,
          operations,
          activeSince: () => startedAt,
          now: deps.runtime.now,
        }),
      ],
      { ...deps.runtime, milestones },
    )
  }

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

  const state = derived(
    [
      wallet,
      opened,
      openedAt,
      signingIn,
      balance(),
      replayed,
      activity,
      contacts,
      deps.lifecycle.busy,
      prefs,
      deps.payment.payment,
    ],
    (booted, held, at, entering, read, complete, list, people, busy, set, paid): EngineState => ({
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
      ...(entering && { signIn: entering }),
      ...(held && {
        account: {
          address: held.address,
          ...(held.tag && { tag: held.tag }),
          ...(at !== undefined && { openedAt: at }),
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
  /** The sign-in at `needsTag`: how its account names a typed tag, and the way on from there. */
  let naming:
    | {
        name: FoundAccount["name"]
        named(tag: string): void
        cancelled(e: WalletError): void
      }
    | undefined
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
   * Runs a payment as one of the account's operations, from its request until front-core's receipt
   * pass ends its transaction. The page takes no other payment meanwhile, as the payment's stage
   * says: the sdk holds a send until the one before it is in a block, and the app allows a signature
   * for two minutes from its request (docs/mobile/README.md, "Signing a payment"). The app holds
   * background time while the payment proves and the node takes it: once the node has it, the chain
   * needs nothing more of the page. The payment's stage follows its operation to its block.
   */
  const pay = async <T extends { txHash: string }>(
    reason: BusyWork,
    { amount, tag }: { amount: string; tag?: string },
    run: (held: OpenedAccount, op: PaymentOperation) => Promise<T>,
  ): Promise<T> => {
    const held = signedIn()
    if (paying(deps.payment.payment.get())) throw new WalletError("operation.running")
    const payee = typeof tag === "string" ? normalizeTag(tag) : null
    deps.payment.hear({ kind: "begin", work: reason, amount, ...(payee && { tag: payee }) })
    const flow = FLOWS[reason]
    const operationId = nextOperationId(flow)
    const session = {
      operations: held.operations,
      page: { prover: deps.pageProver, now: deps.runtime.now },
    }
    const summary = payee ? `${amount} to @${payee}` : `Paylink for ${amount}`
    try {
      const made = await deps.lifecycle.backgroundWork(reason, () =>
        runOperation(session, cancelled, { operationId, flow, summary }, async (op) => {
          const made = await run(held, op)
          // The node has the transaction, so front-core's receipt pass ends the operation.
          op.leaveToChain(made.txHash)
          return made
        }),
      )
      deps.payment.hear({ kind: "sent", txHash: made.txHash })
      void endOf(held.operations, operationId).then(async (inclusion) => {
        // The figure and the activity move only now. The app hears the block with the figure
        // after it, or without it once that read fails or runs past a poll.
        balance().refresh()
        void runtime.wake(transfers)
        void runtime.wake(links)
        await bestEffort("balance.unread", within(balance().read(), "balance", { ms: BALANCE_MS }))
        deps.payment.hear({ kind: "included", txHash: made.txHash, inclusion })
      })
      return made
    } catch (e) {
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
        const { name } = found
        // Only the tag's hash is on chain, so a passkey that carries none of it waits for the
        // person, before anything deletes another account's data.
        const tag =
          found.tag ??
          (await new Promise<string>((named, cancelled) => {
            naming = { name, named, cancelled }
            step("needsTag")
          }))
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
        const held = await found.open(tag)
        openedAt.set(deps.runtime.now())
        opened.set(held)
        operate(held)
        return { address: held.address, ...(held.tag && { tag: held.tag }) }
      } catch (e) {
        entered = false
        throw e
      } finally {
        naming = undefined
        signingIn.set(undefined)
      }
    },
    async signInAction(params) {
      const waiting = naming
      if (!waiting) throw new WalletError("invariant", "no sign-in waits for a tag")
      if (params.action === "cancel") {
        naming = undefined
        waiting.cancelled(new WalletError("aborted", "the sign-in was cancelled at its tag"))
        return null
      }
      const tag = waiting.name(params.tag)
      if (!tag) {
        const at = signingIn.get()
        if (at) signingIn.set({ ...at, wrongTag: params.tag })
        return null
      }
      naming = undefined
      waiting.named(tag)
      return null
    },
    async signOut() {
      runtime.stop()
      operating?.stop()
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
    send: (payment) => pay("send", payment, (held, op) => held.send(payment, op)),
    createPaylink: (payment) =>
      pay("createPaylink", payment, (held, op) => held.createPaylink(payment, op)),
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
      runtime.stop()
      operating?.stop()
      milestones.stop()
      account.close()
      wallet.close()
    },
  }
}
