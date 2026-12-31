import type { Address } from "viem"
import type { WithdrawalRecord } from "../../core/services/bridge/types"

/**
 * The L1 address a withdrawal's burn pays and the portal releases to. A route on the `MultiStepExecutor` pays the
 * executor, which converts what it gets and pays `recipient`; a direct withdrawal pays `recipient`.
 */
export const releaseRecipient = (
  record: Pick<
    WithdrawalRecord,
    "recipient" | "bridgeOut" | "executorSwap" | "executorUnwrap" | "stablecoinPayout"
  >,
): Address =>
  record.bridgeOut?.executor ??
  record.executorSwap?.executor ??
  record.executorUnwrap?.executor ??
  record.stablecoinPayout?.executor ??
  record.recipient
