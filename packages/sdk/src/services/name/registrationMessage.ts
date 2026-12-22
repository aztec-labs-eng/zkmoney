import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { TimeoutError } from "@aztec-labs/foundation/error"
import type { Pace } from "@obsidion/core/cadence"
import { InboxContract } from "@aztec-labs/ethereum/contracts"
import type { ViemClient } from "@aztec-labs/ethereum/types"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import { L1Actor, L1ToL2Message, L2Actor } from "@aztec-labs/stdlib/messaging"
import type { Hex, PublicClient } from "viem"

export const REGISTRATION_MESSAGE_SECRET = Fr.ZERO

export function nameOwnershipMessageContent(bootstrap: EthAddress, nameHash: Buffer): Fr {
  if (nameHash.length !== 32) throw new Error("a name hash is 32 bytes")
  return sha256ToField([Buffer.concat([bootstrap.toBuffer(), nameHash])])
}

export interface RegistrationMessageTarget {
  fpc: AztecAddress
  namePortal: EthAddress
  bootstrap: EthAddress
  nameHash: Buffer
  rollupVersion: number
  l1ChainId: number
}

export type RegistrationMessageStatus = "pending" | "ready"

export interface RegistrationMessage {
  leafIndex: bigint
  messageHash: Fr
  status: RegistrationMessageStatus
}

export type RegistrationMessageNode = Pick<AztecNode, "getBlockData" | "getL1ToL2MessageIndex">

export interface RegistrationInbox {
  address: string
  client: {
    getBlockNumber(): Promise<bigint | number>
    getBlock(at: { blockTag: "latest" } | { blockNumber: bigint }): Promise<{
      number: bigint
      hash: Hex
    }>
  }
  getMessageSentEvents(
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<{ args: { index: bigint; leaf: Fr } }[]>
}

export function registrationInbox(
  client: PublicClient,
  inbox: EthAddress | Hex,
): RegistrationInbox {
  return new InboxContract(client as unknown as ViemClient, inbox)
}

const SCAN_CHUNK_BLOCKS = 9_000n
const SCAN_CHUNK_BUDGET = 30
const SCAN_CHUNK_CONCURRENCY = 6
const SCAN_REORG_OVERLAP_BLOCKS = 128n

export interface FindRegistrationMessageOptions {
  fromBlock?: bigint
  chunkBudget?: number
}

const scans = new Map<string, { through: bigint; hash: Hex; index: bigint | undefined }>()

export function resetRegistrationMessageScansForTests(): void {
  scans.clear()
}

export async function findRegistrationMessage(
  inbox: RegistrationInbox,
  node: RegistrationMessageNode,
  target: RegistrationMessageTarget,
  opts: FindRegistrationMessageOptions = {},
): Promise<RegistrationMessage | undefined> {
  const sender = new L1Actor(target.namePortal, target.l1ChainId)
  const recipient = new L2Actor(target.fpc, target.rollupVersion)
  const content = nameOwnershipMessageContent(target.bootstrap, target.nameHash)
  const secretHash = await computeSecretHash(REGISTRATION_MESSAGE_SECRET)
  const leafFor = (index: bigint) =>
    new L1ToL2Message(sender, recipient, content, secretHash, new Fr(index)).hash()
  const newest = (logs: Awaited<ReturnType<RegistrationInbox["getMessageSentEvents"]>>) =>
    logs
      .sort((a, b) => Number(b.args.index - a.args.index))
      .find((log) => log.args.leaf.equals(leafFor(log.args.index)))
  const walk = async (floor: bigint, head: bigint, budget: number) => {
    let to = head
    for (let i = 0; i < budget && to >= floor; i++) {
      const from = to - SCAN_CHUNK_BLOCKS + 1n > floor ? to - SCAN_CHUNK_BLOCKS + 1n : floor
      const log = newest(await inbox.getMessageSentEvents(from, to))
      if (log) return log
      to = from - 1n
    }
    return undefined
  }
  const readWindow = async (floor: bigint, head: bigint) => {
    if (head - floor >= SCAN_CHUNK_BLOCKS) {
      try {
        return newest(await inbox.getMessageSentEvents(floor, head))
      } catch {}
    }
    const ranges: [bigint, bigint][] = []
    for (let to = head; to >= floor; to -= SCAN_CHUNK_BLOCKS) {
      const from = to - SCAN_CHUNK_BLOCKS + 1n > floor ? to - SCAN_CHUNK_BLOCKS + 1n : floor
      ranges.push([from, to])
    }
    const logs: Awaited<ReturnType<RegistrationInbox["getMessageSentEvents"]>> = []
    let next = 0
    const worker = async () => {
      while (next < ranges.length) {
        const [from, to] = ranges[next++]!
        logs.push(...(await inbox.getMessageSentEvents(from, to)))
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(SCAN_CHUNK_CONCURRENCY, ranges.length) }, worker),
    )
    return newest(logs)
  }

  let index: bigint | undefined
  if (opts.fromBlock === undefined) {
    const head = BigInt(await inbox.client.getBlockNumber())
    index = (await walk(0n, head, opts.chunkBudget ?? SCAN_CHUNK_BUDGET))?.args.index
  } else {
    const key = [
      inbox.address.toLowerCase(),
      target.l1ChainId,
      target.namePortal.toString(),
      target.rollupVersion,
      target.fpc.toString(),
      content.toString(),
      opts.fromBlock,
    ].join(":")
    const { number: head, hash } = await inbox.client.getBlock({ blockTag: "latest" })
    const prior = scans.get(key)
    if (prior?.through === head && prior.hash === hash) {
      index = prior.index
    } else {
      const extendsPrior =
        prior &&
        head > prior.through &&
        (await inbox.client.getBlock({ blockNumber: prior.through })).hash === prior.hash
      const resume = extendsPrior ? prior.through + 1n - SCAN_REORG_OVERLAP_BLOCKS : opts.fromBlock
      const from = resume > opts.fromBlock ? resume : opts.fromBlock
      const log = await readWindow(from, head)
      if ((await inbox.client.getBlock({ blockNumber: head })).hash !== hash) {
        throw new Error("L1 changed during the registration message scan")
      }
      index = log?.args.index ?? (extendsPrior ? prior.index : undefined)
      scans.set(key, { through: head, hash, index })
    }
  }
  if (index === undefined) return undefined
  const messageHash = leafFor(index)
  return {
    leafIndex: index,
    messageHash,
    status: await registrationMessageStatus(node, messageHash),
  }
}

export async function registrationMessageStatus(
  node: RegistrationMessageNode,
  messageHash: Fr,
): Promise<RegistrationMessageStatus> {
  return (await isL1ToL2MessageReady(node as unknown as AztecNode, messageHash))
    ? "ready"
    : "pending"
}

export async function waitForRegistrationMessage(
  node: RegistrationMessageNode,
  messageHash: Fr,
  opts: { timeoutSeconds: number },
  pace: Pick<Pace, "wait" | "mark">,
): Promise<boolean> {
  const deadline = Date.now() + opts.timeoutSeconds * 1000
  for (;;) {
    const since = pace.mark()
    if (await isL1ToL2MessageReady(node as unknown as AztecNode, messageHash)) return true
    await pace.wait(1_000, undefined, since)
    if (opts.timeoutSeconds && Date.now() > deadline)
      throw new TimeoutError(`Timeout awaiting L1 to L2 message ${messageHash.toString()} ready`)
  }
}
