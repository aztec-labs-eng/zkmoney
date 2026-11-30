/** The code and words for a claim the escrow's time gate refused. */
import type { ErrorCode } from "@obsidion/core/errors"
import type { PaylinkWindowRevert } from "@obsidion/front-core/headless"
import { errorCatalog } from "../errorCatalog"
import copy from "./claimWindow.copy"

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

/** Error-sheet copy for a claim the escrow's time gate refused: its title, and its code's words. */
export function claimWindowRevertCopy(
  revert: PaylinkWindowRevert | undefined,
): { title: string; message: string } | undefined {
  const code = claimWindowRevertCode(revert)
  if (!code) return undefined
  const title =
    code === "paylink.windowNotOpen" ? copy.notClaimableYetTitle : copy.windowClosedTitle
  return { title, message: errorCatalog[code].words }
}
