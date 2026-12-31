/**
 * The `RecoveryEscrow` Across refunds when nobody fills a bridge-out's deposit. It holds the refund
 * until the burn's recovery account signs it out.
 */
import {
  acrossBridgeRoute,
  bridgeRefundEscrowAddress,
  isBridgeOutToken,
  type BridgeRefundEscrow,
} from "@obsidion/sdk"
import { isAddressEqual, type Address, type Hex } from "viem"
import type { WithdrawalRecord } from "../../core/services/bridge/types"

/** The token a bridge-out's bridge refunds: its input. */
export function bridgeRefundToken({
  bridgeOut,
  swapOutput,
}: Pick<WithdrawalRecord, "bridgeOut" | "swapOutput">): Address | undefined {
  if (!bridgeOut || !swapOutput || !isBridgeOutToken(swapOutput)) return undefined
  const route = acrossBridgeRoute(swapOutput, bridgeOut.chainId)
  return route?.acrossInputToken.toString() as Address | undefined
}

/** A recovery escrow that holds a bridge's refund. */
export interface RefundEscrow extends BridgeRefundEscrow {
  escrow: Address
  /** What the recovery salt derives from. */
  nonce: Hex
  /** The refunded token: the bridge's input. */
  token: Address
}

/**
 * The recovery escrow `record`'s bridge-out was refunded to. Undefined until the refund, and for a
 * record whose values derive another address than the refunded one.
 */
export function refundEscrow(
  record: Pick<WithdrawalRecord, "bridgeOut" | "swapOutput">,
): RefundEscrow | undefined {
  const { bridgeOut } = record
  if (!bridgeOut?.refunded || !bridgeOut.refundEscrow) return undefined
  const { refundEscrow: opened, refundTo: escrow, nonce } = bridgeOut
  const token = bridgeRefundToken(record)
  if (!token || !isAddressEqual(bridgeRefundEscrowAddress(opened), escrow)) return undefined
  return { ...opened, escrow, nonce, token }
}
