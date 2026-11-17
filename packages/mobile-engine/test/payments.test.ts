// Payments over an account, a token and a node that exist only in this file.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  createContacts,
  createOperations,
  createPaylinks,
  decodeRequestInline,
  linkIdFor,
  memoryBackend,
  memoryStore,
  openDatabase,
  RegistrationPendingError,
  type LinkRecoveryDeps,
  type PaylinkRecord,
  type ProvingProgress,
  type RecoveryOperation,
  type RegistryTagResolution,
} from "@obsidion/front-core"
import {
  DEFAULT_CONTRACTS,
  decodeLinkFragment,
  decodePaylinkInline,
  encodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  randomLinkKey,
  type ClaimSponsorContext,
  type PaylinkParams,
  type TxHashCallback,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { openPayments, TakeBackRefusedError, type PaymentsDeps } from "../src/app/payments"

const SENDER = AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`)
const BOB = `0x${"2b".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const FPC = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)
const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ORIGIN = "https://wallet.test"
const SENT = `0x${"0e".repeat(32)}`
const LINKED = `0x${"0f".repeat(32)}`
const NOW = 1_800_000_000_000
const CHAIN_SECONDS = 1_700_000_000n
const DAY = 86_400

/** The voucher rail's context, whose id a vouchered link's escrow holds. */
const VOUCHER = { fpcAddress: FPC, railId: 2 } as unknown as ClaimSponsorContext

/** The registered rail's context, with the subscribe leg an account that holds no note carries. */
const rail = (subscribes = false) =>
  ({
    fpcAddress: FPC,
    railId: 1,
    ...(subscribes && { subscribe: { gate: { kind: "registration" } } }),
  } as unknown as ClaimSponsorContext)

const resolved = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: `0x${"5e".repeat(20)}`,
  l2Address,
  rollupId: "7",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: `0x${"6f".repeat(20)}`,
})

const link = (over: Partial<PaylinkParams> = {}): PaylinkParams => ({
  secret: new Fr(11n),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  fallbackKeyHash: new Fr(12n),
  classId: new Fr(13n),
  chainId: 31_337,
  rollupVersion: 7,
  ...over,
})

/** A batch the node has taken, which lands, or fails, when the test says. */
function chain() {
  let land: () => void = () => {}
  let fail: (e: Error) => void = () => {}
  const landed = new Promise<void>((resolve, reject) => {
    land = resolve
    fail = reject
  })
  return { landed, land, fail }
}

type Options = Partial<PaymentsDeps> & {
  created?: PaylinkParams
  /** The token's. */
  decimals?: number
  /** How a batch fails before the node takes it. */
  refused?: Error
}

function payments({ created = link(), decimals = 6, refused, ...over }: Options = {}) {
  let prepared = false
  const batch = chain()
  const noted: ClaimSponsorContext[] = []
  /** The sdk's sponsored send: one passkey prompt, the node takes it, then it lands. */
  const submit = async (
    onTxHash: ((hash: string, tx: { expiresAtMs: number }) => Promise<void>) | undefined,
    txHash: string,
  ) => {
    if (refused) throw refused
    await onTxHash?.(txHash, { expiresAtMs: NOW })
    await batch.landed
    return txHash
  }
  type Token = PaymentsDeps["token"]
  const sendTokenSponsored = vi.fn<Token["sendTokenSponsored"]>(async (to, amount, _, options) => {
    // The token cannot send before it has its TEE signer.
    if (!prepared) throw new Error("no TEE signer")
    const txHash = await submit(options?.onTxHash, SENT)
    return {
      txHash,
      blockNumber: 1,
      amount: BigInt(amount),
      humanReadableAmount: amount,
      recipient: to.toString(),
    }
  })
  type Paylinks = Awaited<ReturnType<PaymentsDeps["paylinks"]>>
  const createSponsoredPaylink = vi.fn<Paylinks["createSponsoredPaylink"]>(
    async (_, __, options) => {
      const params = { ...created, fallbackSecret: new Fr(14n) }
      await options?.onPrepared?.(params)
      return { ...params, txHash: await submit(options?.onTxHash, LINKED) }
    },
  )
  const node = {
    getBlockData: () =>
      Promise.resolve({ header: { globalVariables: { timestamp: CHAIN_SECONDS } } }),
  } as unknown as AztecNode
  const contacts = createContacts({ db: openDatabase(memoryBackend()), now: () => NOW })
  const made = openPayments({
    node,
    account: {
      getAddress: () => SENDER,
      makeSpendMetadataResolver: () => Promise.resolve(() => Promise.resolve([])),
    } as unknown as PaymentsDeps["account"],
    token: {
      tokenAddress: TOKEN,
      fetchTokenInformation: () =>
        Promise.resolve({ address: TOKEN.toString(), name: "Dai", symbol: "DAI", decimals }),
      sendTokenSponsored,
    },
    prepare: async () => {
      await Promise.resolve()
      prepared = true
    },
    sponsor: () => Promise.resolve(rail()),
    subscribed: (sponsor) => void noted.push(sponsor),
    paylinks: () => Promise.resolve({ createSponsoredPaylink }),
    voucherAvailable: () => Promise.resolve(true),
    voucherRail: () => Promise.resolve(VOUCHER),
    resolveTag: (tag) =>
      Promise.resolve(tag === "bob" ? resolved(BOB) : ({ status: "notFound" } as const)),
    contacts,
    msk: new Fr(99n),
    tag: "ada",
    networkId: ROLLUP,
    linkOrigin: ORIGIN,
    now: () => NOW,
    recovery: () => Promise.reject(new Error("this test takes no link back")),
    ...over,
  })
  return { made, sendTokenSponsored, createSponsoredPaylink, contacts, batch, noted }
}

describe("finding a name", () => {
  const stale = () => Promise.resolve({ status: "staleRollup" } as const)

  it.each([
    {
      name: "a registered name, as typed",
      tag: " @Bob ",
      over: {},
      found: { tag: "bob", payable: true, address: BOB },
    },
    {
      name: "a name nobody registered",
      tag: "carol",
      over: {},
      found: { tag: "carol", payable: false },
    },
    {
      name: "a name on another rollup",
      tag: "bob",
      over: { resolveTag: stale },
      found: { tag: "bob", payable: false },
    },
  ])("says whether $name can be paid, and which account it names", async ({ tag, over, found }) => {
    expect(await payments(over).made.findTag({ tag })).toEqual(found)
  })

  it("refuses text that is no name", async () => {
    await expect(payments().made.findTag({ tag: "  " })).rejects.toMatchObject({
      code: "name.invalid",
    })
  })
})

describe("sending to a name", () => {
  it("answers with the hash once the node takes the send, before it lands", async () => {
    const { made, sendTokenSponsored, batch } = payments()
    const sent = await made.send({ amount: "12.5", tag: "@bob", note: "lunch" }, "send-1")
    expect(sent.txHash).toBe(SENT)
    const [to, amount, sponsor, options] = sendTokenSponsored.mock.calls[0]!
    expect(to.toString()).toBe(BOB)
    expect({ amount, raw: options?.useRawAmount }).toEqual({ amount: "12500000", raw: true })
    expect(sponsor).toEqual(rail())
    expect(options).toMatchObject({
      recipientTag: "bob",
      senderTag: "ada",
      memo: "lunch",
      operationId: "send-1",
    })
    let included = false
    void sent.included.then(() => (included = true))
    await Promise.resolve()
    expect(included).toBe(false)
    batch.land()
    await sent.included
  })

  it.each([
    { name: "makes the payee a contact", saved: undefined, book: [{ tag: "bob", name: "bob" }] },
    {
      name: "keeps a contact's own name for them",
      saved: "Bobby",
      book: [{ tag: "bob", name: "Bobby" }],
    },
  ])("$name", async ({ saved, book }) => {
    const { made, contacts } = payments()
    if (saved) await contacts.addEntry({ name: saved, tag: "bob", address: BOB })
    await made.send({ amount: "5", tag: "bob" })
    await vi.waitFor(async () =>
      expect(
        (await contacts.all()).map(({ tag, name, autoAdded }) => ({ tag, name, autoAdded })),
      ).toEqual(book.map((row) => ({ ...row, autoAdded: undefined }))),
    )
  })

  it("sends whole units of a token with no decimals, which the app still writes with cents", async () => {
    const { made, sendTokenSponsored } = payments({ decimals: 0 })
    await made.send({ amount: "5.00", tag: "bob" })
    expect(sendTokenSponsored.mock.calls[0]![1]).toBe("5")
  })

  it.each([
    {
      name: "a name nobody registered",
      payment: { amount: "5", tag: "carol" },
      over: {},
      code: "contact.unregistered",
    },
    {
      name: "an amount of zero",
      payment: { amount: "0", tag: "bob" },
      over: {},
      code: "invariant",
    },
    {
      name: "text that is no amount",
      payment: { amount: "five", tag: "bob" },
      over: {},
      code: "invariant",
    },
    {
      name: "an amount finer than the token's smallest unit",
      payment: { amount: "0.1234567", tag: "bob" },
      over: {},
      code: "invariant",
    },
    {
      name: "an account whose registration has not reached the rollup",
      payment: { amount: "5", tag: "bob" },
      over: {
        sponsor: () => Promise.reject(new RegistrationPendingError({ pending: "message" })),
      },
      code: "sponsorship.registrationPending",
    },
  ])("sends nothing for $name", async ({ payment, over, code }) => {
    const { made, sendTokenSponsored } = payments(over)
    await expect(made.send(payment)).rejects.toMatchObject({ code })
    expect(sendTokenSponsored).not.toHaveBeenCalled()
  })

  it.each([
    ["Insufficient fee payer balance (required=2, available=1)", "sponsorship.paused"],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "sponsorship.feesTooHigh"],
    ["Assertion failed: allowance exhausted", "sponsorship.allowanceExhausted"],
    ["Simulation failed", "unknown"],
  ])("words a batch the ClaimFPC refused for %s as %s", async (text, code) => {
    const refused = new Error("Proving failed", { cause: new Error(text) })
    const failed = payments({ refused }).made.send({ amount: "5", tag: "bob" })
    await expect(failed).rejects.toSatisfy(
      (e) => (e instanceof WalletError ? e.code : "unknown") === code,
    )
  })

  it("keeps a closed passkey sheet as the refusal it is", async () => {
    const refused = new WalletError("aborted")
    await expect(payments({ refused }).made.send({ amount: "5", tag: "bob" })).rejects.toBe(refused)
  })

  it.each([
    { name: "a send that carried a subscribe lands", subscribes: true, lands: true, noted: 1 },
    { name: "a send that rode a held note lands", subscribes: false, lands: true, noted: 0 },
    { name: "a send that carried a subscribe fails", subscribes: true, lands: false, noted: 0 },
  ])("notes the subscription only once $name", async ({ subscribes, lands, noted }) => {
    const page = payments({ sponsor: () => Promise.resolve(rail(subscribes)) })
    const sent = await page.made.send({ amount: "5", tag: "bob" })
    expect(page.noted).toEqual([])
    if (lands) page.batch.land()
    else page.batch.fail(new Error("reverted"))
    // A failure past the node is the chain's: `included` settles, and never rejects.
    await sent.included
    expect(page.noted).toHaveLength(noted)
  })
})

describe("a paylink", () => {
  it("escrows base units for thirty days from the chain's clock, and names its sender", async () => {
    const { made, createSponsoredPaylink } = payments()
    const created = await made.createPaylink({ amount: "3", note: "coffee" }, "paylink-1")
    expect(created.txHash).toBe(LINKED)
    const [args, sponsor, options] = createSponsoredPaylink.mock.calls[0]!
    expect(sponsor).toEqual(rail())
    expect(options).toMatchObject({ operationId: "paylink-1" })
    const until = CHAIN_SECONDS + BigInt(30 * DAY)
    expect(args).toMatchObject({
      amount: 3_000_000n,
      token: TOKEN,
      memo: "coffee",
      senderTag: "ada",
      window: {
        fromClaimable: CHAIN_SECONDS + PAYLINK_GRACE_PERIOD_SECONDS,
        untilClaimable: until,
        refundableUntil: until,
      },
    })
    const fragment = created.url.slice(`${ORIGIN}/link#`.length)
    expect(decodePaylinkInline(fragment).secret).toEqual(link().secret)
  })

  it("has a short address when its create announced it", async () => {
    const { seed } = randomLinkKey()
    const { url } = await payments({ created: link({ seed }) }).made.createPaylink({ amount: "3" })
    expect(decodeLinkFragment(url.slice(`${ORIGIN}/link#`.length))).toEqual({
      kind: LinkKind.Paylink,
      seed,
    })
  })

  it.each([
    {
      name: "carries a voucher on the voucher rail when asked",
      voucher: true,
      over: {},
      gift: { railId: 2 },
    },
    { name: "carries none when not asked", voucher: false, over: {}, gift: undefined },
    {
      name: "is made without its voucher when the voucher rail cannot be read",
      voucher: true,
      over: { voucherRail: () => Promise.reject(new Error("no rail named voucher")) },
      gift: undefined,
    },
  ])("$name", async ({ voucher, over, gift }) => {
    const { made, createSponsoredPaylink } = payments(over)
    await made.createPaylink({ amount: "3", voucher })
    expect(createSponsoredPaylink.mock.calls[0]![0].voucher).toEqual(gift)
  })

  it("makes none while the account's registration has not reached the rollup", async () => {
    const { made, createSponsoredPaylink } = payments({
      sponsor: () => Promise.reject(new RegistrationPendingError({ pending: "message" })),
    })
    await expect(made.createPaylink({ amount: "3" })).rejects.toMatchObject({
      code: "sponsorship.registrationPending",
    })
    expect(createSponsoredPaylink).not.toHaveBeenCalled()
  })
})

describe("a request link", () => {
  const packet = (url: string) => decodeRequestInline(url.slice(url.indexOf("#") + 1))

  it("asks for the amount to the account's name, for seven days", async () => {
    const { url } = await payments().made.createRequestLink({ amount: "2.5", note: "rent" })
    expect(url.startsWith(`${ORIGIN}/pay/ada#`)).toBe(true)
    const asked = packet(url)
    expect(asked).toMatchObject({
      requesterTag: "ada",
      amountAtomic: 2_500_000n,
      tokenDecimals: 6,
      note: "rent",
    })
    // A payer checks the name still belongs to the account that asked.
    const pin = asked.requesterAddress ?? asked.requesterPin
    expect(SENDER.toString().startsWith(pin!.toLowerCase())).toBe(true)
    expect(asked.expiresAt).toBeGreaterThan(NOW + 6 * DAY * 1000)
  })

  it("asks for any amount when it names none", async () => {
    const { url } = await payments().made.createRequestLink({ amount: "" })
    expect(packet(url).amountAtomic).toBe(0n)
  })

  it("refuses an account whose passkey carries no name", async () => {
    const { made } = payments({ tag: undefined })
    await expect(made.createRequestLink({ amount: "1" })).rejects.toMatchObject({
      code: "contact.unavailable",
    })
  })
})

describe("taking a link back", () => {
  const MADE = 1_800_000_000
  /** Cancellable for an hour, claimable for a day. */
  const WINDOW = { refundableUntil: MADE + 3_600, untilClaimable: MADE + 86_400 }
  /** The link's funding as the activity names it: its hash in lowercase. */
  const ITEM = `0x${"ab".repeat(32)}`
  const REFUNDED = `0x${"1c".repeat(32)}`
  const OP = "paylink-refund-1"

  /**
   * A link the account made, stored as the chain pass stores it, and the take-back's deps at chain
   * time `now`. The refund reaches the node and lands when the test says, or fails before its hash.
   */
  async function takingBack({
    now = MADE + 60,
    refused,
    stored = {},
  }: { now?: number; refused?: Error; stored?: Partial<PaylinkRecord> } = {}) {
    const db = openDatabase(memoryBackend()).scoped("ns.")
    const paylinks = createPaylinks({ db, transfers: { ready: Promise.resolve() } })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([paylinks.ready, operations.ready])
    const { seed } = randomLinkKey()
    const made = link({ seed })
    await paylinks.put({
      id: linkIdFor(made),
      timestamp: 1,
      txHash: ITEM.toUpperCase().replace("0X", "0x"),
      amountAtomic: 3_000_000n,
      token: {
        symbol: "DAI",
        name: "Dai",
        address: TOKEN.toString(),
        logo: "",
        amount: 3,
        decimals: 6,
        price: 1,
      },
      flavor: "direct",
      payToEmailSecret: made.secret.toString(),
      paylink: `${ORIGIN}/link#${encodePaylinkInline(made)}`,
      fallbackSecret: new Fr(14n).toString(),
      obsidionAccountAddress: SENDER.toString(),
      ...WINDOW,
      ...stored,
    } as PaylinkRecord)
    await operations.begin({ operationId: OP, flow: "paylink-reclaim", summary: "Paylink" })
    const op: RecoveryOperation = {
      operationId: OP,
      describe: () => {},
      transfer: async (transfer) =>
        void (await operations.apply(OP, { type: "transfer", transfer })),
    }
    const batch = chain()
    const refund = vi.fn(
      async (_: PaylinkParams, __: unknown, options?: { onTxHash?: TxHashCallback }) => {
        if (refused) throw refused
        await options?.onTxHash?.(REFUNDED, { expiresAtMs: NOW })
        await batch.landed
        return REFUNDED
      },
    )
    const landed = vi.fn()
    const recovery = {
      wallet: {
        networkId: ROLLUP,
        node: {
          getBlockData: () =>
            Promise.resolve({ header: { globalVariables: { timestamp: BigInt(now) } } }),
        },
      },
      account: { getAddress: () => SENDER },
      tokenService: {
        tokenAddressOrNull: undefined,
        fetchTokenInformation: () =>
          Promise.resolve({ address: TOKEN.toString(), name: "Dai", symbol: "DAI", decimals: 6 }),
      },
      contractService: {},
      teeSigner: {},
      links: { paylinks, operations, db },
      progress: memoryStore<ProvingProgress>({
        stages: {},
        waitingForLastSend: false,
        signing: { started: 0, ended: 0, failed: false },
      }).readonly,
      paylinks: () => ({ refundSponsoredPaylink: refund }),
      sponsor: () => Promise.resolve(rail()),
      landed,
      historic: () => Promise.resolve(undefined),
    } as unknown as LinkRecoveryDeps
    return {
      made: payments({ recovery: () => Promise.resolve(recovery) }).made,
      op,
      refund,
      batch,
      landed,
      link: () => paylinks.get(linkIdFor(made)),
      params: made,
    }
  }

  it("takes back the link its activity item names, from the whole link the chain pass stored, and answers once the node has the hash", async () => {
    const { made, op, refund, batch, landed, link: stored, params } = await takingBack()
    const sent = await made.recoverPaylink(ITEM, op)
    expect(sent.txHash).toBe(REFUNDED)
    expect(refund.mock.calls[0]![0]).toMatchObject({ secret: params.secret, seed: params.seed })
    expect(landed).not.toHaveBeenCalled()
    batch.land()
    await sent.included
    expect(landed).toHaveBeenCalledWith(rail())
    expect(await stored()).toMatchObject({ isRefunded: true, refundTxHash: REFUNDED })
  })

  it.each([
    { name: "an item that names no link", id: `0x${"99".repeat(32)}`, stored: {} },
    {
      name: "the item of a link's refund, which takes nothing back",
      id: REFUNDED,
      stored: { refundTxHash: REFUNDED },
    },
    {
      name: "a link stored without its fallback secret",
      id: ITEM,
      stored: { fallbackSecret: undefined },
    },
    {
      name: "a link stored as its short address, which holds no escrow",
      id: ITEM,
      stored: {
        paylink: `${ORIGIN}/link#${encodeLinkFragment(LinkKind.Paylink, randomLinkKey().seed)}`,
      },
    },
  ])("refuses $name", async ({ id, stored }) => {
    const { made, op, refund } = await takingBack({ stored })
    await expect(made.recoverPaylink(id, op)).rejects.toMatchObject({ code: "invariant" })
    expect(refund).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: "someone claimed the link first",
      over: { refused: new Error("Existing nullifier") },
      code: "paylink.claimed",
    },
    {
      name: "its cancel window closed before its expiry",
      over: { now: MADE + 3_601 },
      code: "paylink.windowClosed",
    },
    {
      name: "the escrow's window gate turned it down",
      over: { refused: new Error("Invalid expiration timestamp") },
      code: "paylink.windowClosed",
    },
  ])("says why the chain refused it when $name", async ({ over, code }) => {
    const { made, op, link: stored } = await takingBack(over)
    const refusal = made.recoverPaylink(ITEM, op)
    await expect(refusal).rejects.toBeInstanceOf(TakeBackRefusedError)
    await expect(refusal).rejects.toMatchObject({ code })
    expect(await stored()).not.toHaveProperty("refundTxHash")
  })
})
