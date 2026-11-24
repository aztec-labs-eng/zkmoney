// Payments over an account, a token and a node that exist only in this file.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { Network, PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import {
  createContacts,
  decodeRequestInline,
  memoryBackend,
  openDatabase,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  DEFAULT_CONTRACTS,
  decodeLinkFragment,
  decodePaylinkInline,
  LinkKind,
  randomLinkKey,
  type PaylinkParams,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { openPayments, type PaymentOperation, type PaymentsDeps } from "../src/app/payments"

const SENDER = AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`)
const BOB = `0x${"2b".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const SPONSOR = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)
const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ORIGIN = "https://wallet.test"
const SENT = `0x${"0e".repeat(32)}`
const LINKED = `0x${"0f".repeat(32)}`
const NOW = 1_800_000_000_000
const CHAIN_SECONDS = 1_700_000_000n
const DAY = 86_400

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

type Options = Partial<PaymentsDeps> & {
  created?: PaylinkParams
  /** The token's. */
  decimals?: number
}

/** The operation a payment runs as, and what the payment saved on it. */
function operation() {
  const saved: unknown[] = []
  const op: PaymentOperation = {
    operationId: "send_1_1",
    transfer: async (transfer) => void saved.push(transfer),
    sent: async (txHash) => void saved.push({ sent: txHash }),
  }
  return { op, saved }
}

function payments({ created = link(), decimals = 6, ...over }: Options = {}) {
  let prepared = false
  const sendToken = vi.fn<PaymentsDeps["token"]["sendToken"]>(async (_to, _amount, options) => {
    // The token cannot send before it has its TEE signer.
    if (!prepared) throw new Error("no TEE signer")
    // The sdk has the hash saved before the node takes the transaction.
    await options?.onTxHash?.(SENT, { expiresAtMs: 0 })
    return { txHash: Promise.resolve(SENT), txPromise: Promise.resolve() } as never
  })
  type Paylinks = Awaited<ReturnType<PaymentsDeps["paylinks"]>>
  const createPaylinkContract = vi.fn<Paylinks["createPaylinkContract"]>(
    async (_args, _kind, options) => {
      await options?.onTxHash?.(LINKED, { expiresAtMs: 0 })
      return { ...created, fallbackSecret: new Fr(14n), txHash: LINKED }
    },
  )
  const node = {
    getNodeInfo: () => Promise.resolve({ txsLimits: { gas: new Gas(1_000, 2_000) } }),
    getCurrentMinFees: () => Promise.resolve(new GasFees(1, 1)),
    getBlockData: () =>
      Promise.resolve({
        header: { globalVariables: { gasFees: new GasFees(3, 3), timestamp: CHAIN_SECONDS } },
      }),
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
      sendToken,
    },
    prepare: async () => {
      await Promise.resolve()
      prepared = true
    },
    sponsor: () => Promise.resolve(SPONSOR),
    paylinks: () =>
      Promise.resolve({
        computeCommitmentHash: () => Promise.resolve(Fr.ZERO),
        createPaylinkContract,
      }),
    resolveTag: (tag) =>
      Promise.resolve(tag === "bob" ? resolved(BOB) : ({ status: "notFound" } as const)),
    contacts,
    msk: new Fr(99n),
    tag: "ada",
    network: Network.SANDBOX,
    networkId: ROLLUP,
    linkOrigin: ORIGIN,
    now: () => NOW,
    ...over,
  })
  return { made, sendToken, createPaylinkContract, contacts }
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
  it("sends base units to the name's account, with both names, the note and a sponsored fee", async () => {
    const { made, sendToken } = payments()
    const sent = await made.send({ amount: "12.5", tag: "@bob", note: "lunch" }, operation().op)
    expect(sent).toEqual({ txHash: SENT })
    const [to, amount, options] = sendToken.mock.calls[0]!
    expect(to.toString()).toBe(BOB)
    expect({ amount, raw: options?.useRawAmount }).toEqual({ amount: "12500000", raw: true })
    expect(options).toMatchObject({ recipientTag: "bob", senderTag: "ada", memo: "lunch" })
    expect(options?.sendOptions?.from).toEqual(SENDER)
    const fee = await options!.sendOptions!.fee!.paymentMethod!.getExecutionPayload()
    expect(fee.feePayer).toEqual(SPONSOR)
  })

  it("files the send on its operation before the proof, and has the sdk save its hash first", async () => {
    const { made, sendToken } = payments()
    const { op, saved } = operation()
    await made.send({ amount: "12.5", tag: "@bob", note: "lunch" }, op)
    expect(sendToken.mock.calls[0]![2]).toMatchObject({
      operationId: op.operationId,
      onTxHash: op.sent,
    })
    expect(saved).toEqual([
      {
        kind: "send",
        payload: {
          networkId: ROLLUP,
          token: expect.objectContaining({ address: TOKEN.toString(), symbol: "DAI", decimals: 6 }),
          amountAtomic: "12500000",
          to: BOB,
          toTag: "bob",
          memo: "lunch",
        },
      },
      { sent: SENT },
    ])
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
    await made.send({ amount: "5", tag: "bob" }, operation().op)
    await vi.waitFor(async () =>
      expect(
        (await contacts.all()).map(({ tag, name, autoAdded }) => ({ tag, name, autoAdded })),
      ).toEqual(book.map((row) => ({ ...row, autoAdded: undefined }))),
    )
  })

  it("sends whole units of a token with no decimals, which the app still writes with cents", async () => {
    const { made, sendToken } = payments({ decimals: 0 })
    await made.send({ amount: "5.00", tag: "bob" }, operation().op)
    expect(sendToken.mock.calls[0]![1]).toBe("5")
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
      name: "mainnet, where nothing pays its fee",
      payment: { amount: "5", tag: "bob" },
      over: { network: Network.MAINNET },
      code: "sponsorship.paused",
    },
  ])(
    "sends nothing for $name, and files nothing on its operation",
    async ({ payment, over, code }) => {
      const { made, sendToken } = payments(over)
      const { op, saved } = operation()
      await expect(made.send(payment, op)).rejects.toMatchObject({ code })
      expect(sendToken).not.toHaveBeenCalled()
      expect(saved).toEqual([])
    },
  )
})

describe("a paylink", () => {
  it("escrows base units for thirty days from the chain's clock, and names its sender", async () => {
    const { made, createPaylinkContract } = payments()
    const { op, saved } = operation()
    const created = await made.createPaylink({ amount: "3", note: "coffee" }, op)
    expect(created.txHash).toBe(LINKED)
    const [args, kind, options] = createPaylinkContract.mock.calls[0]!
    expect(kind).toBe(DEFAULT_CONTRACTS.paylinkDirect)
    // The link's operation keeps no row of its own: the hash is all it saves.
    expect(options).toMatchObject({ operationId: op.operationId, onTxHash: op.sent })
    expect(saved).toEqual([{ sent: LINKED }])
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
    const { url } = await payments({ created: link({ seed }) }).made.createPaylink(
      { amount: "3" },
      operation().op,
    )
    expect(decodeLinkFragment(url.slice(`${ORIGIN}/link#`.length))).toEqual({
      kind: LinkKind.Paylink,
      seed,
    })
  })

  it("makes none on mainnet, where nothing pays its fee", async () => {
    const { made, createPaylinkContract } = payments({ network: Network.MAINNET })
    await expect(made.createPaylink({ amount: "3" }, operation().op)).rejects.toMatchObject({
      code: "sponsorship.paused",
    })
    expect(createPaylinkContract).not.toHaveBeenCalled()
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
