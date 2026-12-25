/** What the memo of a burn to each kind of escrow says, and the escrow it derives. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { getAddress, type Hex } from "viem"
import { SkyRoute, predictSkyEscrowAddressLocally } from "@obsidion/app-client/sky/sky_savings.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { planSwapOnWithdraw } from "../../src/oxide/escrow/swapOnWithdraw.js"
import {
  acrossBridgeEscrowArgs,
  predictAcrossBridgeEscrowAddressLocally,
} from "../../src/oxide/escrow/acrossBridgeOnWithdraw.js"
import type {
  BridgeWithdrawalMemo,
  SkyWithdrawalMemo,
  SwapWithdrawalMemo,
} from "../../src/services/withdrawal/withdrawalMemo.js"

export const RECOVERY = { account: getAddress(`0x${"5a".repeat(20)}`), salt: new Fr(9n) }

export const SWAP: SwapWithdrawalMemo = {
  output: "USDC",
  recipient: getAddress(`0x${"b0".repeat(20)}`),
  factory: getAddress(`0x${"fa".repeat(20)}`),
  recoveryCommitment: deriveRecoveryCommitment(
    RECOVERY.salt,
    EthAddress.fromString(RECOVERY.account),
  ).toString(),
  relayerTip: 5n * 10n ** 18n,
  nonce: `0x${"77".repeat(32)}` as Hex,
  daiForGas: 0n,
  minEthForGas: 0n,
}

export const SKY: SkyWithdrawalMemo = {
  route: SkyRoute.Unstake,
  factory: getAddress(`0x${"fb".repeat(20)}`),
  recipientCommitment: `0x${"2c".repeat(32)}` as Hex,
  recoveryCommitment: SWAP.recoveryCommitment,
  relayerTip: 3n * 10n ** 18n,
  nonce: `0x${"88".repeat(32)}` as Hex,
}
export const SKY_ESCROW = predictSkyEscrowAddressLocally(SKY.factory, SKY)

export const BRIDGE: BridgeWithdrawalMemo = {
  provider: "across",
  chainId: 8453,
  token: "USDT",
  recipient: getAddress(`0x${"b1".repeat(20)}`),
  factory: getAddress(`0x${"fc".repeat(20)}`),
  fee: 250_000n,
  minReceived: 98_000_000n,
  recoveryCommitment: SWAP.recoveryCommitment,
  relayerTip: 2n * 10n ** 18n,
  nonce: `0x${"99".repeat(32)}` as Hex,
}
export const BRIDGE_ESCROW = predictAcrossBridgeEscrowAddressLocally(
  BRIDGE.factory,
  acrossBridgeEscrowArgs(BRIDGE.token, BRIDGE.chainId, { ...BRIDGE, acrossFee: BRIDGE.fee })!,
)

export const PLAN = planSwapOnWithdraw({
  swapEscrowFactoryV2: SWAP.factory,
  output: SWAP.output,
  l1Recipient: SWAP.recipient,
  recovery: RECOVERY,
  amount: 100n * 10n ** 18n,
  withdrawalFee: 0n,
  withdrawalRelayerTip: 0n,
  proverTip: 0n,
  relayerTip: SWAP.relayerTip,
  nonce: SWAP.nonce,
})
