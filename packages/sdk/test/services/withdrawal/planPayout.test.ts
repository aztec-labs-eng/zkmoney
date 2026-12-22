import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, type Address, type Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import {
  buildSwappedExecutorPayout,
  decodeExecutorPayout,
  type ExecutorRail,
} from "../../../src/oxide/withdrawal/executorPayout.js"
import {
  planPayout,
  planWithdrawal,
  type RouteBurn,
  type WithdrawalOptions,
} from "../../../src/services/withdrawal/planWithdrawal.js"
import {
  decodeWithdrawalMemo,
  encodeWithdrawalMemo,
} from "../../../src/services/withdrawal/withdrawalMemo.js"
import { buildFinalizationRequestCall } from "@obsidion/app-client/withdrawal_finalization_request.js"
import {
  EXECUTOR,
  MULTI_STEP,
  fakeChain,
  vaultHolding,
} from "../../oxide/holdings/holdingFixtures.js"

const token = AztecAddress.fromBigIntUnsafe(10n)
const from = AztecAddress.fromBigIntUnsafe(20n)
const BROADCASTER = AztecAddress.fromBigIntUnsafe(11n)
const tuple = {
  l2Token: token.toString(),
  portal: getAddress(`0x${"11".repeat(20)}`),
  token: getAddress(`0x${"33".repeat(20)}`),
  l2Broadcaster: BROADCASTER.toString(),
} as OxideEnvTuple
const recovery = { account: getAddress(`0x${"5a".repeat(20)}`), salt: new Fr(9n) }
const amount = 1_000n * 10n ** 18n
const nonce = `0x${"77".repeat(32)}` as Hex

/** A PXE that already holds the broadcaster, so registering it reads nothing. */
const wallet = {
  pxe: {
    getContractInstance: async () => ({ originalContractClassId: new Fr(1n) }),
    getContractArtifact: async () => ({}),
  },
  node: {},
} as never
const service = {
  oxideTuple: async () => null,
  getArtifactForInstance: () => getBroadcasterArtifact(),
} as never

describe("planPayout of a vault move", () => {
  const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce } })
  const recipient = EthAddress.fromString(EXECUTOR)

  async function vaultMove(over: { amount?: bigint } = {}) {
    const route = await readHoldingRoute(fakeChain(), HOLDING_ADAPTERS, vaultHolding("DaiUsds"))
    const { operation } = buildMove(route, {
      direction: "in",
      minOut: 7n,
      conversionMinOut: 9n,
      recipientCommitment: `0x${"01".repeat(32)}`,
      from,
      amount: over.amount ?? amount,
      proverTip: 0n,
      relayerTip: 2n,
      recovery,
      recoveryMemo: MEMO,
    })
    return { operation, executor: MULTI_STEP }
  }

  it("burns to the executor under the move's own route and memo", async () => {
    const multiStep = await vaultMove()
    const options = { tuple, multiStep }
    const payout = await planPayout(wallet, service, token, { from, recipient, amount }, options)
    expect(payout.executor).toEqual(recipient)
    expect(payout.userPayload).toEqual(multiStep.operation.userPayload)
    expect(payout.memo).toEqual(MEMO)

    const burn = { from, recipient, amount }
    const operation = await planWithdrawal(wallet, service, token, burn, options)
    expect(operation.executor).toEqual(recipient)
    expect(operation.recoveryMemo).toEqual(MEMO)
  })

  it("takes a route built for another sender, as a link's escrow burns one", async () => {
    const multiStep = await vaultMove()
    const escrow = AztecAddress.fromBigIntUnsafe(21n)
    const burn = { from: escrow, recipient, amount }
    const payout = await planPayout(wallet, service, token, burn, { tuple, multiStep })
    expect(payout.userPayload).toEqual(multiStep.operation.userPayload)
  })

  it("refuses a vault move built for another burn, or through another executor's adapters", async () => {
    const multiStep = await vaultMove()
    const burn = { from, recipient, amount }
    const refused = (options: { multiStep: RouteBurn }, code: string) =>
      expect(planPayout(wallet, service, token, burn, { tuple, ...options })).rejects.toMatchObject(
        { code },
      )
    await refused({ multiStep: await vaultMove({ amount: amount - 1n }) }, "invariant")
    const elsewhere = { ...MULTI_STEP, adapters: {} }
    await refused({ multiStep: { ...multiStep, executor: elsewhere } }, "move.routeMismatch")
  })
})

describe("planPayout of a payout on the executor", () => {
  const JAR = getAddress(`0x${"6a".repeat(20)}`)
  const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
  const jarTuple = { ...tuple, feeJar: JAR }
  const executorPayout: ExecutorRail = {
    fee: 5n,
    deployment: {
      executor: MULTI_STEP,
      portal: getAddress(tuple.portal),
      token: getAddress(tuple.token),
      feeJar: JAR,
    },
  }
  const burn = { from, recipient, amount, proverTip: 3n }
  const options: WithdrawalOptions = { tuple: jarTuple, executorPayout }
  const plan = (rail = executorPayout) =>
    planPayout(wallet, service, token, burn, { tuple: jarTuple, executorPayout: rail })

  it("burns to the executor, whose release pays the recipient", async () => {
    const payout = await plan()
    expect(payout.executor).toEqual(EthAddress.fromString(EXECUTOR))
    expect(decodeExecutorPayout(decodeMultiStepPayload(payout.userPayload), JAR)).toEqual({
      recipient: getAddress(recipient.toString()),
      fee: 5n,
    })
    expect(payout.memo).toEqual(Buffer.alloc(0))
  })

  it("broadcasts the release its deployment's portal pays, so a relayer can send it", async () => {
    const { finalizationRequest } = await plan()
    expect((finalizationRequest.broadcaster as BroadcasterContract).address).toEqual(BROADCASTER)
    expect(finalizationRequest.portal).toEqual(EthAddress.fromString(tuple.portal))
    expect(finalizationRequest.payoutToken).toEqual(EthAddress.fromString(tuple.token))

    const operation = await planWithdrawal(wallet, service, token, burn, options)
    const finalizationData = {
      executor: operation.executor,
      amount,
      proverTip: burn.proverTip,
      randomness: Fr.ZERO,
      withdrawalSignature: { sLo: Fr.ZERO, sHi: Fr.ZERO, rLo: Fr.ZERO, rHi: Fr.ZERO },
      userPayload: operation.userPayload,
    }
    // The broadcast's arguments: the request's portal, payout token, calldata and condition.
    const args = (call: object) => Reflect.get(call, "args")
    expect(args(operation.buildFinalizationRequestCall!(finalizationData))).toEqual(
      args(buildFinalizationRequestCall(finalizationRequest, finalizationData)),
    )
  })

  it("refuses a rail of another deployment", async () => {
    const elsewhere = (over: object) => ({
      ...executorPayout,
      deployment: { ...executorPayout.deployment, ...over },
    })
    const other = getAddress(`0x${"99".repeat(20)}`)
    for (const over of [{ portal: other }, { token: other }, { feeJar: other }]) {
      await expect(plan(elsewhere(over))).rejects.toMatchObject({
        code: "invariant",
      })
    }
  })

  it("refuses an unknown or incomplete source deployment", async () => {
    await expect(planPayout(wallet, service, token, burn, { executorPayout })).rejects.toThrow(
      "deployment is unavailable",
    )
    const other = AztecAddress.fromBigIntUnsafe(12n)
    await expect(planPayout(wallet, service, other, burn, options)).rejects.toThrow(
      "differs from its source deployment",
    )
    const silent = { ...jarTuple, l2Broadcaster: undefined }
    await expect(
      planPayout(wallet, service, token, burn, { tuple: silent, executorPayout }),
    ).rejects.toThrow("no broadcaster")
  })
})

describe("planPayout of a swapped payout on the executor", () => {
  const JAR = getAddress(`0x${"6a".repeat(20)}`)
  const PAYEE = getAddress(`0x${"66".repeat(20)}`)
  const adapter = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
  const executor = {
    ...MULTI_STEP,
    adapters: { makerPsm: adapter("a1"), uniswapV3: adapter("a4"), weth: adapter("a5") },
  }
  const { operation } = buildSwappedExecutorPayout(
    {
      fee: 5n,
      deployment: {
        executor,
        portal: getAddress(tuple.portal),
        token: getAddress(tuple.token),
        feeJar: JAR,
      },
    },
    {
      from,
      recipient: PAYEE,
      amount: 100n * 10n ** 18n,
      proverTip: 3n,
      relayerTip: 2n,
      output: "DAI",
      minOut: 0n,
      gas: { dai: 10n ** 18n, minOut: 1n },
      recovery,
      nonce,
    },
  )
  const burn = {
    from,
    recipient: EthAddress.fromString(EXECUTOR),
    amount: operation.amount,
    proverTip: 3n,
  }
  const plan = (recipient?: Address) =>
    planPayout(wallet, service, token, burn, {
      tuple: { ...tuple, feeJar: JAR },
      multiStep: { operation, executor, recipient },
    })

  it("takes the DAI the route pays its recipient straight, and no other stranger's", async () => {
    const payout = await plan(PAYEE)
    expect(payout.userPayload).toEqual(operation.userPayload)
    expect(decodeWithdrawalMemo(payout.memo)).toEqual({ executorPayout: { nonce } })
    for (const other of [undefined, adapter("99")]) {
      await expect(plan(other)).rejects.toMatchObject({ code: "move.routeMismatch" })
    }
  })
})
