import type { MoveDirection } from "@obsidion/front-core/headless"
import copy from "./savingsMove.copy"

export const savingsMoveLabel = (direction: MoveDirection) =>
  direction === "in" ? copy.movingIn : copy.movingOut

export const shortHex = (text: string): string =>
  text.replace(/0x([0-9a-fA-F]{4})[0-9a-fA-F]{8,}([0-9a-fA-F]{4})/g, "0x$1…$2")
