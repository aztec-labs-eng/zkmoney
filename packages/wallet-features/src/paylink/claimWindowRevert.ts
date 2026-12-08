/** The code for a claim the escrow's time gate refused. */
import type { ErrorCode } from "@zkmoney/core/errors"
import type { PaylinkWindowRevert } from "@zkmoney/front-core/headless"

/**
 * The code for a claim the escrow's time gate refused, by front-core's `paylinkWindowRevert` of its
 * error; `undefined` for any other error.
 */
export function claimWindowRevertCode(
  revert: PaylinkWindowRevert | undefined,
): Extract<ErrorCode, "paylink.windowNotOpen" | "paylink.windowClosed"> | undefined {
  if (revert === "notOpen") return "paylink.windowNotOpen"
  if (revert === "closed") return "paylink.windowClosed"
}
