import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { normalize } from "viem/ens"

const TAG_CHARSET = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

export const isRegistrableTag = (tag: string): boolean => {
  if (tag.length > MAX_TAG_LENGTH || !TAG_CHARSET.test(tag)) return false
  try {
    return normalize(tag) === tag
  } catch {
    return false
  }
}
