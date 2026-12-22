import {
  CONNECT_BACK_TAG_MAX_LEN,
  CONNECT_BACK_TAG_REGEX,
  ConnectBackContentSchema,
  type ConnectBackContent,
} from "./types.js"

export const CONNECT_BACK_VERSION = 1

export interface BuildConnectBackArgs {
  uuid: string

  version?: number

  tag?: string
}

function normalizeClaimedTag(tag: string): string {
  let next = tag.trim().toLowerCase()
  if (next.startsWith("@")) next = next.slice(1)
  return next
}

export function buildConnectBack(args: BuildConnectBackArgs): ConnectBackContent {
  const tag = args.tag ? normalizeClaimedTag(args.tag) : ""
  const draft: { version: number; uuid: string; tag?: string } = {
    version: args.version ?? CONNECT_BACK_VERSION,
    uuid: args.uuid,
  }
  if (tag && tag.length <= CONNECT_BACK_TAG_MAX_LEN && CONNECT_BACK_TAG_REGEX.test(tag)) {
    draft.tag = tag
  }

  return ConnectBackContentSchema.parse(draft)
}
