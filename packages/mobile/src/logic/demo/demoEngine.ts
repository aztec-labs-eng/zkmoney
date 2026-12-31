import type {
  ActivityItem,
  BusyWork,
  EngineContact,
  EngineL1Wallet,
  EngineFailure,
  EngineMethod,
  EngineReply,
  EngineRequests,
  PaymentRunningStep,
  StoreName,
  WithdrawNetwork,
  WithdrawSpeedOffer,
} from "@obsidion/mobile-engine/protocol"
import type {
  EngineClient,
  EngineStore,
  RememberedAccount,
  UnlockMethod,
  WalletAccount,
  WalletState,
} from "../engineClient/engineClient.ts"
import { openRequestLink } from "../activity/activity.ts"
import type { EnginePayment } from "../payment/payment.ts"
import { createReports } from "../report/report.ts"
import { networkCoin, shortAddress } from "../withdraw/withdraw.ts"
import { copy } from "./demo.copy.ts"
import { withRow } from "./demoRow.ts"
import { demoTag, readDemoScan } from "./demoScan.ts"
import {
  atomicOf,
  DECIMALS,
  demoAsks,
  demoChats,
  demoNotices,
  demoLink,
  demoState,
  type DemoAsk,
  FAILING_TAG,
  figureOf,
  PEOPLE,
  recentTags,
  titleOf,
} from "./demoState.ts"

/** The chains the demo's withdrawals land on beside Ethereum. */
const DEMO_NETWORKS: WithdrawNetwork[] = [
  {
    chainId: 8453,
    name: "Base",
    coins: [
      { symbol: "USDC", label: "USDC" },
      { symbol: "USDT", label: "USDT" },
    ],
  },
  {
    chainId: 42161,
    name: "Arbitrum",
    coins: [
      { symbol: "USDC", label: "USDC" },
      { symbol: "USDT", label: "USDT0" },
    ],
  },
  { chainId: 9745, name: "Plasma", coins: [{ symbol: "USDT", label: "USDT0" }] },
]

/**
 * The steps a demo payment runs, each on a timer. Its passkey step is a simulated approval: no
 * passkey is asked, and nothing signs.
 */
export const STEPS: readonly (readonly [PaymentRunningStep, number])[] = [
  ["preparing", 1_200],
  ["passkey", 2_000],
  ["proving", 2_500],
  ["sending", 1_000],
]

/** How long after the node would have a demo payment it lands in a block. */
export const SETTLE_MS = 5_000

/** The demo's phone remembers no account: the demo opens its own, and leaves none behind. */
const NONE_REMEMBERED: readonly RememberedAccount[] = []

/** How long a demo paylink can be claimed, were it real. */
const CLAIMABLE_MS = 7 * 86_400_000

/** The tokens the demo's deposit address takes. Its deposits never arrive: it reads no chain. */
const DEMO_TOKENS = [
  {
    address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
  },
  {
    address: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
  },
  {
    address: "0x6b175474e89094c44da98b954eedeac495271d0f",
    symbol: "DAI",
    name: "Dai",
    decimals: 18,
  },
]

/** The newest block, which nothing in the demo reads. */
const BLOCK = 1_024

/** A withdrawal's fee in the demo: $0.05. */
const DEMO_WITHDRAW_FEE = BigInt("50000000000000000")
/** A fast withdrawal's prover tip in the demo: $0.50. */
const DEMO_FASTER_TIP = BigInt("500000000000000000")
const DEMO_FASTER_OFFER: WithdrawSpeedOffer = {
  loading: false,
  standardEtaSeconds: 2_400,
  faster: {
    proverTip: DEMO_FASTER_TIP.toString(),
    etaSeconds: 180,
    settled: false,
  },
}
const DEMO_FASTER_STORE: EngineStore<WithdrawSpeedOffer> = {
  get: () => DEMO_FASTER_OFFER,
  subscribe: () => () => {},
}
const EMPTY_STORE: EngineStore<undefined> = {
  get: () => undefined,
  subscribe: () => () => {},
}
/** From the balance's decimals to USDC's and USDT's six. Built from text, as `**` can't be. */
const TO_SIX_DECIMALS = BigInt(`1${"0".repeat(DECIMALS - 6)}`)
/** What another chain's bridge takes in the demo: $1. */
const DEMO_BRIDGE_FEE = BigInt("1000000000000000000")
const CENT = BigInt("10000000000000000")
/** A fast tip as the app sends it: absent or unreadable is none. */
const demoTip = (tip?: string) => (tip && /^\d+$/.test(tip) ? BigInt(tip) : 0n)

/** What the demo refuses: a sign-in, a sign-out and a passkey, which would reach a real account. */
export const REFUSED: EngineFailure = {
  code: "demo.refused",
  detail: "the demo holds no account and asks for no passkey",
}

/** The demo's time: its payment steps wait on it, and a test drives it. */
export interface DemoClock {
  now(): number
  wait(ms: number): Promise<void>
}

const realClock: DemoClock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

class Refusal extends Error {
  failure: EngineFailure
  constructor(failure: EngineFailure) {
    super(failure.code)
    this.failure = failure
  }
}

function refuse(code: string, detail: string): never {
  throw new Refusal({ code, detail })
}

function refused(): never {
  throw new Refusal(REFUSED)
}

type Handlers = {
  [M in EngineMethod]: (params: EngineRequests[M]["params"]) => Promise<EngineRequests[M]["result"]>
}

/** A contact as the user saved them, no longer one the wallet filed. */
const saved = ({ tag, name, address }: EngineContact): EngineContact => ({ tag, name, address })

/**
 * The wallet as the screens read it, for the demo: a sample account served from memory. It takes
 * no native module, so it can't reach the signer or the phone's storage, and it makes no network
 * call. A payment runs its steps on timers and moves the balance and the activity once it lands.
 * `unlockMethod` is how the phone checks its owner, which Settings names on its switch.
 */
export function createDemoEngineClient(
  clock: DemoClock = realClock,
  unlockMethod: () => UnlockMethod | undefined = () => undefined,
): EngineClient {
  const start = clock.now()
  let state: WalletState = demoState(start)
  /** The requests in the chats, which the page would read from its store. */
  let asks: DemoAsk[] = demoAsks(start)
  /** The requests seen in Notifications, and the ones cleared there. */
  const marks = { read: new Set<string>(), cleared: new Set<string>() }
  /** Notifications is open: leaving it marks the requests it listed read. */
  let notificationsShown = false
  /** A payment runs until it lands or fails: the page takes one at a time. */
  let paying = false
  /** Payments begun and links made so far, which number the next. */
  let made = 0
  /** Each request link the demo made, by its id. */
  const requestLinks = new Map<string, string>()
  const listeners = new Set<() => void>()
  const set = (next: WalletState) => {
    state = next
    for (const listener of listeners) listener()
  }
  const account = () => state.account as Required<WalletAccount>
  /** Changes the account, and draws the chats and the requests in Notifications again. */
  const setAccount = (change: (current: Required<WalletAccount>) => WalletAccount) => {
    const next = change(account())
    set({
      ...state,
      account: {
        ...next,
        chats: demoChats(next.activity?.items ?? [], asks, clock.now()),
        notifications: { items: [], requests: demoNotices(asks, marks) },
      },
    })
  }
  /** Changes an open request, or removes it: false when no open one has that id and direction. */
  const changeAsk = (
    id: string,
    incoming: boolean,
    change: (ask: DemoAsk) => DemoAsk | undefined,
  ) => {
    const ask = asks.find((a) => a.id === id && a.incoming === incoming && a.status === "open")
    if (!ask) return false
    const next = change(ask)
    asks = asks.flatMap((a) => (a !== ask ? [a] : next ? [next] : []))
    return true
  }
  const setContacts = (change: (all: readonly EngineContact[]) => EngineContact[]) =>
    setAccount((current) => {
      const all = change(current.contacts.all)
      return {
        ...current,
        contacts: { ...current.contacts, all, recent: recentTags(current.activity.items, all) },
      }
    })
  const setL1Wallets = (change: (l1Wallets: readonly EngineL1Wallet[]) => EngineL1Wallet[]) =>
    setAccount((current) => ({
      ...current,
      contacts: { ...current.contacts, l1Wallets: change(current.contacts.l1Wallets) },
    }))
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const file = (tag: string, address: string) =>
    setContacts((all) =>
      all.some((c) => c.tag === tag)
        ? all.map((c) => (c.tag === tag ? saved(c) : c))
        : [...all, { tag, name: copy.names[tag] ?? tag, address }],
    )
  /** The demo's payment, which the app derives from the page's run and its Operation. */
  let payment: EnginePayment | undefined
  const paymentListeners = new Set<() => void>()
  const step = (next: EnginePayment | undefined) => {
    payment = next
    for (const listener of paymentListeners) listener()
  }
  const paymentStore: EngineStore<EnginePayment> = {
    get: () => payment,
    subscribe(listener) {
      paymentListeners.add(listener)
      return () => void paymentListeners.delete(listener)
    },
  }

  /** A demo payment's steps until the node would have it, each on its timer. */
  const walk = async (about: Omit<EnginePayment, "step" | "since">) => {
    for (const [running, ms] of STEPS) {
      step({ ...about, step: running, since: clock.now() })
      await clock.wait(ms)
    }
  }
  const hashOf = (id: number) => `0x${"de70".repeat(15)}${id.toString(16).padStart(4, "0")}`

  /** Runs a payment's steps until the node would have it, and lands it a while after. */
  const pay = async (
    kind: BusyWork,
    { amount, note, requestId }: { amount: string; note?: string; requestId?: string },
    /** Whom it pays: a tag, a withdrawal's address and chain, or nobody for a paylink. */
    to: { tag?: string; address?: string; chainId?: number },
    listed: (at: number, id: number) => ActivityItem,
    /** A paylink's link, which the payment carries from its start, as the page's does. */
    link?: (id: number) => string,
  ) => {
    if (paying) refuse("operation.running", "a demo payment is on its way")
    const atomic = atomicOf(amount)
    if (!atomic) refuse("invariant", `"${amount}" is not an amount above zero`)
    if (atomic > BigInt(account().balance.atomic))
      refuse("tx.failed", "the demo account holds less than that")
    paying = true
    const id = ++made
    const about = {
      kind,
      amount,
      ...to,
      ...(requestId && { requestId }),
      ...(link && { url: link(id) }),
    }
    await walk(about)
    if (to.tag === FAILING_TAG) {
      paying = false
      const failure = { code: "tx.failed", detail: `the demo fails every payment to @${to.tag}` }
      step({ ...about, step: "failed", since: clock.now(), during: "sending", failure })
      throw new Refusal(failure)
    }
    const txHash = hashOf(id)
    const url = kind === "createPaylink" ? demoLink("paylink", id) : undefined
    step({ ...about, ...(url && { url }), step: "sent", since: clock.now(), txHash })
    void clock.wait(SETTLE_MS).then(() => {
      paying = false
      // The activity lists it now, and its items carry no transaction for Wallet to match the
      // payment to, so the payment goes as its row arrives.
      step(undefined)
      setAccount((current) => {
        const item = listed(clock.now(), id)
        const items = [withRow({ ...item, ...(note && { note }) }), ...current.activity.items]
        return {
          ...current,
          balance: { ...current.balance, atomic: String(BigInt(current.balance.atomic) - atomic) },
          activity: { ...current.activity, items },
          contacts: { ...current.contacts, recent: recentTags(items, current.contacts.all) },
        }
      })
    })
    return { txHash, id }
  }

  const handlers: Handlers = {
    blockNumber: async () => BLOCK,
    signIn: async () => refused(),
    reopen: async () => refused(),
    phoneKeySignIn: async () => refused(),
    signInAction: async () => refused(),
    signOut: async () => refused(),
    createPasskey: async () => refused(),
    createPasskeyFromRecord: async () => refused(),
    signUp: async () => refused(),
    signUpAction: async () => refused(),
    signUpOffered: async () => null,
    async findTag({ tag: typed }) {
      const tag = demoTag(typed) ?? refuse("name.invalid", `"${typed}" is not a name`)
      if (tag === account().tag) return { tag, payable: true, address: account().address }
      const found = PEOPLE.find((p) => p.tag === tag)
      return found ? { tag, payable: true, address: found.address } : { tag, payable: false }
    },
    async send(payment) {
      const payee = PEOPLE.find((p) => p.tag === demoTag(payment.tag))
      if (!payee) refuse("contact.unregistered", `nobody in the demo is @${payment.tag}`)
      const { txHash } = await pay("send", payment, { tag: payee.tag }, (ts, id) => ({
        id: `demo-sent-${id}`,
        ts,
        direction: "out",
        pending: false,
        title: titleOf(payee.tag),
        amount: figureOf(payment.amount, "-"),
        kind: "transfer",
        state: "success",
        counterparty: { tag: payee.tag, address: payee.address },
      }))
      if (payment.requestId)
        changeAsk(payment.requestId, true, (ask) => ({ ...ask, status: "paid" }))
      file(payee.tag, payee.address)
      return { txHash }
    },
    async createPaylink(payment) {
      const { txHash, id } = await pay(
        "createPaylink",
        payment,
        {},
        (ts, id) => ({
          id: `demo-link-${id}`,
          ts,
          direction: "out",
          pending: false,
          title: "Sent via paylink",
          amount: figureOf(payment.amount, "-"),
          kind: "paylink",
          state: "success",
          created: true,
          label: "Unclaimed",
          url: demoLink("paylink", id),
          cancellable: true,
          claimableUntil: Math.floor((ts + CLAIMABLE_MS) / 1000),
        }),
        (id) => demoLink("paylink", id),
      )
      return { txHash, url: demoLink("paylink", id) }
    },
    withdrawOpened: async () => null,
    // The demo has sent nowhere before, so every address is a first. Another chain's bridge takes
    // a flat dollar and any fast tip, and lands the rest in the coin picked, else the chain's
    // first, of six decimals.
    async quoteWithdrawal({ chainId, amount, coin, proverTip }) {
      if (chainId === undefined) {
        return {
          valid: true,
          fee: DEMO_WITHDRAW_FEE.toString(),
          firstTime: true,
          coins: ["DAI", "USDC", "USDT"],
        }
      }
      // The withdrawal's own fee is the one Ethereum's takes; the bridge's dollar is on top.
      const known = { valid: true as const, firstTime: true, ownFee: DEMO_WITHDRAW_FEE.toString() }
      if (!amount) return known
      const network = DEMO_NETWORKS.find((n) => n.chainId === chainId)
      const symbol = (network && networkCoin(network, coin)?.label) ?? "USDC"
      const taken = DEMO_BRIDGE_FEE + demoTip(proverTip)
      const atomic = atomicOf(amount) ?? 0n
      // The least is a cent over what the bridge takes.
      if (atomic <= taken) return { ...known, minimum: String(taken + CENT) }
      return {
        ...known,
        fee: taken.toString(),
        lands: { atomic: String((atomic - taken) / TO_SIX_DECIMALS), decimals: 6, symbol },
      }
    },
    withdrawNetworks: async () => DEMO_NETWORKS,
    // A dollar for a dollar, less the fee and any fast tip, in USDC's and USDT's six decimals.
    quoteWithdrawalArrival: async ({ amount, proverTip }) => {
      const fee = DEMO_WITHDRAW_FEE + demoTip(proverTip)
      const left = (atomicOf(amount) ?? 0n) - fee
      return left > 0n
        ? { atomic: String(left / TO_SIX_DECIMALS), decimals: 6, fee: fee.toString() }
        : null
    },
    async withdraw({ amount, address, chainId, coin }) {
      const bridged = DEMO_NETWORKS.find((n) => n.chainId === chainId)
      const network = bridged?.name
      const { txHash } = await pay(
        "withdraw",
        { amount },
        { address, ...(chainId !== undefined && { chainId }) },
        (ts, id) => ({
          id: `demo-withdrawal-${id}`,
          ts,
          direction: "out",
          pending: false,
          title:
            (!network &&
              account().contacts.l1Wallets.find((w) => same(w.address, address))?.name) ||
            shortAddress(address),
          amount: figureOf(amount, "-"),
          kind: "withdrawal",
          state: "success",
          address,
          ...(network && { network }),
          coin: bridged ? networkCoin(bridged, coin)?.label ?? "USDC" : coin ?? "DAI",
        }),
      )
      // The last used first, as the page lists them, and only on Ethereum.
      if (!network)
        setL1Wallets((l1Wallets) => [
          l1Wallets.find((w) => same(w.address, address)) ?? { address },
          ...l1Wallets.filter((w) => !same(w.address, address)),
        ])
      return { txHash }
    },
    createRequestLink: async () => {
      const id = ++made
      const link = { url: demoLink("request", id), id: `demo-request-${id}` }
      requestLinks.set(link.id, link.url)
      return link
    },
    // The demo publishes nothing: a hand-out gives the link as it was made.
    shareRequestLink: async ({ id }) => {
      const url = requestLinks.get(id)
      if (!url) refuse("invariant", `the demo made no request link ${id}`)
      return { url }
    },
    abandonContactRequest: async () => null,
    async requestFromContact({ tag: typed, amount, note }) {
      const payee = PEOPLE.find((p) => p.tag === demoTag(typed))
      if (!payee) refuse("contact.unregistered", `nobody in the demo is @${typed}`)
      const item: ActivityItem = {
        id: `demo-request-${++made}`,
        ts: clock.now(),
        direction: "in",
        pending: true,
        title: titleOf(payee.tag),
        amount: figureOf(amount, "+"),
        label: "Owes you",
        kind: "request",
        paid: false,
        link: false,
        counterparty: { tag: payee.tag, address: payee.address },
        ...(note && { note }),
      }
      asks = [
        ...asks,
        {
          id: item.id,
          tag: payee.tag,
          ts: item.ts,
          amount,
          ...(note && { note }),
          incoming: false,
          status: "open",
          reminded: false,
        },
      ]
      setAccount((current) => ({
        ...current,
        activity: { ...current.activity, items: [withRow(item), ...current.activity.items] },
      }))
      return null
    },
    async declineRequest({ id }) {
      const done = changeAsk(id, true, (ask) => ({ ...ask, status: "declined" }))
      setAccount((current) => current)
      return done
    },
    async cancelRequest({ id }) {
      const link = account().activity.items.some((item) => item.id === id && openRequestLink(item))
      const done = changeAsk(id, false, () => undefined) || link
      setAccount((current) => ({
        ...current,
        activity: {
          ...current.activity,
          items: current.activity.items.filter((item) => item.id !== id),
        },
      }))
      return done
    },
    async remindRequest({ id }) {
      const done = changeAsk(id, false, (ask) => ({ ...ask, reminded: true }))
      setAccount((current) => current)
      return done
    },
    // The demo keeps nothing past the app's life, so a restart drops no queued payment.
    queueAction: async () => null,
    prepareSend: async () => null,
    async addContact({ tag, address }) {
      const found = PEOPLE.find((p) => p.tag === tag)
      if (!found) refuse("contact.unregistered", `nobody in the demo is @${tag}`)
      if (found.address !== address) return "changed"
      file(tag, address)
      return "added"
    },
    async renameContact({ tag, name }) {
      setContacts((all) => all.map((c) => (c.tag === tag ? { ...c, name: name.trim() || tag } : c)))
      return null
    },
    async renameL1Wallet({ address, name }) {
      const label = name.trim()
      const named = (at: string) => ({ address: at, ...(label && { name: label }) })
      setL1Wallets((l1Wallets) =>
        // As the page's, a wallet known only from its activity is saved by its first rename.
        l1Wallets.some((w) => same(w.address, address))
          ? l1Wallets.map((w) => (same(w.address, address) ? named(w.address) : w))
          : [named(address), ...l1Wallets],
      )
      setAccount((current) => ({
        ...current,
        activity: {
          ...current.activity,
          items: current.activity.items.map((item) =>
            item.kind === "withdrawal" && same(item.address, address)
              ? withRow({ ...item, title: label || shortAddress(item.address) })
              : item,
          ),
        },
      }))
      return null
    },
    async removeContact({ tag }) {
      setContacts((all) => all.filter((c) => c.tag !== tag))
      return null
    },
    readScan: async ({ text }) => readDemoScan(text, account(), account().contacts.all),
    // App Review walks the demo alone: a link the phone opens the app with opens nothing in it.
    openLink: async () => ({ kind: "unknown" }),
    showLink: async () => null,
    closeLink: async () => null,
    readLinkAgain: async () => refuse("invariant", "the demo holds no paylink to read"),
    claimPaylink: async () => refuse("invariant", "the demo holds no paylink to claim"),
    quoteSavingsMove: async () => refuse("invariant", "the demo holds no Savings"),
    readInvest: async () => refuse("invariant", "the demo holds no Invest"),
    investChart: async () => refuse("invariant", "the demo holds no Invest"),
    investMarket: async () => refuse("invariant", "the demo holds no Invest"),
    investDeposit: async () => refuse("invariant", "the demo holds no Invest"),
    quoteInvestWithdrawal: async () => refuse("invariant", "the demo holds no Invest"),
    investWithdraw: async () => refuse("invariant", "the demo holds no Invest"),
    moveSavings: async () => refuse("invariant", "the demo holds no Savings"),
    // As the page's, it answers once the cancel is in a block: the money is back in the balance.
    async cancelPaylink({ id }) {
      const link = account().activity.items.find((item) => item.id === id)
      if (link?.kind !== "paylink" || !link.cancellable)
        refuse("invariant", "the demo lists no paylink to cancel by that id")
      if (paying) refuse("operation.running", "a demo payment is on its way")
      paying = true
      const amount = link.amount.replace(/[^\d.]/g, "")
      const txHash = hashOf(++made)
      await walk({ kind: "cancelPaylink", amount })
      step({ kind: "cancelPaylink", amount, step: "sent", since: clock.now(), txHash })
      await clock.wait(SETTLE_MS)
      paying = false
      // In a block, as the cancel sheet follows it: the demo's cancel never goes back to Preparing.
      step({
        kind: "cancelPaylink",
        amount,
        step: "settled",
        since: clock.now(),
        txHash,
        inBlock: true,
      })
      setAccount((current) => ({
        ...current,
        balance: {
          ...current.balance,
          atomic: String(BigInt(current.balance.atomic) + (atomicOf(amount) ?? 0n)),
        },
        activity: {
          ...current.activity,
          items: current.activity.items.map((item) => {
            if (item.id !== id || item.kind !== "paylink") return item
            const { url: _url, cancellable: _cancellable, ...rest } = item
            return withRow({ ...rest, label: "Cancelled" })
          }),
        },
      }))
      return { txHash }
    },
    async savePrefs(changes) {
      set({
        ...state,
        prefs: { hideBalances: false, biometricUnlock: true, ...state.prefs, ...changes },
      })
      return null
    },
    // The demo account's passkey syncs, with no second key.
    accountProtection: async () => ({ passkey: { securityKey: false, deviceBound: false } }),
    // The demo adds no key: its account isn't on a chain.
    keyAdd: async () => refused(),
    keyAddCreate: async () => refused(),
    keyAddSign: async () => refused(),
    // The demo has no splits, and the app offers none in it: its account isn't on a chain.
    splitFormAction: async () => refused(),
    splitPageAction: async () => refused(),
    savePayWay: async () => refused(),
    removePayWay: async () => refused(),
    bankFormats: async () => [],
    depositTokens: async () => DEMO_TOKENS,
    depositAddress: async () => ({
      address: `0x${"de70".repeat(10)}`,
      fee: "$0.50",
      min: "$1",
      max: "$5,000",
      minutes: 7,
    }),
    // The demo's bell lists no entry of its own, only the requests contacts sent.
    async notificationsAction(params) {
      const notices = demoNotices(asks, marks)
      const listed = notices.map(({ id }) => id)
      if (params.action === "show" || params.action === "hide") {
        if (notificationsShown && params.action === "hide")
          for (const id of listed) marks.read.add(id)
        notificationsShown = params.action === "show"
      } else if (params.action === "openRequest") {
        for (const { id, requestId } of notices) if (requestId === params.id) marks.read.add(id)
      } else if (params.action === "dismissRequest") marks.cleared.add(params.id)
      else if (params.action === "clear") for (const id of listed) marks.cleared.add(id)
      setAccount((current) => current)
      return null
    },
    storeSubscribe: async () => null,
    storeUnsubscribe: async () => null,
    // The demo's failures are no faults to report: it sends nothing, and Report reads Sent, as the
    // web wallet's demo mode has it.
    sendReport: async () => true,
    reportPageLoss: async () => true,
    reportPasskeyUnverified: async () => true,
    reportCrash: async () => true,
    // The demo's wallet never fails to boot.
    retryBoot: async () => null,
  }

  async function answer<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>> {
    try {
      return { ok: true, value: await handlers[method](params) }
    } catch (e) {
      const failure = e instanceof Refusal ? e.failure : { code: "invariant", detail: String(e) }
      return { ok: false, failure }
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    getRemembered: () => NONE_REMEMBERED,
    forgetRemembered: () => undefined,
    securityKeyPasskeys: () => [],
    rememberRegistered: () => undefined,
    start: () => Promise.resolve(),
    request: answer,
    requestSigned: (method, params) => answer(method, params),
    requestCreating: async () => ({ ok: false, failure: REFUSED }),
    requestPhoneKey: async () => ({ ok: false, failure: REFUSED }),
    phoneKeyAvailable: () => false,
    requestBackupPasskey: async () => ({ ok: false, failure: REFUSED }),
    backupPasskeyPlaces: () => [],
    passkeyDomain: undefined,
    // ponytail: the demo serves only `fasterOffer` as a Store; its other screens read WalletState and `payment`.
    store: ((name: StoreName) =>
      name === "fasterOffer" ? DEMO_FASTER_STORE : EMPTY_STORE) as EngineClient["store"],
    payment: paymentStore,
    reports: createReports((params) => answer("sendReport", params)),
    signInWithPasskey: async () => ({ ok: false, failure: REFUSED }),
    phoneKeySignIns: async () => [],
    signInWithPhoneKey: async () => ({ ok: false, failure: REFUSED }),
    // The demo's sample wallet opens without one, and Settings shows the phone's own switch.
    keepsAccount: () => false,
    unlockMethod,
    openKeptAccount: async () => ({ outcome: "none" }),
    demo: true,
  }
}
