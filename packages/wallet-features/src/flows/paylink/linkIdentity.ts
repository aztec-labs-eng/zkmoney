import { paylinkIdentity } from "@obsidion/front-core/headless"
import { decodePaylinkInline } from "@obsidion/sdk"

export function linkIdentity(fragment: string): string {
  return paylinkIdentity(decodePaylinkInline(fragment))
}
