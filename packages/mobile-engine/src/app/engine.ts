import { toFailure, WalletError } from "@obsidion/core/errors"
import {
  batch,
  createCatchUp,
  createMilestones,
  derived,
  liveStore,
  memoryStore,
  service,
  serviceStatus,
  startRuntime,
  task,
  transferScanTask,
  valueOf,
  within,
  type Backoff,
  type NamePage,
  type QueryFactory,
  type ReadonlyStore,
  type RuntimeDeps,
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
import type { AccountContacts } from "./contacts"
import { heldPasskey } from "./passkeyCreation"
import type { Paid, Payments } from "./payments"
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
  tag?: string
  /**
   * Stores in the PXE the deposits the chain holds for the account, which a PXE that never held
   * them lacks. It awaits `reread` once a deposit is stored, before it records the deposit.
   */
  replayDeposits(signal: AbortSignal, reread: () => Promise<void>): Promise<DepositPass>
  balance(): Promise<AccountBalance>
  activity: AccountActivity
  contacts: AccountContacts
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
          throw new WalletError("invariant", "the passkey carries another name than the chosen tag")
        opened.set(await enter((booted) => booted.create(passkey)))
      } catch (e) {
        // iOS made the passkey once, so another try opens the same one.
        created.hold(passkey)
        throw e
      }
    },
  })
  const opened = memoryStore<OpenedAccount | undefined>(undefined)
  /** The account came from a sign-in, which ends the sign-up. */
  const fromSignIn = memoryStore(false)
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
  const milestones = createMilestones({
    catchUp: createCatchUp(),
    sinceLoad: deps.runtime.sinceLoad,
  })
  const runtime = startRuntime([deposits, transfers, links], { ...deps.runtime, milestones })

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
    [wallet, opened, fromSignIn, balance(), replayed, activity, contacts, signup.state],
    (booted, held, signedInHere, read, complete, list, people, signingUp): EngineState => ({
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
      ...(!signedInHere && { signup: signingUp }),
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
  /** The account `find` names, in this page's PXE, which is emptied first when it holds another's. */
  const enter = async (find: (booted: BootedWallet) => Promise<FoundAccount>) => {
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
      return await found.open()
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
   * From a payment's request until its transaction is in a block. The sdk holds a send until
   * the one before it is, and the app allows a signature for two minutes from the tap
   * (docs/mobile/README.md, "Signing a payment"), so a payment that waited would outlast it.
   */
  let paying = false
  const pay = async <T>(run: (held: OpenedAccount) => Promise<Paid<T>>): Promise<T> => {
    const held = signedIn()
    if (paying) throw new WalletError("operation.running")
    paying = true
    try {
      const { included, ...made } = await run(held)
      void included.finally(() => {
        paying = false
        // The figure and the activity move only now.
        balance().refresh()
        void runtime.wake(transfers)
        void runtime.wake(links)
      })
      return made as unknown as T
    } catch (e) {
      paying = false
      throw e
    }
  }
  const handlers: Handlers = {
    blockNumber: async () => (await wallet.ready()).blockNumber(),
    async signIn(assertion) {
      const held = await enter((booted) => booted.find(assertion))
      batch(() => {
        opened.set(held)
        fromSignIn.set(true)
      })
      return { address: held.address, ...(held.tag && { tag: held.tag }) }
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
    send: (payment) => pay((held) => held.send(payment)),
    createPaylink: (payment) => pay((held) => held.createPaylink(payment)),
    createRequestLink: async (request) => signedIn().createRequestLink(request),
    async signupAction(action) {
      if (entered) throw new WalletError("invariant", "an account has signed in on this page")
      return signup.act(action)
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
      runtime.stop()
      milestones.stop()
      account.close()
      signup.close()
      wallet.close()
    },
  }
}
