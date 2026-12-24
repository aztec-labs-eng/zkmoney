import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { buildSimulationFinalizationData } from "@oxide/oxide-client/submitted_withdrawal.js"
import { getAddress, type Address, type Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import {
  buildSwappedExecutorPayout,
  decodeExecutorPayout,
  type ExecutorRail,
} from "../../../src/oxide/withdrawal/executorPayout.js"
import { priceRelay } from "../../../src/relay/relayQuote.js"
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
import {
  EXECUTOR,
  FEE_JAR,
  MULTI_STEP,
  fakeChain,
  vaultHolding,
} from "../../oxide/holdings/holdingFixtures.js"
import {
  FPC,
  JAR,
  L2_TOKEN as token,
  PORTAL,
  WITHDRAWER,
  domainOn,
  inputs,
  quote,
  signed,
  sponsor,
  wallet,
} from "./releaseFixtures.js"

const from = AztecAddress.fromBigIntUnsafe(20n)
const tuple = {
  l2Token: token.toString(),
  portal: PORTAL,
  token: getAddress(`0x${"33".repeat(20)}`),
  feeJar: JAR,
  oxideWithdrawer: WITHDRAWER,
} as OxideEnvTuple
const release = { quote, domain: domainOn(1n) }
const recovery = { account: getAddress(`0x${"5a".repeat(20)}`), salt: new Fr(9n) }
const amount = 1_000n * 10n ** 18n
const nonce = `0x${"77".repeat(32)}` as Hex

const service = { oxideTuple: async () => null } as never

/** What a release costs per unit of gas at the fixture's quote. */
const { maxAztecPerGas } = priceRelay(inputs, { waitsForProof: true, withLatencyTip: false })

describe("planPayout of a vault move", () => {
  const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce } })
  const recipient = EthAddress.fromString(EXECUTOR)
  /** The deployment the move burns on: its fee jar is the one the route pays. */
  const moveTuple = { ...tuple, feeJar: FEE_JAR }

  async function vaultMove(over: { amount?: bigint; measured?: RouteBurn["measured"] } = {}) {
    const route = await readHoldingRoute(fakeChain(), HOLDING_ADAPTERS, vaultHolding("DaiUsds"))
    const { operation } = buildMove(route, {
      direction: "in",
      minOut: 7n,
      conversionMinOut: 9n,
      recipientCommitment: `0x${"01".repeat(32)}`,
      from,
      amount: over.amount ?? amount,
      proverTip: 0n,
      fee: 2n,
      recovery,
      recoveryMemo: MEMO,
    })
    return { operation, executor: MULTI_STEP, measured: over.measured }
  }

  it("burns to the executor under the move's own route and memo", async () => {
    const multiStep = await vaultMove()
    const options = { tuple: moveTuple, release, multiStep }
    const burn = { from, recipient, amount }
    const payout = await planPayout(wallet, service, token, burn, options, sponsor)
    expect(payout.executor).toEqual(recipient)
    expect(payout.userPayload).toEqual(multiStep.operation.userPayload)
    expect(payout.memo).toEqual(MEMO)

    const operation = await planWithdrawal(wallet, service, token, burn, options, sponsor)
    expect(operation.executor).toEqual(recipient)
    expect(operation.recoveryMemo).toEqual(MEMO)
  })

  it("offers its release the gas its route was measured at, and the cap for an unmeasured one", async () => {
    const burn = { from, recipient, amount }
    const charge = async (measured: RouteBurn["measured"]) => {
      const multiStep = await vaultMove({ measured })
      const payout = await planPayout(
        wallet,
        service,
        token,
        burn,
        { tuple: moveTuple, release, multiStep },
        sponsor,
      )
      return payout.release.charge
    }
    const saved = RELAY_GAS_LIMITS.WITHDRAWAL_CAP - RELAY_GAS_LIMITS.WITHDRAWAL_SAVINGS_ENTRY
    expect((await charge(undefined)) - (await charge("SAVINGS_ENTRY"))).toBe(saved * maxAztecPerGas)
  })

  it("takes a route built for another sender, as a link's escrow burns one", async () => {
    const multiStep = await vaultMove()
    const escrow = AztecAddress.fromBigIntUnsafe(21n)
    const burn = { from: escrow, recipient, amount }
    const payout = await planPayout(
      wallet,
      service,
      token,
      burn,
      { tuple: moveTuple, release, multiStep },
      sponsor,
    )
    expect(payout.userPayload).toEqual(multiStep.operation.userPayload)
  })

  it("refuses a vault move built for another burn, or through another executor's adapters", async () => {
    const multiStep = await vaultMove()
    const burn = { from, recipient, amount }
    const refused = (options: { multiStep: RouteBurn }, code: string) =>
      expect(
        planPayout(
          wallet,
          service,
          token,
          burn,
          { tuple: moveTuple, release, ...options },
          sponsor,
        ),
      ).rejects.toMatchObject({ code })
    await refused({ multiStep: await vaultMove({ amount: amount - 1n }) }, "invariant")
    const elsewhere = { ...MULTI_STEP, adapters: {} }
    await refused({ multiStep: { ...multiStep, executor: elsewhere } }, "move.routeMismatch")
  })
})

describe("planPayout of a payout on the executor", () => {
  const recipient = EthAddress.fromString(`0x${"66".repeat(20)}`)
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
  const options: WithdrawalOptions = { tuple, release, executorPayout }
  const plan = (rail = executorPayout, over: Partial<WithdrawalOptions> = {}) =>
    planPayout(
      wallet,
      service,
      token,
      burn,
      { tuple, release, ...over, executorPayout: rail },
      sponsor,
    )

  it("burns to the executor, whose release pays the recipient", async () => {
    const payout = await plan()
    expect(payout.executor).toEqual(EthAddress.fromString(EXECUTOR))
    expect(decodeExecutorPayout(decodeMultiStepPayload(payout.userPayload), JAR)).toEqual({
      recipient: getAddress(recipient.toString()),
      fee: 5n,
    })
    expect(payout.memo).toEqual(Buffer.alloc(0))
  })

  it("requests its release in the burn's own tx, through the rail's FPC", async () => {
    const operation = await planWithdrawal(wallet, service, token, burn, options, sponsor)
    const finalizationData = signed(buildSimulationFinalizationData(operation))
    const [call] = (await operation.buildFinalizationRequestCall!(finalizationData).request()).calls
    expect(call!.to).toEqual(FPC)
    const [carried] = (await operation.release.call(finalizationData).request()).calls
    expect(call!.args).toEqual(carried!.args)
  })

  it("offers DAI's measured gas on mainnet and off it, and the cap for another mainnet token", async () => {
    const dai = MAINNET_DAI.toString() as Address
    const charge = async (chainId: bigint, held: Address) => {
      const payout = await plan(
        { ...executorPayout, deployment: { ...executorPayout.deployment, token: held } },
        { tuple: { ...tuple, token: held }, release: { quote, domain: domainOn(chainId) } },
      )
      return payout.release.charge
    }
    const saved = RELAY_GAS_LIMITS.WITHDRAWAL_CAP - RELAY_GAS_LIMITS.WITHDRAWAL_DAI
    const measured = await charge(1n, dai)
    expect((await charge(1n, getAddress(tuple.token))) - measured).toBe(saved * maxAztecPerGas)
    expect(await charge(11155111n, getAddress(tuple.token))).toBe(measured)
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

  it("refuses a portal domain of another deployment, whose message no relayer would find", async () => {
    const domain = domainOn(1n)
    for (const other of [
      { ...domain, l1Portal: EthAddress.fromString(WITHDRAWER) },
      { ...domain, l2Token: AztecAddress.fromBigIntUnsafe(12n) },
    ]) {
      await expect(
        plan(executorPayout, { release: { quote, domain: other } }),
      ).rejects.toMatchObject({ code: "invariant" })
    }
  })

  it("refuses an unknown or incomplete source deployment", async () => {
    await expect(
      planPayout(wallet, service, token, burn, { release, executorPayout }, sponsor),
    ).rejects.toThrow("deployment is unavailable")
    const other = AztecAddress.fromBigIntUnsafe(12n)
    await expect(planPayout(wallet, service, other, burn, options, sponsor)).rejects.toThrow(
      "differs from its source deployment",
    )
    for (const missing of ["oxideWithdrawer", "feeJar"] as const) {
      await expect(
        plan(executorPayout, { tuple: { ...tuple, [missing]: undefined } }),
      ).rejects.toMatchObject({ code: "config.invalid" })
    }
  })
})

describe("planPayout of a swapped payout on the executor", () => {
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
    planPayout(
      wallet,
      service,
      token,
      burn,
      { tuple, release, multiStep: { operation, executor, recipient, measured: undefined } },
      sponsor,
    )

  it("takes the DAI the route pays its recipient straight, and no other stranger's", async () => {
    const payout = await plan(PAYEE)
    expect(payout.userPayload).toEqual(operation.userPayload)
    expect(decodeWithdrawalMemo(payout.memo)).toEqual({ executorPayout: { nonce } })
    for (const other of [undefined, adapter("99")]) {
      await expect(plan(other)).rejects.toMatchObject({ code: "move.routeMismatch" })
    }
  })
})
