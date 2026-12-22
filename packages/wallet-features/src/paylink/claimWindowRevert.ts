import type { ErrorCode } from "@obsidion/core/errors"
import type { PaylinkWindowRevert } from "@obsidion/front-core/headless"

export function claimWindowRevertCode(
  revert: PaylinkWindowRevert | undefined,
): Extract<ErrorCode, "paylink.windowNotOpen" | "paylink.windowClosed"> | undefined {
  if (revert === "notOpen") return "paylink.windowNotOpen"
  if (revert === "closed") return "paylink.windowClosed"
}
