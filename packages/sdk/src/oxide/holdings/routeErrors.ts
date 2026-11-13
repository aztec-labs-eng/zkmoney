import { WalletError } from "@obsidion/core/errors"
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  RawContractError,
} from "viem"

/** Whether `error` is a call the chain ran and reverted, rather than a failure to read the chain. */
export function isRevert(error: unknown): boolean {
  const cause = error instanceof WalletError ? error.cause : error
  return (
    cause instanceof BaseError &&
    cause.walk(
      (e) =>
        e instanceof ContractFunctionRevertedError ||
        e instanceof ContractFunctionZeroDataError ||
        e instanceof ExecutionRevertedError ||
        e instanceof RawContractError,
    ) !== null
  )
}

/**
 * Whether `error`, from `readHoldingRoute`, refuses the holding itself: nothing routes it, its
 * deployment does not match, or a read of it reverted. A failure to read the chain is not.
 */
export const isRouteRefused = (error: unknown): boolean =>
  (error instanceof WalletError &&
    (error.code === "holding.unsupported" || error.code === "move.routeMismatch")) ||
  isRevert(error)
