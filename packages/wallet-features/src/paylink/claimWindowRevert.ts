/** The words for a claim the escrow's time gate refused. */
import type { PaylinkWindowRevert } from "@obsidion/front-core/headless"
import copy from "./claimWindow.copy"

/**
 * Error-sheet copy for a claim the escrow's time gate refused, by front-core's
 * `paylinkWindowRevert` of its error; `undefined` for any other error.
 */
export function claimWindowRevertCopy(
  revert: PaylinkWindowRevert | undefined,
): { title: string; message: string } | undefined {
  if (revert === "notOpen")
    return { title: copy.notClaimableYetTitle, message: copy.notClaimableYet }
  if (revert === "closed") return { title: copy.windowClosedTitle, message: copy.windowClosed }
}
