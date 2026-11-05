import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  ERC4626AdapterAbi,
  PortalDepositAdapterAbi,
  SkyConverterAdapterAbi,
} from "@oxide/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import {
  buildRecoveryData,
  buildSimulationFinalizationData,
  recoveryChunkCount,
} from "@oxide/oxide-client/submitted_withdrawal.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import {
  assembleRecoveryData,
  chunkRecoveryData,
} from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import { decodeFunctionData, maxUint256 } from "viem"
import type { Hex } from "viem"
import {
  assertMoveFits,
  buildMove,
  MOVE_RECOVERY_CHUNKS,
  compileMove,
} from "../../../src/oxide/holdings/moveRoute.js"
import type { MoveDirection } from "../../../src/oxide/holdings/moveRoute.js"
import type { BoundConversion } from "../../../src/oxide/holdings/conversion.js"
import type { HoldingDeployment } from "../../../src/oxide/holdings/holdingDeployment.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  DAI_USDS,
  DAI_VAULT,
  ERC4626_ADAPTER,
  EXECUTOR,
  MAIN_PORTAL,
  PORTAL_DEPOSIT_ADAPTER,
  HELD_PORTAL,
  SKY_CONVERTER_ADAPTER,
  USDS,
  USDS_VAULT,
  VAULT,
  NONE,
  PSM,
  TOO_LONG,
  USDC_VAULT,
  WETH_TOKEN,
  routeOf,
  ETH_HOLDING,
  FEATURE,
  uniswapChain,
} from "./holdingFixtures.js"
import { uniswapV3Conversion } from "../../../src/oxide/holdings/conversions/uniswapV3.js"

const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const MIN_OUT = 99n * 10n ** 18n
const RELAYER_TIP = 3n * 10n ** 17n
const RECOVERY = { salt: new Fr(7n), account: `0x${"42".repeat(20)}` as const }
const NONCE = `0x${"3e".repeat(32)}` as Hex
const FROM = AztecAddress.fromBigIntUnsafe(1n)
const AMOUNT = 10n ** 24n
const ABI = [...ERC4626AdapterAbi, ...PortalDepositAdapterAbi, ...SkyConverterAdapterAbi]

const move = (
  deployment: HoldingDeployment,
  conversion: BoundConversion,
  direction: MoveDirection,
) =>
  buildMove(routeOf(deployment, conversion), {
    direction,
    minOut: MIN_OUT,
    conversionMinOut: MIN_OUT,
    recipientCommitment: COMMITMENT,
    from: FROM,
    amount: AMOUNT,
    proverTip: 0n,
    relayerTip: RELAYER_TIP,
    recovery: RECOVERY,
    nonce: NONCE,
  })

describe("buildMove", () => {
  // Each adapter spends its whole balance and pays the next one; the last deposits into the portal.
  it.each([
    {
      name: "a DAI vault, in",
      conversion: NONE,
      deployment: DAI_VAULT,
      direction: "in" as const,
      start: ERC4626_ADAPTER,
      calls: [
        [ERC4626_ADAPTER, "erc4626Deposit", [VAULT, maxUint256, MIN_OUT, PORTAL_DEPOSIT_ADAPTER]],
        [PORTAL_DEPOSIT_ADAPTER, "portalDeposit", [HELD_PORTAL, maxUint256, COMMITMENT]],
      ],
    },
    {
      name: "a USDS vault, in",
      conversion: DAI_USDS,
      deployment: USDS_VAULT,
      direction: "in" as const,
      start: SKY_CONVERTER_ADAPTER,
      calls: [
        [SKY_CONVERTER_ADAPTER, "daiToUsds", [maxUint256, ERC4626_ADAPTER]],
        [ERC4626_ADAPTER, "erc4626Deposit", [VAULT, maxUint256, MIN_OUT, PORTAL_DEPOSIT_ADAPTER]],
        [PORTAL_DEPOSIT_ADAPTER, "portalDeposit", [HELD_PORTAL, maxUint256, COMMITMENT]],
      ],
    },
    {
      name: "a DAI vault, out",
      conversion: NONE,
      deployment: DAI_VAULT,
      direction: "out" as const,
      start: ERC4626_ADAPTER,
      calls: [
        [ERC4626_ADAPTER, "erc4626Redeem", [VAULT, maxUint256, MIN_OUT, PORTAL_DEPOSIT_ADAPTER]],
        [PORTAL_DEPOSIT_ADAPTER, "portalDeposit", [MAIN_PORTAL, maxUint256, COMMITMENT]],
      ],
    },
    {
      name: "a USDS vault, out",
      conversion: DAI_USDS,
      deployment: USDS_VAULT,
      direction: "out" as const,
      start: ERC4626_ADAPTER,
      calls: [
        [ERC4626_ADAPTER, "erc4626Redeem", [VAULT, maxUint256, MIN_OUT, SKY_CONVERTER_ADAPTER]],
        [SKY_CONVERTER_ADAPTER, "usdsToDai", [maxUint256, PORTAL_DEPOSIT_ADAPTER]],
        [PORTAL_DEPOSIT_ADAPTER, "portalDeposit", [MAIN_PORTAL, maxUint256, COMMITMENT]],
      ],
    },
  ])(
    "routes $name in one lane into the other portal",
    ({ deployment, conversion, direction, start, calls }) => {
      const built = move(deployment, conversion, direction)

      const { operation } = built
      const payload = decodeMultiStepPayload(operation.userPayload)
      expect(operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
      expect([operation.amount, operation.proverTip, operation.from]).toEqual([AMOUNT, 0n, FROM])
      expect(payload).toEqual(built.payload)
      expect(payload.relayerTip).toBe(RELAYER_TIP)
      expect(payload.recoveryCommitment).toBe(
        deriveRecoveryCommitment(RECOVERY.salt, EthAddress.fromString(RECOVERY.account)).toString(),
      )
      expect(payload.transfers).toEqual([])
      expect(payload.remainderRecipient).toBe(start)
      expect(
        payload.steps.map((step) => {
          const call = decodeFunctionData({ abi: ABI, data: step.data })
          return [step.target, call.functionName, call.args]
        }),
      ).toEqual(calls)
      expect(built.calls).toEqual(calls.map(([target, call]) => ({ target, call })))
    },
  )

  it("routes a spot holding through its conversion alone", async () => {
    const swaps = await uniswapV3Conversion.bind(uniswapChain(), FEATURE, 1n, ETH_HOLDING)
    const shape = (direction: MoveDirection) =>
      move(WETH_TOKEN, swaps, direction).calls.map((step) => step.call)
    expect(shape("in")).toEqual(["psmBuyGem", "uniswapV3ExactIn", "portalDeposit"])
    expect(shape("out")).toEqual(["uniswapV3ExactIn", "portalDeposit"])
  })

  it("fails as the builders do on a vault that does not take the lane's token", () => {
    expect(() => move(USDS_VAULT, NONE, "in")).toThrow(`takes ${USDS}, but the lane holds ${DAI}`)
    expect(() => move(USDS_VAULT, NONE, "out")).toThrow(`takes ${DAI}, but the lane holds ${USDS}`)
  })

  it("fails as the builders do on an unbounded vault step", () => {
    expect(() =>
      compileMove(routeOf(DAI_VAULT, NONE), {
        direction: "in",
        minOut: 0n,
        conversionMinOut: 0n,
        recipientCommitment: COMMITMENT,
      }),
    ).toThrow("must have a bound")
  })
})

describe("a move's recovery data", () => {
  it.each([
    { deployment: DAI_VAULT, conversion: NONE, direction: "in" as const, bytes: 800, chunks: 4 },
    { deployment: DAI_VAULT, conversion: NONE, direction: "out" as const, bytes: 800, chunks: 4 },
    {
      deployment: USDS_VAULT,
      conversion: DAI_USDS,
      direction: "in" as const,
      bytes: 1024,
      chunks: 4,
    },
    {
      deployment: USDS_VAULT,
      conversion: DAI_USDS,
      direction: "out" as const,
      bytes: 1024,
      chunks: 4,
    },
    { deployment: USDC_VAULT, conversion: PSM, direction: "in" as const, bytes: 1088, chunks: 5 },
    { deployment: USDC_VAULT, conversion: PSM, direction: "out" as const, bytes: 1184, chunks: 5 },
  ])(
    "$bytes-byte payload, $direction: $chunks chunks, carrying the nonce",
    ({ deployment, conversion, direction, bytes, chunks }) => {
      const { operation } = move(deployment, conversion, direction)
      const [recovery] = buildRecoveryData(
        [operation],
        [buildSimulationFinalizationData(operation)],
      )
      const [rescanned] = assembleRecoveryData(chunkRecoveryData(recovery!))

      expect(operation.userPayload.length).toBe(bytes)
      expect(recoveryChunkCount(operation)).toBe(chunks)
      expect(chunks).toBeLessThan(MOVE_RECOVERY_CHUNKS)
      expect(decodeWithdrawalMemo(rescanned!.memo)).toEqual({ vaultMove: { nonce: NONCE } })
      expect(() => assertMoveFits(routeOf(deployment, conversion), direction)).not.toThrow()
    },
  )

  it("refuses a route whose recovery data takes more than the cap", () => {
    const tooLong = { code: "move.routeTooLong" }
    expect(() => assertMoveFits(routeOf(USDC_VAULT, TOO_LONG), "in")).toThrow(
      expect.objectContaining(tooLong),
    )
    expect(() => move(USDC_VAULT, TOO_LONG, "in")).toThrow(expect.objectContaining(tooLong))
  })
})
