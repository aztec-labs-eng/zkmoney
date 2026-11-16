import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { tagRefusal } from "@obsidion/front-core"
import { fmt } from "../../lib/fmt"
import copy from "./tagError.copy"

/** The inline error under a tag field: why the typed tag was refused, in words. */
export function tagError(typed: string): string | undefined {
  const refusal = tagRefusal(typed)
  return refusal && fmt(copy[refusal], { max: MAX_TAG_LENGTH })
}
