// A short link carries a 16-byte seed; everything else it needs sits in one LinkLocator log on
// chain, found by a tag and sealed with a keystream that only the seed's holder can compute.

import { Buffer } from "buffer"
import { Contract, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  computeContractAddressFromInstance,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { computeSiloedPrivateLogFirstField } from "@aztec/stdlib/hash"
import { SiloedTag } from "@aztec/stdlib/logs"
import { getLinkLocatorArtifact, registerContractInPXE } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

export const LINK_SEED_BYTES = 16

/** What a link opens. Mixed into the secret, so one seed never opens two kinds of link. */
export enum LinkKind {
  Paylink = 1,
  Request = 2,
}

// Frozen 4-byte ASCII selectors ("LKSE" / "LKTG" / "LKKY"). Changing one strands every link
// minted under it.
const SECRET_SEPARATOR = 0x4c4b5345
const TAG_SEPARATOR = 0x4c4b5447
const KEY_SEPARATOR = 0x4c4b4b59

// `announce` takes PRIVATE_LOG_CIPHERTEXT_LEN fields: a length, then 31-byte chunks.
const PAYLOAD_FIELDS = 15
const CHUNK_BYTES = 31
const CHUNK_LIMIT = 1n << BigInt(CHUNK_BYTES * 8)
export const MAX_LINK_PAYLOAD_BYTES = (PAYLOAD_FIELDS - 1) * CHUNK_BYTES

/**
 * Every LinkLocator class a released client has announced under, the bundled one first. An
 * announcement is siloed by its locator's address, so removing a class strands its links. A new
 * class goes in front; `linkLocator.test.ts` fails until it does.
 */
export const LINK_LOCATOR_CLASS_IDS = [
  "0x2675f64cb9f1514f0bd59f9a830b50e067e736d810dc8097588a6faff1d4244e",
]

export function randomLinkSeed(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(LINK_SEED_BYTES))
}

/** The link's secret: a field only the seed's holder can compute. */
export function linkSecret(kind: LinkKind, seed: Uint8Array): Promise<Fr> {
  if (seed.length !== LINK_SEED_BYTES) throw new Error(`a link seed is ${LINK_SEED_BYTES} bytes`)
  const value = BigInt(`0x${Buffer.from(seed).toString("hex")}`)
  return poseidon2HashWithSeparator([new Fr(kind), new Fr(value)], SECRET_SEPARATOR)
}

export function linkTag(secret: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([secret], TAG_SEPARATOR)
}

function keystream(secret: Fr): Promise<Fr[]> {
  return Promise.all(
    Array.from({ length: PAYLOAD_FIELDS }, (_, i) =>
      poseidon2HashWithSeparator([secret, new Fr(i)], KEY_SEPARATOR),
    ),
  )
}

/** `bytes` as a full-length log payload, each field offset by the secret's keystream. */
export async function sealLinkPayload(secret: Fr, bytes: Uint8Array): Promise<Fr[]> {
  if (bytes.length > MAX_LINK_PAYLOAD_BYTES) {
    throw new Error(`a link payload holds at most ${MAX_LINK_PAYLOAD_BYTES} bytes`)
  }
  const plain = [new Fr(bytes.length)]
  for (let i = 1; i < PAYLOAD_FIELDS; i++) {
    const chunk = Buffer.alloc(CHUNK_BYTES)
    Buffer.from(bytes.subarray((i - 1) * CHUNK_BYTES, i * CHUNK_BYTES)).copy(chunk)
    plain.push(new Fr(BigInt(`0x${chunk.toString("hex")}`)))
  }
  const key = await keystream(secret)
  return plain.map((field, i) => field.add(key[i]!))
}

/** The bytes a payload sealed under `secret` holds, or undefined when it was sealed otherwise. */
export async function openLinkPayload(secret: Fr, fields: Fr[]): Promise<Uint8Array | undefined> {
  if (fields.length < PAYLOAD_FIELDS) return undefined
  const key = await keystream(secret)
  const plain = fields.slice(0, PAYLOAD_FIELDS).map((field, i) => field.sub(key[i]!).toBigInt())
  const length = plain[0]!
  if (length > BigInt(MAX_LINK_PAYLOAD_BYTES)) return undefined
  const chunks: Buffer[] = []
  for (const value of plain.slice(1)) {
    if (value >= CHUNK_LIMIT) return undefined
    chunks.push(Buffer.from(value.toString(16).padStart(CHUNK_BYTES * 2, "0"), "hex"))
  }
  const bytes = Buffer.concat(chunks)
  if (bytes.subarray(Number(length)).some((b) => b !== 0)) return undefined
  return new Uint8Array(bytes.subarray(0, Number(length)))
}

// Spelled out: the browser Buffer polyfill has no "base64url" encoding.
export function bytesToBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

export function base64UrlToBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64"))
}

/** The fragment a short link carries: its kind, then its seed. */
export function encodeLinkFragment(kind: LinkKind, seed: Uint8Array): string {
  if (seed.length !== LINK_SEED_BYTES) throw new Error(`a link seed is ${LINK_SEED_BYTES} bytes`)
  return bytesToBase64Url(Uint8Array.from([kind, ...seed]))
}

/** A short link's kind and seed, or undefined for any other fragment. */
export function decodeLinkFragment(
  fragment: string,
): { kind: LinkKind; seed: Uint8Array } | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(fragment)) return undefined
  const bytes = base64UrlToBytes(fragment)
  if (bytes.length !== LINK_SEED_BYTES + 1) return undefined
  const kind = bytes[0]
  if (kind !== LinkKind.Paylink && kind !== LinkKind.Request) return undefined
  return { kind, seed: new Uint8Array(bytes.subarray(1)) }
}

/** The bundled locator: salt 0, no initializer, no keys, so its address is a function of its class. */
export async function linkLocatorInstance(): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(await getLinkLocatorArtifact(), {
    salt: new Fr(0n),
  })
}

/** The locator's address under every listed class, the bundled instance first. */
export async function linkLocatorAddresses(): Promise<AztecAddress[]> {
  const instance = await linkLocatorInstance()
  const { address: _, ...fields } = instance
  const own = instance.currentContractClassId.toString()
  const others = await Promise.all(
    LINK_LOCATOR_CLASS_IDS.filter((id) => id !== own).map((id) => {
      const classId = Fr.fromHexString(id)
      const swapped = {
        ...fields,
        currentContractClassId: classId,
        originalContractClassId: classId,
      }
      return computeContractAddressFromInstance(swapped)
    }),
  )
  return [instance.address, ...others]
}

export interface LocatedLink {
  bytes: Uint8Array
  txHash: string
  blockNumber: number
  /** The announcing tx's nullifiers. */
  nullifiers: Fr[]
}

/**
 * Every payload announced under `secret`, oldest first. The locator nullifies each tag it
 * announces under, so a current locator holds at most one; a caller still checks a payload against
 * the chain where it can.
 */
export async function findLinkPayloads(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  secret: Fr,
): Promise<LocatedLink[]> {
  const tag = await linkTag(secret)
  const tags = await Promise.all(
    (
      await linkLocatorAddresses()
    ).map(async (address) => new SiloedTag(await computeSiloedPrivateLogFirstField(address, tag))),
  )
  const results = await node.getPrivateLogsByTags({ tags, includeEffects: true })
  const found: LocatedLink[] = []
  for (const log of results.flat()) {
    const bytes = await openLinkPayload(secret, log.logData.slice(1))
    if (!bytes) continue
    found.push({
      bytes,
      txHash: log.txHash.toString(),
      blockNumber: Number(log.blockNumber),
      nullifiers: log.nullifiers ?? [],
    })
  }
  return found.sort((a, b) => a.blockNumber - b.blockNumber)
}

/** The `announce` call publishing `bytes` under `secret`, with the locator registered in the PXE. */
export async function linkAnnounceInteraction(
  wallet: ObsidionWallet,
  secret: Fr,
  bytes: Uint8Array,
): Promise<ContractFunctionInteraction> {
  const artifact = await getLinkLocatorArtifact()
  const instance = await linkLocatorInstance()
  await registerContractInPXE(wallet.pxe, instance, artifact)
  return Contract.at(instance.address, artifact, wallet).methods.announce!(
    await linkTag(secret),
    await sealLinkPayload(secret, bytes),
  )
}
