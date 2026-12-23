import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import { decodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  StablecoinWithdrawalRoute,
  decodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/contracts"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, type Address, type Hex } from "viem"
import { buildAcrossBridgeOut } from "../../../src/oxide/escrow/acrossBridgeOnWithdraw.js"
import { buildSkyEscrowMove } from "../../../src/oxide/escrow/skySavings.js"
import { planSwapOnWithdraw } from "../../../src/oxide/escrow/swapOnWithdraw.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import {
  planPayout,
  planWithdrawal,
  planWithdrawalRun,
  stablecoinUserPayload,
  type PlannedPayout,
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
  swapEscrowFactoryV2: getAddress(`0x${"55".repeat(20)}`),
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
const broadcaster = async () =>
  BroadcasterContract.at(BROADCASTER, await getBroadcasterArtifact(), wallet)

/** An L1 whose executor takes `FEE` and whose swap factory predicts `escrow`. */
const l1 = (escrow?: Address) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "FEE" ? FEE : escrow,
  } as never)

/** The contract each L2 call of the payout's broadcasts goes to. */
async function broadcastTargets(payout: PlannedPayout): Promise<string[]> {
  const requests = await Promise.all(payout.broadcasts.map((interaction) => interaction.request()))
  return requests.flatMap(({ calls }) => calls.map((call) => call.to.toString()))
}

const PLAIN_EXECUTOR = EthAddress.fromString(tuple.plainWithdrawalExecutor!)

describe("planPayout", () => {
  it("burns to the recipient through the plain executor, with nothing riding the tx", async () => {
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
    expect(payout.broadcasts).toEqual([])
  })

  it("burns a swap to its escrow, broadcasts the escrow's swap and names the swap in the memo", async () => {
    const swap = planSwapOnWithdraw({
      swapEscrowFactoryV2: tuple.swapEscrowFactoryV2 as Address,
      output: "USDC",
      l1Recipient: getAddress(`0x${"b0".repeat(20)}`),
      recovery,
      amount,
      withdrawalFee: FEE,
      withdrawalRelayerTip: 0n,
      proverTip: 0n,
      relayerTip: 5n * 10n ** 18n,
      nonce,
    })
    const escrow = EthAddress.fromString(swap.escrow)
    const burn = { from, recipient: escrow, amount }
    const payout = await planPayout(wallet, service, token, burn, {
      tuple,
      l1: l1(swap.escrow),
      swap,
    })
    expect(payout.executor).toEqual(PLAIN_EXECUTOR)
    expect(payout.plainWithdrawal).toEqual({ executor: PLAIN_EXECUTOR, fee: FEE })
    expect(decodePlainWithdrawalPayload(payout.userPayload)).toEqual({
      recipient: escrow,
      relayerTip: WITHDRAW_RELAYER_TIP,
    })
    expect(decodeWithdrawalMemo(payout.memo)).toEqual({
      swap: {
        output: "USDC",
        recipient: getAddress(`0x${"b0".repeat(20)}`),
        factory: tuple.swapEscrowFactoryV2,
        recoveryCommitment: swap.escrowArgs.recoveryCommitment,
        relayerTip: 5n * 10n ** 18n,
        nonce,
        daiForGas: 0n,
        minEthForGas: 0n,
      },
    })
    expect(await broadcastTargets(payout)).toEqual([BROADCASTER.toString()])
  })

  it("burns a Sky move to its escrow through the move's executor, at the fee it was priced with", async () => {
    const move = buildSkyEscrowMove({
      broadcaster: await broadcaster(),
      factory: getAddress(`0x${"fb".repeat(20)}`),
      dai: tuple.token as Address,
      from,
      portal: tuple.portal as Address,
      executor: { address: getAddress(`0x${"e5".repeat(20)}`), fee: 0n },
      amount,
      route: SkyRoute.Stake,
      recipientCommitment: `0x${"2c".repeat(32)}`,
      recovery,
      nonce,
      escrowTip: 3n * 10n ** 18n,
      releaseTip: 10n ** 18n,
    })
    const burn = { from, recipient: EthAddress.fromString(move.escrow), amount }
    const payout = await planPayout(wallet, service, token, burn, {
      tuple,
      l1: l1(),
      escrow: move.options,
    })
    const skyExecutor = EthAddress.fromString(`0x${"e5".repeat(20)}`)
    expect(payout.executor).toEqual(skyExecutor)
    expect(payout.plainWithdrawal).toEqual({ executor: skyExecutor, fee: 0n })
    expect(payout.userPayload).toEqual(move.options.userPayload)
    expect(decodeWithdrawalMemo(payout.memo)).toEqual(move.options.memo)
    expect(await broadcastTargets(payout)).toEqual([BROADCASTER.toString()])
  })

  it("broadcasts a bridge-out's run through the broadcaster of the deployment that runs it", async () => {
    const runner = AztecAddress.fromBigIntUnsafe(12n)
    const out = buildAcrossBridgeOut({
      broadcaster: await broadcaster(),
      l2Broadcaster: runner.toString(),
      factory: getAddress(`0x${"fc".repeat(20)}`),
      dai: tuple.token as Address,
      portal: tuple.portal as Address,
      executor: { address: tuple.plainWithdrawalExecutor as Address, fee: FEE },
      from,
      amount,
      withdrawalRelayerTip: 10n ** 18n,
      proverTip: 0n,
      token: "USDT",
      chainId: 8453,
      recipient: getAddress(`0x${"b1".repeat(20)}`),
      acrossFee: 250_000n,
      minReceived: 98_000_000n,
      relayerTip: 2n * 10n ** 18n,
      recovery,
      nonce,
    })
    const burn = { from, recipient: EthAddress.fromString(out.escrow), amount }
    const payout = await planPayout(wallet, service, token, burn, {
      tuple,
      l1: l1(),
      escrow: out.escrowOptions,
    })
    expect(payout.plainWithdrawal).toEqual({ executor: PLAIN_EXECUTOR, fee: FEE })
    expect(payout.userPayload).toEqual(out.escrowOptions.userPayload)
    expect(decodeWithdrawalMemo(payout.memo)).toEqual(out.escrowOptions.memo)
    expect((payout.finalizationRequest.broadcaster as BroadcasterContract).address).toEqual(
      BROADCASTER,
    )
    expect(await broadcastTargets(payout)).toEqual([runner.toString()])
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

  it("burns to the executor under the move's own route and memo, with nothing riding the tx", async () => {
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
    expect(payout.broadcasts).toEqual([])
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

  it("refuses a vault move beside an escrow or a swap, or built for another burn", async () => {
    const multiStep = await vaultMove()
    const burn = { from, recipient, amount }
    const refused = (options: Partial<WithdrawalOptions>, code: string) =>
      expect(
        planPayout(wallet, service, token, burn, { tuple, l1: l1(), multiStep, ...options }),
      ).rejects.toMatchObject({ code })
    const skyMove = buildSkyEscrowMove({
      broadcaster: await broadcaster(),
      factory: getAddress(`0x${"fb".repeat(20)}`),
      dai: tuple.token as Address,
      from,
      portal: tuple.portal as Address,
      executor: { address: getAddress(`0x${"e5".repeat(20)}`), fee: 0n },
      amount,
      route: SkyRoute.Stake,
      recipientCommitment: `0x${"2c".repeat(32)}`,
      recovery,
      nonce,
      escrowTip: 3n * 10n ** 18n,
      releaseTip: 10n ** 18n,
    })
    await refused({ escrow: skyMove.options }, "invariant")
    const swap = { escrowArgs: {}, recovery } as unknown as WithdrawalOptions["swap"]
    await refused({ swap }, "invariant")
    await refused({ multiStep: await vaultMove({ amount: amount - 1n }) }, "invariant")
    const elsewhere = { ...MULTI_STEP, adapters: {} }
    await refused({ multiStep: { ...multiStep, executor: elsewhere } }, "move.routeMismatch")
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
    expect(payout.broadcasts).toEqual([])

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

  it("settles every burn of a run on the terms of one read", async () => {
    let fee = 0n
    const movingL1 = {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "FEE" ? ++fee : tuple.token,
    } as never
    const burns = [amount, amount - 1n].map((amount) => ({ from, recipient, amount }))
    const run = await planWithdrawalRun(wallet, service, token, burns, {
      tuple: stablecoinTuple,
      l1: movingL1,
      stablecoin: { route: "DAI" },
    })
    expect(run.map(({ plainWithdrawal }) => plainWithdrawal.fee)).toEqual([1n, 1n])
    expect(run.map(({ operation }) => operation.amount)).toEqual([amount, amount - 1n])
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

  it("refuses a deployment without the executor or its subsidy, and an escrow beside it", async () => {
    const burn = { from, recipient, amount }
    const { stablecoinWithdrawalSubsidy: _subsidy, ...noSubsidy } = stablecoinTuple
    await expect(
      planPayout(wallet, service, token, burn, options({ tuple: noSubsidy })),
    ).rejects.toThrow(/stablecoin withdrawal executor, subsidy/)
    const swap = { escrowArgs: {}, recovery } as unknown as WithdrawalOptions["swap"]
    await expect(planPayout(wallet, service, token, burn, options({ swap }))).rejects.toMatchObject(
      { code: "invariant" },
    )
  })
})
