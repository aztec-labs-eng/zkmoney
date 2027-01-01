// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * What a Savings move's burn asks of its release before it is signed, and what its withdrawal
 * record keeps of the request its batch made.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Hex } from "viem"
import { MOVE_FEE_USD } from "@obsidion/core/constants"
import { bridgeOfTuple } from "@obsidion/core/oxide"
import { directPayout, memoryStore } from "@obsidion/front-core"
import { buildExecutorPayout } from "@obsidion/sdk"
import { moveOperationId, movesPorts } from "@obsidion/wallet-features/flows/savings/movesSession"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../support/executor"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import { l1Reads, relaySponsor } from "../../support/relayBatches"
import { OXIDE_WITHDRAWER, portalDomain, releaseL1, releaseNode } from "../../support/releaseReads"
import { openTestSession } from "../../support/session"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const PORTAL = `0x${"70".repeat(20)}`
/** Main's deployment: the bridge a move into Savings burns on. */
const TUPLE = {
  ...EXECUTOR_TUPLE,
  portal: PORTAL,
  l2Token: `0x${"11".repeat(32)}`,
  accountFactory: `0x${"af".repeat(20)}`,
  oxideWithdrawer: OXIDE_WITHDRAWER,
}
const ADDRESS = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
const SECRET = new Fr(7n)
const AMOUNT = 25n * 10n ** 18n
/** The L1 the release request's quote reads; the account factory predicts the recovery account. */
const L1 = releaseL1(getAddress(`0x${"ac".repeat(20)}`))
const REGISTERED = relaySponsor()
/** What the account's rail has left to pay a batch. */
const allowance = { spendable: REGISTERED.allowance }
/** What the sdk reports of the burn's tx at the submit boundary. */
const SENT = {
  expiresAtMs: Date.now() + 60_000,
  finalizationRequests: [`0x${"ab".repeat(80)}` as Hex],
  relays: [{ requestId: `0x${"1d".repeat(32)}` as Hex, deadline: 2_000_086_400n }],
}

/** The chain's read of that allowance. */
const readAllowance = async () => ({
  subscribed: true,
  spendable: allowance.spendable,
  allowance: REGISTERED.allowance,
  refillPeriod: 86_400,
})

/** The token service's burn: it reports its tx, then its receipt. */
const burned = vi.fn(
  async (
    _recipient: unknown,
    _amount: string,
    _sponsor: unknown,
    opts: { withdrawal: unknown; onTxHash: (hash: string, tx: typeof SENT) => Promise<void> },
  ) => {
    await opts.onTxHash(L2_TX, SENT)
    return { txHash: L2_TX, blockNumber: 42 }
  },
)

/** The session's move account, and a burn into Savings on Main's bridge. */
async function open() {
  const session = openTestSession({
    auth: {
      getSecretKey: async () => SECRET,
      sessionKeys: async () => ({ secretKey: SECRET, authProvider: {} }),
    },
    wallet: { networkId: "0xnet", node: releaseNode({}), pxe: {}, advance: async () => {} },
    account: {
      getAddress: () => ADDRESS,
      getCompleteAddress: () => ({ toString: () => `${ADDRESS.toString()}:complete` }),
    },
    token: {
      getBalance: async () => 2n * AMOUNT,
      fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }),
      exitToL1PrivateSponsored: burned,
    },
    contractService: {},
    sponsors: { context: async () => REGISTERED },
  })
  assignReads(session.page.chain, {
    oxideTuple: async () => TUPLE,
    holdings: async () => ({ holdings: [] }),
    txAmountCap: async () => 4n * AMOUNT,
    multiStepExecutor: async () => EXECUTOR,
    portalDomain: async () => portalDomain(PORTAL),
    ...l1Reads(L1),
  })
  const ports = movesPorts(
    Object.create(session, {
      auth: { value: session.page.auth },
      balances: { value: session.balances.view },
      sighted: { value: memoryStore(false).readonly },
    }),
    readAllowance,
  )
  const { account } = await ports.ready()
  // The route's burn, as its builder hands it over: here the executor pays one recipient.
  const { rail } = await directPayout(session.page.chain, TUPLE as never)
  const operation = buildExecutorPayout(
    { ...rail, fee: MOVE_FEE_USD },
    {
      from: ADDRESS,
      recipient: EthAddress.fromString(`0x${"dd".repeat(20)}`),
      amount: AMOUNT,
      proverTip: 0n,
    },
  )
  const request = {
    operationId: moveOperationId(),
    withdrawalLocalId: "move-burn",
    source: bridgeOfTuple(TUPLE as never),
    amount: AMOUNT,
    direction: "in" as const,
    holdingId: "savings",
    nonce: `0x${"01".repeat(32)}` as Hex,
    target: EXECUTOR.address,
    withdrawal: {
      multiStep: { operation, executor: EXECUTOR, measured: "SAVINGS_ENTRY" as const },
    },
    fee: MOVE_FEE_USD,
  }
  return { session, account, request }
}

describe("a Savings move's burn", () => {
  beforeEach(() => {
    burned.mockClear()
    allowance.spendable = REGISTERED.allowance
  })
  afterEach(() => closeTestSession())

  it("requests its release at the offer read now, and its record keeps the request", async () => {
    const { session, account, request } = await open()
    expect(await account.burn(request)).toEqual({ txHash: L2_TX, blockNumber: 42 })

    const [, , sponsor, opts] = burned.mock.calls[0]!
    expect(sponsor).toBe(REGISTERED)
    expect(opts.withdrawal).toMatchObject({
      tuple: TUPLE,
      multiStep: request.withdrawal.multiStep,
      release: { domain: portalDomain(PORTAL), latency: undefined },
    })
    // What a later request for the release needs is on the burn's record, which the move names.
    const [relay] = SENT.relays
    expect(await session.withdrawals.get(request.withdrawalLocalId)).toMatchObject({
      phase: "l2_mined",
      l2TxHash: L2_TX,
      finalizationRequest: SENT.finalizationRequests[0],
      relay: { requestId: relay!.requestId, deadline: Number(relay!.deadline), attempt: 0 },
      withdrawalFee: MOVE_FEE_USD.toString(),
      measuredRelease: "SAVINGS_ENTRY",
      vaultMove: { nonce: request.nonce },
    })
  })

  it("refuses a move whose release the allowance cannot pay, before a record exists or anything is signed", async () => {
    allowance.spendable = 1n
    const { session, account, request } = await open()
    await expect(account.burn(request)).rejects.toMatchObject({
      code: "sponsorship.allowanceExhausted",
    })
    expect(burned).not.toHaveBeenCalled()
    expect(await session.withdrawals.get(request.withdrawalLocalId)).toBeUndefined()
  })
})
