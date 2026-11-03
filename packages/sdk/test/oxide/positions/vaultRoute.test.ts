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
} from "@oxide/oxide-client/submitted_withdrawal.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { chunkRecoveryData } from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import { decodeFunctionData, maxUint256, type Hex } from "viem"
import {
  buildVaultMove,
  vaultMoveRoute,
  type VaultMoveDirection,
} from "../../../src/oxide/positions/vaultRoute.js"
import type { VaultRouteDeployment } from "../../../src/oxide/positions/vaultDeployment.js"
import {
  DAI,
  DAI_VAULT,
  ERC4626_ADAPTER,
  EXECUTOR,
  MAIN_PORTAL,
  PORTAL_DEPOSIT_ADAPTER,
  POSITION_PORTAL,
  SKY_CONVERTER_ADAPTER,
  USDS,
  USDS_VAULT,
  VAULT,
} from "./vaultFixtures.js"

const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const MIN_OUT = 99n * 10n ** 18n
const RELAYER_TIP = 3n * 10n ** 17n
const RECOVERY = { salt: new Fr(7n), account: `0x${"42".repeat(20)}` as const }
const ABI = [...ERC4626AdapterAbi, ...PortalDepositAdapterAbi, ...SkyConverterAdapterAbi]

const move = (deployment: VaultRouteDeployment, direction: VaultMoveDirection) =>
  buildVaultMove(deployment, {
    direction,
    minOut: MIN_OUT,
    recipientCommitment: COMMITMENT,
    relayerTip: RELAYER_TIP,
    recovery: RECOVERY,
  })

describe("buildVaultMove", () => {
  // Each adapter spends its whole balance and pays the next one; the last deposits into the portal.
  it.each([
    {
      name: "a DAI vault, in",
      deployment: DAI_VAULT,
      direction: "in" as const,
      start: ERC4626_ADAPTER,
      calls: [
        [ERC4626_ADAPTER, "erc4626Deposit", [VAULT, maxUint256, MIN_OUT, PORTAL_DEPOSIT_ADAPTER]],
        [PORTAL_DEPOSIT_ADAPTER, "portalDeposit", [POSITION_PORTAL, maxUint256, COMMITMENT]],
      ],
    },
    {
      name: "a USDS vault, in",
      deployment: USDS_VAULT,
      direction: "in" as const,
      start: SKY_CONVERTER_ADAPTER,
      calls: [
        [SKY_CONVERTER_ADAPTER, "daiToUsds", [maxUint256, ERC4626_ADAPTER]],
        [ERC4626_ADAPTER, "erc4626Deposit", [VAULT, maxUint256, MIN_OUT, PORTAL_DEPOSIT_ADAPTER]],
        [PORTAL_DEPOSIT_ADAPTER, "portalDeposit", [POSITION_PORTAL, maxUint256, COMMITMENT]],
      ],
    },
    {
      name: "a DAI vault, out",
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
    ({ deployment, direction, start, calls }) => {
      const built = move(deployment, direction)

      const payload = decodeMultiStepPayload(built.userPayload)
      expect(built.executor).toBe(EXECUTOR)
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
    },
  )

  it("fails as the builders do on a vault that does not take the lane's token", () => {
    const usdsWithoutConverter = { ...USDS_VAULT, conversion: "None" as const }
    delete usdsWithoutConverter.skyConverter
    expect(() => move(usdsWithoutConverter, "in")).toThrow(
      `takes ${USDS}, but the lane holds ${DAI}`,
    )
    expect(() => move({ ...DAI_VAULT, vault: { address: VAULT, asset: USDS } }, "out")).toThrow(
      `takes ${DAI}, but the lane holds ${USDS}`,
    )
  })

  it("fails as the builders do on an unbounded vault step", () => {
    expect(() =>
      vaultMoveRoute(DAI_VAULT, { direction: "in", minOut: 0n, recipientCommitment: COMMITMENT }),
    ).toThrow("must have a bound")
  })
})

describe("a vault move's recovery data", () => {
  // The claim FPC's gas model budgets WITHDRAWAL_RECOVERY_CHUNKS = 2 per withdrawal.
  it.each([
    { deployment: DAI_VAULT, direction: "in" as const, bytes: 800, chunks: 4 },
    { deployment: DAI_VAULT, direction: "out" as const, bytes: 800, chunks: 4 },
    { deployment: USDS_VAULT, direction: "in" as const, bytes: 1024, chunks: 4 },
    { deployment: USDS_VAULT, direction: "out" as const, bytes: 1024, chunks: 4 },
  ])(
    "$deployment.conversion $direction: a $bytes-byte payload in $chunks chunks",
    ({ deployment, direction, bytes, chunks }) => {
      const { executor, userPayload } = move(deployment, direction)
      const operation = {
        kind: "withdraw" as const,
        from: AztecAddress.fromBigIntUnsafe(1n),
        executor: EthAddress.fromString(executor),
        userPayload,
        amount: 10n ** 24n,
        proverTip: 0n,
      }
      const [recovery] = buildRecoveryData(
        [operation],
        [buildSimulationFinalizationData(operation)],
      )

      expect(userPayload.length).toBe(bytes)
      expect(chunkRecoveryData(recovery!)).toHaveLength(chunks)
    },
  )
})
