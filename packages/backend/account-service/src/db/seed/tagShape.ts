import { MAX_TAG_LENGTH } from "@obsidion/core/constants"

/** The wallet's `normalizeTag` charset: lowercase, digits, underscore, internal hyphens. */
const TAG_CHARSET = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

export const isRegistrableTag = (tag: string): boolean =>
  tag.length <= MAX_TAG_LENGTH && TAG_CHARSET.test(tag)
