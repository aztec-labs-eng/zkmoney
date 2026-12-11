// A record that outgrows one locator log is split into parts announced in one transaction. Each part
// opens with its version, the id of the publish it belongs to, its index and the part count, all
// under the link key's signature. A reader takes the highest version whose parts are all there, so a
// copy of an older log announced again never rolls the record back.

import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  findLinkPayloads,
  MAX_LINK_PAYLOAD_BYTES,
  type LinkKind,
  type LocatedLink,
} from "./linkLocator.js"
import type { ContractClasses } from "../../helpers/contractClasses.js"

const VERSION_BYTES = 4
const PUBLISH_BYTES = 4
const HEADER_BYTES = VERSION_BYTES + PUBLISH_BYTES + 2
const MAX_VERSION = 0xffffffff

export const LINK_RECORD_PART_BYTES = MAX_LINK_PAYLOAD_BYTES - HEADER_BYTES
/** One sponsored transaction carries at most five calls; four parts leave room for a gate. */
export const MAX_LINK_RECORD_PARTS = 4
export const MAX_LINK_RECORD_BYTES = LINK_RECORD_PART_BYTES * MAX_LINK_RECORD_PARTS

export interface LinkRecord {
  /** Counts up from 1 with each publish. */
  version: number
  bytes: Uint8Array
}

/** The payloads one publish of `record` announces, one per part. */
export function linkRecordPayloads(
  record: LinkRecord,
  publishId: number = new DataView(crypto.getRandomValues(new Uint8Array(4)).buffer).getUint32(0),
): Uint8Array[] {
  const { version, bytes } = record
  if (!Number.isInteger(version) || version < 1 || version > MAX_VERSION) {
    throw new Error(`a link record's version is a whole number from 1 to ${MAX_VERSION}`)
  }
  if (bytes.length > MAX_LINK_RECORD_BYTES) {
    throw new Error(`a link record holds at most ${MAX_LINK_RECORD_BYTES} bytes`)
  }
  const count = Math.max(1, Math.ceil(bytes.length / LINK_RECORD_PART_BYTES))
  return Array.from({ length: count }, (_, index) => {
    const chunk = bytes.subarray(
      index * LINK_RECORD_PART_BYTES,
      (index + 1) * LINK_RECORD_PART_BYTES,
    )
    const part = new Uint8Array(HEADER_BYTES + chunk.length)
    const header = new DataView(part.buffer)
    header.setUint32(0, version)
    header.setUint32(VERSION_BYTES, publishId)
    part[VERSION_BYTES + PUBLISH_BYTES] = index
    part[VERSION_BYTES + PUBLISH_BYTES + 1] = count
    part.set(chunk, HEADER_BYTES)
    return part
  })
}

interface Publish {
  version: number
  count: number
  block: number
  parts: Map<number, Uint8Array>
}

/** The newest complete record among a link's payloads; the later publish wins a tied version. */
export function latestLinkRecord(
  found: readonly Pick<LocatedLink, "bytes" | "blockNumber">[],
): LinkRecord | undefined {
  const publishes = new Map<string, Publish>()
  for (const { bytes, blockNumber } of found) {
    if (bytes.length < HEADER_BYTES) continue
    const header = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES)
    const version = header.getUint32(0)
    const index = bytes[VERSION_BYTES + PUBLISH_BYTES]!
    const count = bytes[VERSION_BYTES + PUBLISH_BYTES + 1]!
    if (version < 1 || count < 1 || count > MAX_LINK_RECORD_PARTS || index >= count) continue
    const key = `${version}:${header.getUint32(VERSION_BYTES)}`
    const publish = publishes.get(key) ?? { version, count, block: blockNumber, parts: new Map() }
    if (publish.count !== count) continue
    publish.block = Math.max(publish.block, blockNumber)
    publish.parts.set(index, bytes.subarray(HEADER_BYTES))
    publishes.set(key, publish)
  }
  let latest: Publish | undefined
  for (const publish of publishes.values()) {
    if (publish.parts.size !== publish.count) continue
    if (
      !latest ||
      publish.version > latest.version ||
      (publish.version === latest.version && publish.block > latest.block)
    ) {
      latest = publish
    }
  }
  if (!latest) return undefined
  const { parts } = latest
  const chunks = Array.from({ length: latest.count }, (_, i) => parts.get(i)!)
  const bytes = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.length
  }
  return { version: latest.version, bytes }
}

/** The newest complete record published under `seed`, or undefined while none is. */
export async function findLinkRecord(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  contractService: ContractClasses,
  kind: LinkKind,
  seed: Uint8Array,
): Promise<LinkRecord | undefined> {
  return latestLinkRecord(await findLinkPayloads(node, contractService, kind, seed))
}
