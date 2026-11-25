// Payments over an account, a token and a node that exist only in this file.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { Network, PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import { decodeRequestInline, type RegistryTagResolution } from "@obsidion/front-core/headless"
import {
  DEFAULT_CONTRACTS,
  decodeLinkFragment,
  decodePaylinkInline,
  LinkKind,
  randomLinkKey,
  type PaylinkParams,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { openPayments, type PaymentsDeps } from "../src/app/payments"

const SENDER = AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`)
const BOB = `0x${"2b".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const SPONSOR = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)
const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const ORIGIN = "https://wallet.test"
const LINKED = `0x${"0f".repeat(32)}`
const NOW = 1_800_000_000_000
const CHAIN_SECONDS = 1_700_000_000n
const DAY = 86_400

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

type Options = Partial<PaymentsDeps> & {
  created?: PaylinkParams
  /** What the node says of a transaction, at each poll. */
  receipts?: () => Receipt
}

function payments({ created = link(), receipts = () => "mined", ...over }: Options = {}) {
  /** The page's clock, which only a poll's wait moves. */
  let clock = NOW
  type Paylinks = Awaited<ReturnType<PaymentsDeps["paylinks"]>>
  const createPaylinkContract = vi.fn<Paylinks["createPaylinkContract"]>(() =>
    Promise.resolve({ ...created, fallbackSecret: new Fr(14n), txHash: LINKED }),
  )
  const node = {
    getNodeInfo: () => Promise.resolve({ txsLimits: { gas: new Gas(1_000, 2_000) } }),
    getCurrentMinFees: () => Promise.resolve(new GasFees(1, 1)),
    getBlockData: () =>
      Promise.resolve({
        header: { globalVariables: { gasFees: new GasFees(3, 3), timestamp: CHAIN_SECONDS } },
      }),
    getTxReceipt: () => Promise.resolve(receipt(receipts())),
  } as unknown as AztecNode
  const made = openPayments({
    node,
    account: {
      getAddress: () => SENDER,
      makeSpendMetadataResolver: () => Promise.resolve(() => Promise.resolve([])),
    } as unknown as PaymentsDeps["account"],
    token: {
      tokenAddress: TOKEN,
      fetchTokenInformation: () =>
        Promise.resolve({ address: TOKEN.toString(), name: "Dai", symbol: "DAI", decimals: 6 }),
    },
    // These cases make no send, so nothing reads the Session.
    session: {} as PaymentsDeps["session"],
    prepare: () => Promise.resolve(),
    sponsor: () => Promise.resolve(SPONSOR),
    paylinks: () =>
      Promise.resolve({
        computeCommitmentHash: () => Promise.resolve(Fr.ZERO),
        createPaylinkContract,
      }),
    resolveTag: (tag) =>
      Promise.resolve(tag === "bob" ? resolved(BOB) : ({ status: "notFound" } as const)),
    pace: { wait: (ms) => Promise.resolve(void (clock += ms)) },
    msk: new Fr(99n),
    tag: "ada",
    network: Network.SANDBOX,
    networkId: ROLLUP,
    linkOrigin: ORIGIN,
    now: () => clock,
    ...over,
  })
  return { made, createPaylinkContract, waited: () => clock - NOW }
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

describe("waiting for a block", () => {
  it.each([
    {
      name: "is in a block",
      states: ["pending", "pending", "mined"],
      waited: 4_000,
      ends: "mined",
    },
    // A block holds it, but it changed nothing.
    {
      name: "reverted in its block",
      states: ["pending", "reverted"],
      waited: 2_000,
      ends: "reverted",
    },
    // A node can call a transaction dropped in the moment after it took it.
    { name: "stays dropped", states: ["dropped"], waited: 12_000, ends: "dropped" },
    {
      name: "has sat in the pool for five minutes",
      states: ["pending"],
      waited: 300_000,
      ends: "unknown",
    },
  ] as { name: string; states: Receipt[]; waited: number; ends: string }[])(
    "holds the next payment until its transaction $name, and says so",
    async ({ states, waited, ends }) => {
      const page = payments({ receipts: () => (states.length > 1 ? states.shift()! : states[0]!) })
      const ended = await (await page.made.createPaylink({ amount: "5" })).included
      expect(ended).toBe(ends)
      expect(page.waited()).toBe(waited)
    },
  )

  it("reads the receipt once more when one wait outlasts the five minutes", async () => {
    // A page iOS suspended mid-wait wakes past the limit with its last read still pending.
    let clock = NOW
    const states: Receipt[] = ["pending", "mined"]
    const page = payments({
      receipts: () => states.shift() ?? "mined",
      now: () => clock,
      pace: { wait: () => Promise.resolve(void (clock += 6 * 60_000)) },
    })
    const ended = await (await page.made.createPaylink({ amount: "5" })).included
    expect(ended).toBe("mined")
    expect(states).toEqual([])
  })

  it.each(["mined", "reverted", "dropped"] as const)(
    "watches a transaction past the five minutes until it is %s",
    async (ending) => {
      // Ten minutes in the pool, then the ending.
      const states: Receipt[] = [...Array<Receipt>(300).fill("pending"), ending]
      const page = payments({ receipts: () => states.shift() ?? ending })
      expect(await page.made.watch(LINKED)).toBe(ending)
      expect(page.waited()).toBe(600_000)
    },
  )
})

describe("a paylink", () => {
  it("escrows base units for thirty days from the chain's clock, and names its sender", async () => {
    const { made, createPaylinkContract } = payments()
    const created = await made.createPaylink({ amount: "3", note: "coffee" })
    expect(created.txHash).toBe(LINKED)
    const [args, kind] = createPaylinkContract.mock.calls[0]!
    expect(kind).toBe(DEFAULT_CONTRACTS.paylinkDirect)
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

  it("makes none on mainnet, where nothing pays its fee", async () => {
    const { made, createPaylinkContract } = payments({ network: Network.MAINNET })
    await expect(made.createPaylink({ amount: "3" })).rejects.toMatchObject({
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
})
