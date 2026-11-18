import { PendingTxReceipt, TxHash } from "@aztec-labs/stdlib/tx"
import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  createCatchUp,
  createMilestones,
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
  trackSubmission,
  transferScanTask,
  TxInFlightError,
  userFlowActive,
  valueOf,
  within,
  type Backoff,
  type Operations,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RuntimeDeps,
} from "@obsidion/front-core"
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
  EngineFailure,
  EngineMethod,
  EngineRequests,
  EngineState,
  PasskeyAssertion,
  ProtocolVersion,
} from "../protocol"
import type { AccountActivity } from "./activity"
import type { AccountContacts } from "./contacts"
import type { Lifecycle } from "./lifecycle"
import { heldPasskey } from "./passkeyCreation"
import type { Payments } from "./payments"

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
  /** The account's payments, each from its request until the chain settles it. */
  operations: Operations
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
  const opened = memoryStore<OpenedAccount | undefined>(undefined)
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
  /**
   * The hash of each payment whose wait for its block still runs. A node can call a transaction
   * dropped in the moment after it took it, so settling reads no receipt for one until its wait
   * ends, which wakes it.
   */
  const awaited = new Set<string>()
  const settle = operationsSettle({
    wallet: account,
    operations: {
      resolveSent: (node, at) =>
        signedIn().operations.resolveSent(
          {
            getTxReceipt: (hash) =>
              awaited.has(hash.toString())
                ? Promise.resolve(new PendingTxReceipt(hash, undefined as never))
                : node.getTxReceipt(hash),
          },
          at,
        ),
    },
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
  const milestones = createMilestones({
    catchUp: createCatchUp(),
    sinceLoad: deps.runtime.sinceLoad,
  })
  const runtime = startRuntime([deposits, transfers, links, settle, sweep, marks], {
    ...deps.runtime,
    milestones,
  })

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
    [wallet, opened, balance(), replayed, activity, contacts, deps.lifecycle.busy],
    (booted, held, read, complete, list, people, busy): EngineState => ({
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
          ...(held.tag && { tag: held.tag }),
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
   * A payment is an operation of the account's, from its request until the chain settles it. The
   * reply comes once the node has the transaction, and the next payment is refused until then: the
   * sdk holds a send until the one before it is in a block, and the app allows a signature for two
   * minutes from the tap (docs/mobile/README.md, "Signing a payment"), so a payment that waited
   * would outlast it. A request that fails once the node may hold its transaction leaves the record
   * `sent` for the chain to settle, and `lost` makes the reply when the hash alone is enough. The
   * app holds background time around the operation's run, while the payment proves and until the
   * node has it: from then the chain needs nothing more of the page.
   */
  const pay = async <T extends { txHash: string }>(
    reason: BusyWork,
    flow: "send" | "paylink-create",
    summary: string,
    run: (held: OpenedAccount, operationId: string) => Promise<T>,
    lost?: (txHash: string) => T,
  ): Promise<T> => {
    const held = signedIn()
    const { operations } = held
    await operations.ready
    // No await from this check to the gate's count, which `runOperation` raises at once:
    // `backgroundWork` starts its work before it awaits anything.
    if (userFlowActive(deps.gate.state.get()) || operations.running.get().length > 0)
      throw new WalletError("operation.running")
    /** The hash, once the node may have the transaction. */
    const sent: { txHash?: string } = {}
    const watch = (txHash: string) => {
      sent.txHash = txHash
      awaited.add(TxHash.fromString(txHash).toString())
    }
    try {
      return await deps.lifecycle.backgroundWork(reason, () =>
        runOperation(
          { operations, page: { prover: deps.gate, now: deps.runtime.now } },
          { operationId: nextOperationId(flow), flow, summary },
          async (op) => {
            const submission = trackSubmission(deps.gate.progress, op.operationId)
            try {
              const paid = await run(held, op.operationId)
              watch(paid.txHash)
              op.leaveToChain(paid.txHash)
              return paid
            } catch (err) {
              const reached = await submission.survived(held.node)
              if (!reached) throw err
              watch(reached)
              throw new TxInFlightError(reached, err)
            } finally {
              submission.stop()
            }
          },
        ),
      )
    } catch (err) {
      if (err instanceof TxInFlightError && lost) return lost(err.txHash)
      throw err
    } finally {
      const { txHash } = sent
      if (txHash)
        void held.included(txHash).finally(() => {
          awaited.delete(TxHash.fromString(txHash).toString())
          // The operation, the figure and the activity move only now.
          void runtime.wake(settle)
          balance().refresh()
          void runtime.wake(transfers)
          void runtime.wake(links)
        })
    }
  }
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
        const held = await found.open()
        opened.set(held)
        return { address: held.address, ...(held.tag && { tag: held.tag }) }
      } catch (e) {
        entered = false
        throw e
      }
    },
    async signOut() {
      runtime.stop()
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
      pay(
        "send",
        "send",
        `$${payment.amount} to @${payment.tag}`,
        (held, operationId) => held.send(payment, operationId),
        (txHash) => ({ txHash }),
      ),
    createPaylink: (payment) =>
      pay("createPaylink", "paylink-create", `$${payment.amount} paylink`, (held, operationId) =>
        held.createPaylink(payment, operationId),
      ),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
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
      milestones.stop()
      account.close()
      wallet.close()
    },
  }
}
