// Payments over an account, a token and a node that exist only in this file.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { PAYLINK_GRACE_PERIOD_SECONDS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  createContacts,
  createOperations,
  createProver,
  decodeRequestInline,
  memoryBackend,
  openDatabase,
  RegistrationPendingError,
  runOperation,
  type RegistryTagResolution,
} from "@obsidion/front-core"
import {
  buildTransferMetaForSend,
  DEFAULT_CONTRACTS,
  decodeLinkFragment,
  decodePaylinkInline,
  decodeTransferMeta,
  LinkKind,
  randomLinkKey,
  type ClaimSponsorContext,
  type PaylinkParams,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { openPayments, type Payments, type PaymentsDeps } from "../src/app/payments"

const SENDER = AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`)
const BOB = `0x${"2b".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const FPC = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)
const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ORIGIN = "https://wallet.test"
const OTHER = `0x${"3c".repeat(32)}`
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

/** A name whose record is still on a retired rollup. */
const stale = () => Promise.resolve({ status: "staleRollup" } as const)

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
    sponsorMined: (sponsor) => void noted.push(sponsor),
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
    ...over,
  })
  return { made, sendTokenSponsored, createSponsoredPaylink, contacts, batch, noted }
}

/** A send as the engine runs it: in an operation, whose record is the send's. */
async function sendAsOperation(made: Payments, payment: Parameters<Payments["send"]>[0]) {
  const operations = createOperations({ db: openDatabase(memoryBackend()), now: () => NOW })
  const sent = await runOperation(
    { operations, page: { prover: createProver({ now: () => NOW }), now: () => NOW } },
    { operationId: "send-1", flow: "send", summary: "" },
    (op) => made.send(payment, op),
  )
  return { sent, record: operations.view.get().records[0] }
}

describe("finding a name", () => {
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
      name: "a name still on a retired rollup",
      tag: "bob",
      over: { resolveTag: stale },
      found: { tag: "bob", payable: false, reason: "notUpgraded" },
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
    const { sent, record } = await sendAsOperation(made, {
      amount: "12.5",
      tag: "@bob",
      note: "lunch",
    })
    expect(sent.txHash).toBe(SENT)
    // The operation holds the row from before the proof: a transfer's row is taken only then.
    expect(record).toMatchObject({
      kind: "send",
      payload: {
        networkId: ROLLUP,
        token: { address: TOKEN.toString(), symbol: "DAI", decimals: 6 },
        amountAtomic: "12500000",
        to: BOB,
        toTag: "bob",
        memo: "lunch",
      },
    })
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

  it("sends an amount at the limit per send", async () => {
    const { made, sendTokenSponsored } = payments()
    await made.send({ amount: String(PUBLIC_TX_LIMIT_USD), tag: "bob" })
    expect(sendTokenSponsored.mock.calls[0]![1]).toBe(String(PUBLIC_TX_LIMIT_USD * 1_000_000))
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
      name: "a name still on a retired rollup",
      payment: { amount: "5", tag: "bob" },
      over: { resolveTag: stale },
      code: "contact.notUpgraded",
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
    {
      name: "an amount a unit over the limit per send",
      payment: { amount: `${PUBLIC_TX_LIMIT_USD}.000001`, tag: "bob" },
      over: {},
      code: "send.overLimit",
    },
    {
      name: "a name still on a retired rollup",
      payment: { amount: "5", tag: "bob" },
      over: { resolveTag: stale },
      code: "contact.notUpgraded",
    },
    {
      name: "a name that no longer resolves to the request's pin",
      payment: { amount: "5", tag: "bob", requesterPin: OTHER },
      over: {},
      code: "contact.requestMismatch",
    },
  ])(
    "refuses $name without waiting for the fee rail or the TEE signer",
    async ({ payment, over, code }) => {
      const never = () => new Promise<never>(() => {})
      const { made, sendTokenSponsored } = payments({ ...over, sponsor: never, prepare: never })
      await expect(made.send(payment)).rejects.toMatchObject({ code })
      expect(sendTokenSponsored).not.toHaveBeenCalled()
    },
  )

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
})

describe("paying a request", () => {
  const REQUEST = `0x${"00".repeat(31)}2a`

  it("carries the request's id in its row and in the transfer's metadata", async () => {
    const { made, sendTokenSponsored } = payments()
    const { record } = await sendAsOperation(made, {
      amount: "5",
      tag: "bob",
      note: "rent",
      requestId: REQUEST,
      requesterPin: BOB,
    })
    expect(record).toMatchObject({ kind: "send", payload: { requestId: REQUEST, toTag: "bob" } })
    // Both fee rails build the transfer's metadata with this function from these options.
    const options = sendTokenSponsored.mock.calls[0]![3]!
    expect(decodeTransferMeta(buildTransferMetaForSend(options))).toEqual({
      requestId: REQUEST,
      senderTag: "ada",
      recipientTag: "bob",
      memo: "rent",
    })
  })

  it.each([
    { name: "its whole address", pin: BOB },
    {
      name: "the first characters a Receive code carries, in any case",
      pin: BOB.slice(0, 12).toUpperCase(),
    },
  ])("pays a name that still resolves to the requester's pin: $name", async ({ pin }) => {
    const { made, sendTokenSponsored } = payments()
    await made.send({ amount: "5", tag: "bob", requestId: REQUEST, requesterPin: pin })
    expect(sendTokenSponsored.mock.calls[0]![0].toString()).toBe(BOB)
  })

  it("refuses a name that now resolves to another account, and files no contact", async () => {
    const { made, sendTokenSponsored, contacts } = payments()
    const paid = made.send({ amount: "5", tag: "bob", requestId: REQUEST, requesterPin: OTHER })
    await expect(paid).rejects.toMatchObject({
      code: "contact.requestMismatch",
      data: { tag: "bob" },
    })
    expect(sendTokenSponsored).not.toHaveBeenCalled()
    expect(await contacts.all()).toEqual([])
  })
})

describe("the payee's contact row", () => {
  type Book = ReturnType<typeof payments>["contacts"]
  const rows = async (contacts: Book) =>
    (await contacts.all()).map(({ tag, name, autoAdded }) => ({
      tag,
      name,
      ...(autoAdded && { autoAdded }),
    }))
  const filed = { tag: "bob", name: "bob", autoAdded: true }

  it.each([
    { name: "a new payee", saved: undefined, lands: true, book: [{ tag: "bob", name: "bob" }] },
    {
      name: "a contact, who keeps their own name",
      saved: "Bobby",
      lands: true,
      book: [{ tag: "bob", name: "Bobby" }],
    },
    { name: "a new payee whose send failed after the node took it", lands: false, book: [filed] },
    {
      name: "a payee the wallet filed earlier, such as a requester",
      before: true,
      lands: true,
      book: [{ tag: "bob", name: "bob" }],
    },
  ])("holds $name as the send lands or fails", async ({ saved, before, lands, book }) => {
    const { made, contacts, batch } = payments()
    if (saved) await contacts.addEntry({ name: saved, tag: "bob", address: BOB })
    if (before) await contacts.addOrMergeContact({ ...filed, address: BOB, verified: true })
    const sent = await made.send({ amount: "5", tag: "bob" })
    // The node has the send: a new payee is filed, but is not yet a contact.
    expect(await rows(contacts)).toEqual(saved ? book : [filed])
    if (lands) batch.land()
    else batch.fail(new Error("reverted"))
    await sent.included
    expect(await rows(contacts)).toEqual(book)
  })

  it.each([
    { name: "takes back the row it filed", before: false, book: [] },
    { name: "keeps a row the wallet filed earlier, from a transfer", before: true, book: [filed] },
  ])("$name when the send never reached the node", async ({ before, book }) => {
    const { made, contacts } = payments({ refused: new Error("Proving failed") })
    if (before) await contacts.addOrMergeContact({ ...filed, address: BOB, verified: true })
    await expect(made.send({ amount: "5", tag: "bob" })).rejects.toThrow()
    expect(await rows(contacts)).toEqual(book)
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
