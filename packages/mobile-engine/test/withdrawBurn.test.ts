// A withdrawal's burn over a token, a chain and a session that exist only in this file.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  createWithdrawals,
  fixed,
  memoryBackend,
  openDatabase,
  runOperation,
  type ScreeningVerdict,
  type WithdrawPlan,
} from "@obsidion/front-core"
import type { WithdrawalExecutor } from "@obsidion/sdk"
import { getAddress } from "viem"
import { describe, expect, it } from "vitest"
import type { WithdrawSent } from "../src/app/withdraw"
import { openWithdrawBurn, type WithdrawBurnDeps } from "../src/app/withdrawBurn"

const DAI = 10n ** 18n
const RECIPIENT = getAddress("0x00000000000000000000000000000000000000aa")
const PORTAL = getAddress("0x0000000000000000000000000000000000000002")
const BURN = `0x${"0b".repeat(32)}`
const FROM = AztecAddress.fromStringUnsafe(`0x${"1f".repeat(32)}`)
const TUPLE = {
  l2Token: "0x03",
  portal: PORTAL,
  token: "0x0000000000000000000000000000000000000001",
  plainWithdrawalExecutor: "0x0000000000000000000000000000000000000008",
} as unknown as OxideEnvTuple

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

/** What the token was asked to burn. */
interface Exit {
  recipient: string
  amount: string
  operationId?: string
  rawAmount?: boolean
  proverTip?: bigint
}

/** A burn whose node takes it at once, and whose block comes when the test says. */
function burnOver(over: Partial<WithdrawBurnDeps> = {}) {
  const now = Date.now
  const db = openDatabase(memoryBackend())
  const operations = createOperations({ db, now })
  const withdrawals = createWithdrawals({ db, now })
  const prover = createProver({ now })
  const exits: Exit[] = []
  let mine!: () => void
  const mined = new Promise<void>((resolve) => (mine = resolve))
  const deps: WithdrawBurnDeps = {
    network: Network.TESTNET,
    token: {
      fetchTokenInformation: () => Promise.resolve({ decimals: 18 }),
      async exitToL1Private(
        l1Recipient: { toString(): string },
        amount: string,
        options: {
          operationId?: string
          useRawAmount?: boolean
          proverTip?: bigint
          sendOptions: object
        },
      ) {
        exits.push({
          recipient: l1Recipient.toString(),
          amount,
          operationId: options.operationId,
          rawAmount: options.useRawAmount,
          ...(options.proverTip ? { proverTip: options.proverTip } : {}),
        })
        const { onTxHash } = options.sendOptions as {
          onTxHash(hash: string, tx: object): Promise<void>
        }
        await onTxHash(BURN, { expiresAtMs: now() + 60_000 })
        return {
          txHash: Promise.resolve(BURN),
          txPromise: mined.then(() => ({
            txHash: BURN,
            amount: BigInt(amount),
            humanReadableAmount: "12",
            l1Recipient: l1Recipient.toString(),
            blockNumber: 7,
          })),
          sentTx: new Promise(() => {}),
        }
      },
    } as unknown as WithdrawBurnDeps["token"],
    account: {
      getAddress: () => FROM,
      makeSpendMetadataResolver: () => Promise.resolve((() => undefined) as never),
    },
    prepare: () => Promise.resolve(),
    fee: () => Promise.resolve({} as never),
    chain: {
      oxideTuple: { read: () => Promise.resolve(TUPLE) },
      tokenMetadata: () => ({ read: () => Promise.resolve({ symbol: "DAI", decimals: 18 }) }),
      withdrawalExecutorAt: () => ({
        read: () => Promise.resolve({ portal: PORTAL, fee: 3n } as WithdrawalExecutor),
      }),
    } as unknown as WithdrawBurnDeps["chain"],
    l1: {} as never,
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
  return { burn, mine, exits, sent, withdrawals }
}

describe("a withdrawal's burn", () => {
  it("burns DAI to the recipient, hears the node take it, and marks it mined", async () => {
    const page = burnOver()
    const burning = page.burn()
    await expect.poll(() => page.sent.length).toBe(1)
    const { localId } = page.sent[0]!
    const seeded = await page.withdrawals.get(localId)
    expect({ sent: page.sent, phase: seeded?.phase, hash: seeded?.l2TxHash }).toEqual({
      sent: [{ localId, txHash: BURN }],
      phase: "submitting",
      hash: BURN,
    })
    page.mine()
    const record = await burning
    expect({
      exits: page.exits,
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
          operationId: "withdraw_1",
          rawAmount: true,
        },
      ],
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

  it("burns a Faster plan with its prover tip, and keeps the tip on the record", async () => {
    const page = burnOver()
    const burning = page.burn(plan({ speed: "faster", proverTip: DAI / 10n }))
    await expect.poll(() => page.sent.length).toBe(1)
    page.mine()
    const record = await burning
    expect({ burned: page.exits[0]?.proverTip, kept: record.proverTip }).toEqual({
      burned: DAI / 10n,
      kept: `${DAI / 10n}`,
    })
  })

  const swap = plan({ coin: "USDC", route: { kind: "swap", quote: plan().route as never } })
  it.each<{
    refusal: string
    over?: Partial<WithdrawBurnDeps>
    burned?: WithdrawPlan
    verdict?: ScreeningVerdict
    code: string
    data?: Record<string, string>
  }>([
    {
      refusal: "mainnet, whose SponsorFPC pays nothing",
      over: { network: Network.MAINNET },
      code: "sponsorship.paused",
    },
    { refusal: "a swap, which the page quotes none of", burned: swap, code: "invariant" },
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
  ])("refuses $refusal before any record", async ({ over, burned, verdict, code, data }) => {
    const page = burnOver(over)
    const refused = await page.burn(burned, verdict).catch((e: unknown) => e)
    expect({ refused, records: await page.withdrawals.all(), exits: page.exits }).toMatchObject({
      refused: { code, ...(data && { data }) },
      records: [],
      exits: [],
    })
  })
})
