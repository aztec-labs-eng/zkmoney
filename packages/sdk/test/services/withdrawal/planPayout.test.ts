import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  StablecoinWithdrawalRoute,
  decodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/contracts"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, type Address, type Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import {
  buildSwappedExecutorPayout,
  decodeExecutorPayout,
  type ExecutorPayoutRail,
} from "../../../src/oxide/withdrawal/executorPayout.js"
import {
  planPayout,
  planWithdrawal,
  stablecoinUserPayload,
  type WithdrawalOptions,
} from "../../../src/services/withdrawal/plainWithdrawal.js"
import {
  decodeWithdrawalMemo,
  encodeWithdrawalMemo,
} from "../../../src/services/withdrawal/withdrawalMemo.js"
import { buildFinalizationRequestCall } from "@obsidion/app-client/withdrawal_finalization_request.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  EXECUTOR,
  MULTI_STEP,
  fakeChain,
  vaultHolding,
} from "../../oxide/holdings/holdingFixtures.js"

const token = AztecAddress.fromBigIntUnsafe(10n)
const from = AztecAddress.fromBigIntUnsafe(20n)
const BROADCASTER = AztecAddress.fromBigIntUnsafe(11n)
const FEE = 7n
const tuple = {
  l2Token: token.toString(),
  portal: getAddress(`0x${"11".repeat(20)}`),
  token: getAddress(`0x${"33".repeat(20)}`),
  plainWithdrawalExecutor: getAddress(`0x${"44".repeat(20)}`),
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
const service = { getArtifactForInstance: () => getBroadcasterArtifact() } as never

/** An L1 whose executor takes `FEE`. */
const l1 = () =>
  ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "FEE" ? FEE : undefined,
  } as never)

const PLAIN_EXECUTOR = EthAddress.fromString(tuple.plainWithdrawalExecutor!)

describe("planPayout", () => {
  it("burns to the recipient through the plain executor, with no memo", async () => {
    const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
    const burn = { from, recipient, amount }
    const payout = await planPayout(wallet, service, token, burn, { tuple, l1: l1() })
    expect(payout.executor).toEqual(PLAIN_EXECUTOR)
    expect(payout.plainWithdrawal).toEqual({ executor: PLAIN_EXECUTOR, fee: FEE })
    expect(decodePlainWithdrawalPayload(payout.userPayload)).toEqual({
      recipient,
      relayerTip: WITHDRAW_RELAYER_TIP,
    })
    expect((payout.finalizationRequest.broadcaster as BroadcasterContract).address).toEqual(
      BROADCASTER,
    )
    expect(payout.finalizationRequest.portal).toEqual(EthAddress.fromString(tuple.portal))
    expect(payout.finalizationRequest.payoutToken).toEqual(EthAddress.fromString(tuple.token))
    expect(payout.memo).toEqual(Buffer.alloc(0))
  })
})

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
    const options = { tuple, l1: l1(), multiStep }
    const payout = await planPayout(wallet, service, token, { from, recipient, amount }, options)
    expect(payout.executor).toEqual(recipient)
    expect(payout.plainWithdrawal).toEqual({
      executor: EthAddress.fromString(tuple.plainWithdrawalExecutor!),
      fee: FEE,
    })
    expect(payout.userPayload).toEqual(multiStep.operation.userPayload)
    expect(payout.memo).toEqual(MEMO)
    expect(payout.finalizationRequest.broadcaster.address).toEqual(BROADCASTER)

    const { operation } = await planWithdrawal(
      wallet,
      service,
      token,
      { from, recipient, amount },
      options,
    )
    expect(operation.executor).toEqual(recipient)
    expect(operation.recoveryMemo).toEqual(MEMO)
  })

  it("takes a route built for another sender, as a link's escrow burns one", async () => {
    const multiStep = await vaultMove()
    const escrow = AztecAddress.fromBigIntUnsafe(21n)
    const burn = { from: escrow, recipient, amount }
    const payout = await planPayout(wallet, service, token, burn, { tuple, l1: l1(), multiStep })
    expect(payout.userPayload).toEqual(multiStep.operation.userPayload)
  })

  it("refuses a vault move built for another burn, or through another executor's adapters", async () => {
    const multiStep = await vaultMove()
    const burn = { from, recipient, amount }
    const refused = (options: Partial<WithdrawalOptions>, code: string) =>
      expect(
        planPayout(wallet, service, token, burn, { tuple, l1: l1(), multiStep, ...options }),
      ).rejects.toMatchObject({ code })
    await refused({ multiStep: await vaultMove({ amount: amount - 1n }) }, "invariant")
    const elsewhere = { ...MULTI_STEP, adapters: {} }
    await refused({ multiStep: { ...multiStep, executor: elsewhere } }, "move.routeMismatch")
  })
})

describe("planPayout of a payout on the executor", () => {
  const JAR = getAddress(`0x${"6a".repeat(20)}`)
  const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
  const jarTuple = { ...tuple, feeJar: JAR }
  const executorPayout: ExecutorPayoutRail = {
    fee: 5n,
    deployment: {
      executor: MULTI_STEP,
      portal: getAddress(tuple.portal),
      token: getAddress(tuple.token),
      feeJar: JAR,
    },
  }
  const burn = { from, recipient, amount, proverTip: 3n }
  const plan = (over: Partial<WithdrawalOptions> = {}) =>
    planPayout(wallet, service, token, burn, { tuple: jarTuple, l1: l1(), executorPayout, ...over })

  it("burns to the executor, whose release pays the recipient", async () => {
    const payout = await plan()
    expect(payout.executor).toEqual(EthAddress.fromString(EXECUTOR))
    expect(decodeExecutorPayout(decodeMultiStepPayload(payout.userPayload), JAR)).toEqual({
      recipient: getAddress(recipient.toString()),
      fee: 5n,
    })
    // The request names no target, so the relayer sends the release to the portal itself.
    expect(payout.finalizationRequest.target).toBeUndefined()
    expect(payout.memo).toEqual(Buffer.alloc(0))
  })

  it("refuses a rail of another deployment, and a second settlement beside it", async () => {
    const elsewhere = (over: object) => ({
      ...executorPayout,
      deployment: { ...executorPayout.deployment, ...over },
    })
    const other = getAddress(`0x${"99".repeat(20)}`)
    for (const over of [{ portal: other }, { token: other }, { feeJar: other }]) {
      await expect(plan({ executorPayout: elsewhere(over) })).rejects.toMatchObject({
        code: "invariant",
      })
    }
    await expect(plan({ stablecoin: { route: "DAI" } })).rejects.toMatchObject({
      code: "invariant",
    })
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
      l1: l1(),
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

describe("planPayout of a stablecoin payout", () => {
  const STABLECOIN = getAddress(`0x${"5c".repeat(20)}`)
  const SUBSIDY = getAddress(`0x${"5d".repeat(20)}`)
  const stablecoinTuple = {
    ...tuple,
    stablecoinWithdrawalExecutor: STABLECOIN,
    stablecoinWithdrawalSubsidy: SUBSIDY,
  } as OxideEnvTuple
  const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
  /** An L1 whose stablecoin executor takes `FEE` and pays the portal's token. */
  const stablecoinL1 = {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "FEE" ? FEE : tuple.token,
  } as never
  const options = (over: Partial<WithdrawalOptions> = {}): WithdrawalOptions => ({
    tuple: stablecoinTuple,
    l1: stablecoinL1,
    stablecoin: { route: "DAI" },
    ...over,
  })

  it("pays the recipient DAI through the stablecoin executor, whose subsidy the request targets", async () => {
    const burn = { from, recipient, amount }
    const payout = await planPayout(wallet, service, token, burn, options())
    expect(payout.executor).toEqual(EthAddress.fromString(STABLECOIN))
    expect(payout.plainWithdrawal).toEqual({
      executor: EthAddress.fromString(STABLECOIN),
      fee: FEE,
    })
    // The email proof binds this payload without planning the burn.
    expect(payout.userPayload).toEqual(stablecoinUserPayload(recipient))
    expect(payout.finalizationRequest.target).toEqual(EthAddress.fromString(SUBSIDY))
    expect(payout.finalizationRequest.portal).toEqual(EthAddress.fromString(tuple.portal))
    expect(payout.memo).toEqual(Buffer.alloc(0))

    const { operation } = await planWithdrawal(wallet, service, token, burn, options())
    expect(operation.executor).toEqual(EthAddress.fromString(STABLECOIN))
    const finalizationData = {
      executor: operation.executor,
      amount,
      proverTip: 0n,
      randomness: Fr.ZERO,
      withdrawalSignature: { sLo: Fr.ZERO, sHi: Fr.ZERO, rLo: Fr.ZERO, rHi: Fr.ZERO },
      userPayload: operation.userPayload,
    }
    // The broadcast's arguments: the request's target, payout token, calldata and condition.
    const args = (call: object) => Reflect.get(call, "args")
    expect(args(operation.buildFinalizationRequestCall!(finalizationData))).toEqual(
      args(buildFinalizationRequestCall(payout.finalizationRequest, finalizationData)),
    )
  })

  it.each([
    ["USDC", StablecoinWithdrawalRoute.USDC],
    ["USDT", StablecoinWithdrawalRoute.USDT],
  ] as const)(
    "pays %s out of the executor's swap, with its minimum and a recovery its memo's nonce rebuilds",
    async (output, route) => {
      const payout = {
        route: output,
        minOut: 990_000_000n,
        recovery,
        nonce: `0x${"9a".repeat(32)}` as Hex,
      }
      // Only an executor paying mainnet DAI swaps.
      const mainnetL1 = {
        readContract: async ({ functionName }: { functionName: string }) =>
          functionName === "FEE" ? FEE : MAINNET_DAI.toString(),
      } as never
      const burn = { from, recipient, amount }
      const planned = await planPayout(
        wallet,
        service,
        token,
        burn,
        options({ l1: mainnetL1, stablecoin: payout }),
      )
      expect(decodeStablecoinWithdrawalPayload(planned.userPayload)).toMatchObject({
        route,
        recipient,
        minOut: 990_000_000n,
        recoveryCommitment: deriveRecoveryCommitment(
          recovery.salt,
          EthAddress.fromString(recovery.account),
        ).toString(),
      })
      expect(planned.userPayload).toEqual(stablecoinUserPayload(recipient, payout))
      expect(decodeWithdrawalMemo(planned.memo)).toEqual({ stablecoin: { nonce: payout.nonce } })
    },
  )

  it("pays DAI with a gas share under a recovery its memo's nonce rebuilds, not the recipient's", async () => {
    const payout = {
      route: "DAI" as const,
      minOut: 0n,
      daiForGas: 5n * 10n ** 18n,
      recovery,
      nonce: `0x${"9b".repeat(32)}` as Hex,
    }
    const mainnetL1 = {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "FEE" ? FEE : MAINNET_DAI.toString(),
    } as never
    const burn = { from, recipient, amount }
    const planned = await planPayout(
      wallet,
      service,
      token,
      burn,
      options({ l1: mainnetL1, stablecoin: payout }),
    )
    expect(decodeStablecoinWithdrawalPayload(planned.userPayload)).toMatchObject({
      route: StablecoinWithdrawalRoute.DAI,
      recipient,
      daiForGas: payout.daiForGas,
      minOut: 0n,
      recoveryCommitment: deriveRecoveryCommitment(
        recovery.salt,
        EthAddress.fromString(recovery.account),
      ).toString(),
    })
    expect(planned.userPayload).toEqual(stablecoinUserPayload(recipient, payout))
    expect(decodeWithdrawalMemo(planned.memo)).toEqual({ stablecoin: { nonce: payout.nonce } })
  })

  it("refuses a deployment without the executor or its subsidy, and a multi-step route beside it", async () => {
    const burn = { from, recipient, amount }
    const { stablecoinWithdrawalSubsidy: _subsidy, ...noSubsidy } = stablecoinTuple
    await expect(
      planPayout(wallet, service, token, burn, options({ tuple: noSubsidy })),
    ).rejects.toThrow(/stablecoin withdrawal executor, subsidy/)
    const multiStep = { operation: {}, executor: MULTI_STEP } as WithdrawalOptions["multiStep"]
    await expect(
      planPayout(wallet, service, token, burn, options({ multiStep })),
    ).rejects.toMatchObject({ code: "invariant" })
  })
})
