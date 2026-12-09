// What `planPayout` plans for each burn the wallet made before vault moves is pinned as a digest
// of everything it returns, captured before the vault move option existed.
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  StablecoinWithdrawalRoute,
  decodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { decodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/contracts"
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
  plainUserPayload,
  relayExitAdapterOf,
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

async function digest(payout: PlannedPayout): Promise<string> {
  const broadcasts = await Promise.all(
    payout.broadcasts.map(async (interaction) =>
      (
        await interaction.request()
      ).calls.map((call) => ({
        to: call.to.toString(),
        selector: call.selector.toString(),
        args: call.args.map((arg) => arg.toString()),
      })),
    ),
  )
  const request = payout.finalizationRequest!
  const plain = {
    executor: payout.plainWithdrawal.executor.toString(),
    fee: payout.plainWithdrawal.fee.toString(),
    userPayload: payout.userPayload.toString("hex"),
    finalizationRequest: {
      broadcaster: request.broadcaster.address.toString(),
      portal: request.portal.toString(),
      payoutToken: request.payoutToken.toString(),
    },
    memo: payout.memo.toString("hex"),
    broadcasts,
  }
  return createHash("sha256").update(JSON.stringify(plain)).digest("hex")
}

async function plan(recipient: EthAddress, options: WithdrawalOptions): Promise<string> {
  const payout = await planPayout(wallet, service, token, { from, recipient, amount }, options)
  expect(payout.executor).toEqual(payout.plainWithdrawal.executor)
  return digest(payout)
}

async function plainPlan() {
  return plan(EthAddress.fromString(`0x${"66".repeat(20)}`), { tuple, l1: l1() })
}

async function swapPlan() {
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
  return plan(EthAddress.fromString(swap.escrow), { tuple, l1: l1(swap.escrow), swap })
}

async function skyPlan() {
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
  return plan(EthAddress.fromString(move.escrow), { tuple, l1: l1(), escrow: move.options })
}

async function bridgePlan() {
  const out = buildAcrossBridgeOut({
    broadcaster: await broadcaster(),
    l2Broadcaster: AztecAddress.fromBigIntUnsafe(12n).toString(),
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
  return plan(EthAddress.fromString(out.escrow), { tuple, l1: l1(), escrow: out.escrowOptions })
}

describe("planPayout", () => {
  it.each([
    [
      "plain withdrawal",
      plainPlan,
      "339481d2cd89dfed4cbf8bdb07a18852c9e34581229955700149641ffb244340",
    ],
    ["swap", swapPlan, "29265b3e1eaf7e5a3a395c0d27f818fd8aec224389c67922861bfb1d81693e89"],
    ["Sky move", skyPlan, "4d9677ab9be3ae514bf57a77f6cd0f11d840daf7e711b83bb3dd2dac93efdc13"],
    ["bridge-out", bridgePlan, "b4bcfc51970d410bdb057f5d3623139aca8a6e14b7855353690cfffd1ac9fae5"],
  ])("plans a %s exactly as before vault moves", async (_, planned, pinned) => {
    expect(await planned()).toBe(pinned)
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
    expect(payout.finalizationRequest!.broadcaster.address).toEqual(BROADCASTER)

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
    expect(payout.finalizationRequest!.target).toEqual(EthAddress.fromString(SUBSIDY))
    expect(payout.finalizationRequest!.portal).toEqual(EthAddress.fromString(tuple.portal))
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

describe("planPayout of a relayed burn", () => {
  const ADAPTER = getAddress(`0x${"ad".repeat(20)}`)
  const STABLECOIN = getAddress(`0x${"5c".repeat(20)}`)
  const relay = {
    ledger: AztecAddress.fromBigIntUnsafe(30n).toString(),
    sponsor: AztecAddress.fromBigIntUnsafe(31n).toString(),
    vault: getAddress(`0x${"a1".repeat(20)}`),
    executor: getAddress(`0x${"a2".repeat(20)}`),
    exitAdapter: ADAPTER,
  }
  // No broadcaster: a relayed burn calls none.
  const { l2Broadcaster: _broadcaster, ...unbroadcast } = tuple
  const relayTuple = {
    ...unbroadcast,
    stablecoinWithdrawalExecutor: STABLECOIN,
    stablecoinWithdrawalSubsidy: getAddress(`0x${"5d".repeat(20)}`),
    relay,
  } as OxideEnvTuple
  const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
  const burn = { from, recipient, amount }
  const stablecoinL1 = {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "FEE" ? FEE : tuple.token,
  } as never
  /** A wallet whose PXE a relayed plan must not touch. */
  const untouched = {} as never

  it("reads the exit adapter of a deployment that relays withdrawals", () => {
    expect(relayExitAdapterOf(relayTuple)).toBe(ADAPTER)
    expect(relayExitAdapterOf(tuple)).toBeUndefined()
    const { exitAdapter: _adapter, ...sweepsOnly } = relay
    expect(relayExitAdapterOf({ relay: sweepsOnly })).toBeUndefined()
  })

  it("burns to the plain executor with no tip and no broadcast, and names what its release targets", async () => {
    const options = { tuple: relayTuple, l1: l1(), relayed: true }
    const payout = await planPayout(untouched, service, token, burn, options)

    expect(payout.finalizationRequest).toBeUndefined()
    expect(payout.broadcasts).toEqual([])
    expect(payout.userPayload).toEqual(plainUserPayload(recipient, 0n))
    expect(decodePlainWithdrawalPayload(payout.userPayload)).toEqual({ recipient, relayerTip: 0n })
    expect(payout.plainWithdrawal).toEqual({
      executor: EthAddress.fromString(tuple.plainWithdrawalExecutor!),
      fee: FEE,
      relayed: true,
    })
    expect(payout.relayExit).toEqual({
      adapter: ADAPTER,
      portal: tuple.portal,
      executor: tuple.plainWithdrawalExecutor,
    })

    const planned = await planWithdrawal(untouched, service, token, burn, options)
    expect(planned.operation.buildFinalizationRequestCall).toBeUndefined()
    expect(planned.operation.userPayload).toEqual(payout.userPayload)
    expect(planned.relayExit).toEqual(payout.relayExit)
  })

  it("burns to the stablecoin executor with no tip, past its subsidy", async () => {
    const payout = await planPayout(untouched, service, token, burn, {
      tuple: relayTuple,
      l1: stablecoinL1,
      stablecoin: { route: "DAI" },
      relayed: true,
    })

    expect(payout.finalizationRequest).toBeUndefined()
    expect(payout.userPayload).toEqual(stablecoinUserPayload(recipient, { route: "DAI" }, 0n))
    expect(decodeStablecoinWithdrawalPayload(payout.userPayload).relayerTip).toBe(0n)
    expect(payout.plainWithdrawal.relayed).toBe(true)
    expect(payout.relayExit).toEqual({
      adapter: ADAPTER,
      portal: tuple.portal,
      executor: STABLECOIN,
    })
  })

  it("refuses a deployment without an exit adapter, an escrow, a swap and a prover tip", async () => {
    const relayed = (options: Partial<WithdrawalOptions>, over: { proverTip?: bigint } = {}) =>
      planPayout(
        untouched,
        service,
        token,
        { ...burn, ...over },
        {
          tuple: relayTuple,
          l1: l1(),
          relayed: true,
          ...options,
        },
      )
    await expect(relayed({ tuple })).rejects.toThrow(/relays no withdrawal/)
    const swap = { escrowArgs: {}, recovery } as unknown as WithdrawalOptions["swap"]
    await expect(relayed({ swap })).rejects.toThrow(/pays no escrow/)
    const escrow = {} as unknown as WithdrawalOptions["escrow"]
    await expect(relayed({ escrow })).rejects.toThrow(/pays no escrow/)
    await expect(relayed({}, { proverTip: 1n })).rejects.toThrow(/no prover tip/)
  })

  it("leaves a burn that does not ask for a relay on the Broadcaster, whatever the deployment relays", async () => {
    const payout = await planPayout(wallet, service, token, burn, {
      tuple: { ...tuple, relay } as OxideEnvTuple,
      l1: l1(),
    })

    expect(payout.finalizationRequest!.broadcaster.address).toEqual(BROADCASTER)
    expect(payout.relayExit).toBeUndefined()
    expect(payout.userPayload).toEqual(plainUserPayload(recipient))
  })
})

describe("planPayout of a relayed vault move", () => {
  const relayTuple = {
    ...tuple,
    relay: { exitAdapter: getAddress(`0x${"ad".repeat(20)}`) },
  } as OxideEnvTuple
  const recipient = EthAddress.fromString(EXECUTOR)

  async function vaultMove(relayerTip: bigint) {
    const route = await readHoldingRoute(fakeChain(), HOLDING_ADAPTERS, vaultHolding("DaiUsds"))
    const { operation } = buildMove(route, {
      direction: "in",
      minOut: 7n,
      conversionMinOut: 9n,
      recipientCommitment: `0x${"01".repeat(32)}`,
      from,
      amount,
      proverTip: 0n,
      relayerTip,
      recovery,
      recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce } }),
    })
    return { operation, executor: MULTI_STEP }
  }
  const relayed = async (relayerTip: bigint) =>
    planPayout(
      wallet,
      service,
      token,
      { from, recipient, amount },
      {
        tuple: relayTuple,
        l1: l1(),
        multiStep: await vaultMove(relayerTip),
        relayed: true,
      },
    )

  it("burns a move that offers no relayer tip to its executor, which the release names", async () => {
    const payout = await relayed(0n)

    expect(payout.executor).toEqual(recipient)
    expect(payout.finalizationRequest).toBeUndefined()
    expect(payout.relayExit).toMatchObject({ executor: getAddress(EXECUTOR) })
  })

  it("refuses a move that offers a relayer tip, which the exit adapter would pay to nobody", async () => {
    await expect(relayed(2n)).rejects.toThrow(/no relayer tip/)
  })
})
