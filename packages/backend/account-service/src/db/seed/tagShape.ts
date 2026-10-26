import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { normalize } from "viem/ens"

/** The wallet's `normalizeTag` charset: lowercase, digits, underscore, internal hyphens. */
const TAG_CHARSET = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

/** The wallet's `normalizeTag(tag) === tag`: a bare tag that ENS normalization leaves unchanged. */
export const isRegistrableTag = (tag: string): boolean => {
  if (tag.length > MAX_TAG_LENGTH || !TAG_CHARSET.test(tag)) return false
  try {
    return normalize(tag) === tag
  } catch {
    return false
  }
}
