import { normalize } from "viem/ens"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"

const TAG_CHARSET = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

export function normalizeTag(input: string): string | null {
  let tag = input.trim().toLowerCase()
  if (tag.startsWith("@")) tag = tag.slice(1)
  if (tag.endsWith(".zk.money")) tag = tag.slice(0, -9)
  if (!tag || tag.length > MAX_TAG_LENGTH || !TAG_CHARSET.test(tag)) return null
  try {
    return normalize(tag) === tag ? tag : null
  } catch {
    return null
  }
}
