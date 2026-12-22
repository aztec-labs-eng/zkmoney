import type { PaylinkParams } from "@obsidion/sdk"
import { linkIdentity } from "../../../engine/paylinks/paylinks"

export function paylinkIdentity(params: Pick<PaylinkParams, "paylinkType" | "secret">): string {
  return linkIdentity(params.paylinkType, params.secret.toString())
}
