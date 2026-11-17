// A withdrawal's burn over a token, a chain and a session that exist only in this file.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  createWithdrawals,
  fixed,
  memoryBackend,
  openDatabase,
  RegistrationPendingError,
  runOperation,
  type ScreeningVerdict,
  type WithdrawPlan,
} from "@obsidion/front-core"
import type { ClaimSponsorContext, ObsidionAccount, WithdrawalExecutor } from "@obsidion/sdk"
import { getAddress } from "viem"
import { describe, expect, it } from "vitest"
import type { WithdrawSent } from "../src/app/withdraw"
import { openWithdrawBurn, type WithdrawBurnDeps } from "../src/app/withdrawBurn"

const DAI = 10n ** 18n
const RECIPIENT = getAddress("0x00000000000000000000000000000000000000aa")
const PORTAL = getAddress("0x0000000000000000000000000000000000000002")
const BURN = `0x${"0b".repeat(32)}`
const FROM = AztecAddress.fromStringUnsafe(`0x${"1f".repeat(32)}`)
const ACCOUNT = { getAddress: () => FROM } as unknown as ObsidionAccount
/** The registered rail's context, with the subscribe leg an account that holds no note carries. */
const SPONSOR = {
  fpcAddress: AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`),
  railId: 1,
  subscribe: { gate: { kind: "registration" } },
} as unknown as ClaimSponsorContext
const ESCROWS = getAddress("0x0000000000000000000000000000000000000004")
const TUPLE = {
  l2Token: "0x03",
  portal: PORTAL,
  token: "0x0000000000000000000000000000000000000001",
  plainWithdrawalExecutor: "0x0000000000000000000000000000000000000008",
  swapEscrowFactoryV2: ESCROWS,
  l2Broadcaster: "0x07",
} as unknown as OxideEnvTuple
/** The account's Oxide account and its secret, which can take a swap's escrow back. */
const RECOVERER = {
  account: getAddress("0x00000000000000000000000000000000000000ee"),
  secret: { toString: () => `0x${"5e".repeat(32)}` },
}

const plan = (over: Partial<WithdrawPlan> = {}): WithdrawPlan => ({
  recipient: RECIPIENT,
  name: "Ada",
  chainId: 31_337,
  coin: "DAI",
  amountAtomic: 12n * DAI,
  gasAtomic: 0n,
  burnAtomic: 12n * DAI,
  receivedAtomic: 11n * DAI,
  receivedDecimals: 18,
  speed: "standard",
  proverTip: 0n,
  route: {
    kind: "direct",
    quote: { amountOut: 11n * DAI, decimals: 18, relayerTip: 0n, floorAtomic: DAI },
  },
  fresh: false,
  ...over,
})

/** What the token was asked to burn, and on whose fee. */
interface Exit {
  recipient: string
  amount: string
  sponsor: ClaimSponsorContext
  account?: ObsidionAccount
  operationId?: string
  rawAmount?: boolean
  /** The escrow the burn's swap leg commits to. */
  swap?: string
}

/** A burn whose node takes it at once, and whose block comes when the test says. */
function burnOver(over: Partial<WithdrawBurnDeps> = {}, refused?: Error) {
  const now = Date.now
  const db = openDatabase(memoryBackend())
  const operations = createOperations({ db, now })
  const withdrawals = createWithdrawals({ db, now })
  const prover = createProver({ now })
  const exits: Exit[] = []
  const noted: ClaimSponsorContext[] = []
  const recovered: OxideEnvTuple[] = []
  let mine!: () => void
  const mined = new Promise<void>((resolve) => (mine = resolve))
  const deps: WithdrawBurnDeps = {
    token: {
      fetchTokenInformation: () => Promise.resolve({ decimals: 18 }),
      async exitToL1PrivateSponsored(l1Recipient, amount, sponsor, options) {
        exits.push({
          recipient: l1Recipient.toString(),
          amount,
          sponsor,
          account: options.userAccount,
          operationId: options.operationId,
          rawAmount: options.useRawAmount,
          ...(options.withdrawal?.swap && {
            swap: options.withdrawal.swap.escrowArgs.recoveryCommitment,
          }),
        })
        if (refused) throw refused
        await options.onTxHash?.(BURN, { expiresAtMs: now() + 60_000 })
        await mined
        return {
          txHash: BURN,
          amount: BigInt(amount),
          humanReadableAmount: "12",
          l1Recipient: l1Recipient.toString(),
          blockNumber: 7,
        }
      },
    } as WithdrawBurnDeps["token"],
    account: ACCOUNT,
    prepare: () => Promise.resolve(),
    sponsor: () => Promise.resolve(SPONSOR),
    sponsorMined: (sponsor) => void noted.push(sponsor),
    chain: {
      oxideTuple: { read: () => Promise.resolve(TUPLE) },
      tokenMetadata: () => ({ read: () => Promise.resolve({ symbol: "DAI", decimals: 18 }) }),
      withdrawalExecutorAt: () => ({
        read: () => Promise.resolve({ portal: PORTAL, fee: 3n } as WithdrawalExecutor),
      }),
    } as unknown as WithdrawBurnDeps["chain"],
    l1: {} as never,
    async swapRecoverer(tuple) {
      recovered.push(tuple)
      return RECOVERER
    },
    session: {
      wallet: fixed("wallet", { networkId: "0x01", node: {} } as never),
      withdrawals,
      operations,
      db,
      page: { now, prover },
      wake: () => {},
      withdrawalTracker: { name: "withdrawalTracker" } as never,
    },
    ...over,
  }
  const sent: WithdrawSent[] = []
  const burn = (burned = plan(), verdict: ScreeningVerdict = { compliant: true }) =>
    runOperation(
      { operations, page: { prover, now } },
      { operationId: "withdraw_1", flow: "withdraw", summary: "$12 to Ada" },
      (op) =>
        openWithdrawBurn(deps)(
          op,
          burned,
          { screen: () => Promise.resolve(verdict) },
          () => {},
          (s) => sent.push(s),
        ),
    )
  return { burn, mine, exits, sent, noted, recovered, withdrawals }
}

describe("a withdrawal's burn", () => {
  it("burns DAI on the ClaimFPC's rail as the account, hears the node take it, and notes the rail once mined", async () => {
    const page = burnOver()
    const burning = page.burn()
    await expect.poll(() => page.sent.length).toBe(1)
    const { localId } = page.sent[0]!
    const seeded = await page.withdrawals.get(localId)
    expect({
      sent: page.sent,
      phase: seeded?.phase,
      hash: seeded?.l2TxHash,
      noted: page.noted,
    }).toEqual({ sent: [{ localId, txHash: BURN }], phase: "submitting", hash: BURN, noted: [] })
    page.mine()
    const record = await burning
    expect({
      exits: page.exits,
      noted: page.noted,
      record: {
        recipient: record.recipient,
        alias: record.recipientAlias,
        rawAmount: record.rawAmount,
        withdrawalFee: record.withdrawalFee,
        tokenSymbol: record.tokenSymbol,
        blockNumber: record.blockNumber,
        mined: record.phase !== "submitting" && record.phase !== "failed",
      },
    }).toEqual({
      exits: [
        {
          recipient: RECIPIENT.toLowerCase(),
          amount: (12n * DAI).toString(),
          sponsor: SPONSOR,
          account: ACCOUNT,
          operationId: "withdraw_1",
          rawAmount: true,
        },
      ],
      noted: [SPONSOR],
      record: {
        recipient: RECIPIENT,
        alias: "Ada",
        rawAmount: (12n * DAI).toString(),
        withdrawalFee: "3",
        tokenSymbol: "DAI",
        blockNumber: 7,
        mined: true,
      },
    })
  })

  it.each([
    { coin: "USDC", amountOut: 11_000_000n, decimals: 6 },
    { coin: "USDT", amountOut: 11_000_000n, decimals: 6 },
    { coin: "ETH", amountOut: 4n * 10n ** 15n, decimals: 18 },
  ] as const)(
    "burns $coin to a swap escrow that pays the recipient, and keeps the swap on the record",
    async ({ coin, amountOut, decimals }) => {
      const page = burnOver()
      const quote = { amountOut, decimals, relayerTip: 5n, floorAtomic: DAI }
      const burning = page.burn(
        plan({
          coin,
          receivedAtomic: amountOut,
          receivedDecimals: decimals,
          route: { kind: "swap", quote },
        }),
      )
      await expect.poll(() => page.sent.length).toBe(1)
      page.mine()
      const record = await burning
      const escrow = record.swapEscrow?.toLowerCase()
      expect({
        paid: page.exits.map(({ recipient, amount, swap }) => ({ recipient, amount, swap })),
        recovered: page.recovered,
        record: {
          recipient: record.recipient,
          output: record.swapOutput,
          factory: record.swapEscrowFactory,
          relayerTip: record.swapRelayerTip,
          estimate: record.swapEstimatedOut,
          decimals: record.swapOutputDecimals,
        },
      }).toEqual({
        paid: [
          {
            recipient: escrow,
            amount: (12n * DAI).toString(),
            swap: record.swapRecoveryCommitment,
          },
        ],
        recovered: [TUPLE],
        record: {
          recipient: RECIPIENT,
          output: coin,
          factory: ESCROWS,
          relayerTip: "5",
          estimate: amountOut.toString(),
          decimals,
        },
      })
      expect(escrow).not.toBe(RECIPIENT.toLowerCase())
    },
  )

  it.each<{
    refusal: string
    over?: Partial<WithdrawBurnDeps>
    burned?: WithdrawPlan
    verdict?: ScreeningVerdict
    code: string
    data?: Record<string, string>
  }>([
    {
      refusal: "a bridge-out, which the page quotes none of",
      burned: plan({ coin: "USDC", route: { kind: "bridge", choice: {} as never } }),
      code: "invariant",
    },
    { refusal: "a gas share", burned: plan({ gasAtomic: DAI }), code: "invariant" },
    {
      refusal: "a recipient the screening refuses",
      verdict: { compliant: false },
      code: "sweep.addressBlocked",
    },
    {
      refusal: "a recipient the screening refuses with a reason",
      verdict: {
        compliant: false,
        reason: { code: "sanctioned", message: "a sanctioned address" },
      },
      code: "sweep.addressRefused",
      data: { reason: "a sanctioned address" },
    },
    {
      refusal: "an account whose registration has not reached the rollup",
      over: { sponsor: () => Promise.reject(new RegistrationPendingError({ pending: "message" })) },
      code: "sponsorship.registrationPending",
    },
  ])("refuses $refusal before any record", async ({ over, burned, verdict, code, data }) => {
    const page = burnOver(over)
    const refused = await page.burn(burned, verdict).catch((e: unknown) => e)
    expect({
      refused,
      records: await page.withdrawals.all(),
      exits: page.exits,
      noted: page.noted,
    }).toMatchObject({
      refused: { code, ...(data && { data }) },
      records: [],
      exits: [],
      noted: [],
    })
  })

  it.each([
    ["Insufficient fee payer balance (required=2, available=1)", "sponsorship.paused"],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "sponsorship.feesTooHigh"],
    ["Assertion failed: allowance exhausted", "sponsorship.allowanceExhausted"],
  ])("words a burn the ClaimFPC refused for %s as %s, and notes no rail", async (text, code) => {
    const page = burnOver({}, new Error("Proving failed", { cause: new Error(text) }))
    const refused = await page.burn().catch((e: unknown) => e)
    const [record] = await page.withdrawals.all()
    expect({ refused, failure: record?.failure, noted: page.noted }).toMatchObject({
      refused: { code },
      failure: { code },
      noted: [],
    })
  })
})
