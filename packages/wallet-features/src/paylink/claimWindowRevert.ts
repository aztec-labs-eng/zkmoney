// hermes-check: skipped until S9 -- ZKM-2271
/** The words for a claim the escrow's time gate refused, which run front-core's revert checks. */
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { isPaylinkWindowNotOpenRevert, isPaylinkWindowRevert } from "@obsidion/front-core/headless"
import copy from "./claimWindow.copy"

/** Error-sheet copy for a claim the escrow's time gate refused; `undefined` for any other error. */
export function claimWindowRevertCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  if (isPaylinkWindowNotOpenRevert(error))
    return { title: copy.notClaimableYetTitle, message: copy.notClaimableYet }
  // Expired at the window's end: waiting won't reopen it.
  if (isPaylinkWindowRevert(error))
    return { title: copy.windowClosedTitle, message: copy.windowClosed }
}
