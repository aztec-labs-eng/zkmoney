// Payments over an account, a token and a node that exist only in this file.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { createPace } from "@obsidion/core/cadence"
import { PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  createContacts,
  createSubscriptionChecks,
  decodeRequestInline,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  RegistrationPendingError,
  subscriptionKey,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  DEFAULT_CONTRACTS,
  decodeLinkFragment,
  decodePaylinkInline,
  LinkKind,
  randomLinkKey,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type PaylinkParams,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { openPayments, type PaymentsDeps } from "../src/app/payments"
import { sponsorMined } from "../src/app/sponsorMined"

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

type Receipt = "pending" | "mined" | "reverted" | "dropped"
const receipt = (state: Receipt) => ({
  isMined: () => state === "mined" || state === "reverted",
  isDropped: () => state === "dropped",
  hasExecutionReverted: () => state === "reverted",
})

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
  /** What the node says of a transaction, at each read. */
  receipts?: () => Receipt
}

function payments({
  created = link(),
  decimals = 6,
  refused,
  receipts = () => "pending",
  ...over
}: Options = {}) {
  /** The page's clock, which only a poll's wait moves. */
  let clock = NOW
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
    getTxReceipt: () => Promise.resolve(receipt(receipts())),
  } as unknown as AztecNode
  const contacts = createContacts({ db: openDatabase(memoryBackend()), now: () => clock })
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
    sponsorMined: (sponsor) => void noted.push(sponsor),
    paylinks: () => Promise.resolve({ createSponsoredPaylink }),
    voucherAvailable: () => Promise.resolve(true),
    voucherRail: () => Promise.resolve(VOUCHER),
    resolveTag: (tag) =>
      Promise.resolve(tag === "bob" ? resolved(BOB) : ({ status: "notFound" } as const)),
    pace: { wait: (ms) => Promise.resolve(void (clock += ms)) },
    contacts,
    msk: new Fr(99n),
    tag: "ada",
    networkId: ROLLUP,
    linkOrigin: ORIGIN,
    now: () => clock,
    ...over,
  })
  return {
    made,
    sendTokenSponsored,
    createSponsoredPaylink,
    contacts,
    batch,
    noted,
    waited: () => clock - NOW,
  }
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
    { name: "a send that rode a held note lands", subscribes: false, lands: true, noted: 1 },
    { name: "a send that carried a subscribe fails", subscribes: true, lands: false, noted: 0 },
  ])("notes its sponsor only once $name", async ({ subscribes, lands, noted }) => {
    const page = payments({ sponsor: () => Promise.resolve(rail(subscribes)) })
    const sent = await page.made.send({ amount: "5", tag: "bob" })
    expect(page.noted).toEqual([])
    if (lands) page.batch.land()
    else page.batch.fail(new Error("reverted"))
    // A failure past the node is the chain's: `included` settles, and never rejects.
    await sent.included
    expect(page.noted).toHaveLength(noted)
  })

  it.each([
    { name: "is in a block", lands: true, state: "mined", waited: 4_000, ends: "mined" },
    // A block holds it, but it changed nothing.
    {
      name: "reverted in its block",
      lands: false,
      state: "reverted",
      waited: 2_000,
      ends: "reverted",
    },
    // A node can call a transaction dropped in the moment after it took it.
    { name: "stays dropped", lands: false, state: "dropped", waited: 12_000, ends: "dropped" },
    // The sponsored send's own wait gives up after five minutes.
    {
      name: "has sat in the pool for five minutes",
      lands: false,
      state: "pending",
      waited: 300_000,
      ends: "unknown",
    },
  ] as { name: string; lands: boolean; state: Receipt; waited: number; ends: string }[])(
    "holds the next payment until its transaction $name, and says so",
    async ({ lands, state, waited, ends }) => {
      let clock = NOW
      const page = payments({ receipts: () => state, now: () => clock })
      const sent = await page.made.send({ amount: "5", tag: "bob" })
      let settled = false
      void sent.included.then(() => (settled = true))
      clock += waited
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(settled).toBe(false)
      if (lands) page.batch.land()
      else page.batch.fail(new Error(`the send's wait ended with the transaction ${state}`))
      expect(await sent.included).toBe(ends)
    },
  )

  it("reads the receipt once more when the send's own wait gives up", async () => {
    // A page iOS suspended mid-wait wakes past the five minutes, with the batch in a block.
    const page = payments({ receipts: () => "mined", sponsor: () => Promise.resolve(rail(true)) })
    const sent = await page.made.send({ amount: "5", tag: "bob" })
    page.batch.fail(new Error("Timeout awaiting isMined"))
    expect(await sent.included).toBe("mined")
    expect(page.noted).toHaveLength(1)
  })

  it.each(["mined", "reverted", "dropped"] as const)(
    "watches a transaction past the five minutes until it is %s",
    async (ending) => {
      // Ten minutes in the pool, then the ending.
      const states: Receipt[] = [...Array<Receipt>(300).fill("pending"), ending]
      const page = payments({ receipts: () => states.shift() ?? ending })
      expect(await page.made.watch(SENT)).toBe(ending)
      expect(page.waited()).toBe(600_000)
    },
  )

  describe("a batch the send's own wait gave up on", () => {
    /** A send whose wait gave up with no word, so `included` reads `unknown`. */
    const givenUp = async (page: ReturnType<typeof payments>) => {
      const sent = await page.made.send({ amount: "5", tag: "bob" })
      page.batch.fail(new Error("Timeout awaiting isMined"))
      expect(await sent.included).toBe("unknown")
    }

    it("is noted once the watch finds it mined: its subscribe lands and its FPC owes a refuel check", async () => {
      const subscriptions = createSubscriptionChecks(
        queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }),
      )
      const owed = memoryStore<ReadonlyMap<string, FpcRefuelTarget>>(new Map())
      const account = { getAddress: () => SENDER } as unknown as ObsidionAccount
      const mined = sponsorMined({ subscriptions, account, owed })
      let notes = 0
      let state: Receipt = "pending"
      const page = payments({
        receipts: () => state,
        sponsor: () => Promise.resolve(rail(true)),
        sponsorMined: (sponsor) => {
          notes++
          mined(sponsor)
        },
      })
      await givenUp(page)
      expect(notes).toBe(0)
      state = "mined"
      expect(await page.made.watch(SENT)).toBe("mined")
      expect(notes).toBe(1)
      expect([...owed.get().keys()]).toEqual([FPC.toString()])
      // The next batch rides the subscribe that landed, without asking the chain for its note.
      let asked = false
      await subscriptions
        .held({
          toString: () => subscriptionKey(account, FPC, 1),
          read: () => ((asked = true), Promise.resolve(false)),
        })
        .read()
      expect(asked).toBe(false)
    })

    it.each(["dropped", "reverted"] as const)(
      "is never noted when the watch finds it %s",
      async (ending) => {
        let state: Receipt = "pending"
        const page = payments({ receipts: () => state, sponsor: () => Promise.resolve(rail(true)) })
        await givenUp(page)
        state = ending
        expect(await page.made.watch(SENT)).toBe(ending)
        expect(page.noted).toEqual([])
      },
    )

    it("is noted only once, though the watch finds it mined twice", async () => {
      let state: Receipt = "pending"
      const page = payments({ receipts: () => state })
      await givenUp(page)
      state = "mined"
      expect(await page.made.watch(SENT)).toBe("mined")
      expect(await page.made.watch(SENT)).toBe("mined")
      expect(page.noted).toHaveLength(1)
    })
  })

  it("notes a send mined at once only once, though the watch reads its hash again", async () => {
    const page = payments({ receipts: () => "mined" })
    const sent = await page.made.send({ amount: "5", tag: "bob" })
    page.batch.land()
    expect(await sent.included).toBe("mined")
    expect(await page.made.watch(SENT)).toBe("mined")
    expect(page.noted).toHaveLength(1)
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
