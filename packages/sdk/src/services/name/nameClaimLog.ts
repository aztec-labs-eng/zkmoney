import { getAbiItem, type Address, type Hex, type PublicClient } from "viem"
import { NameRegistryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { readNameOf } from "@obsidion/l1-contracts/name_registry.js"

const NAME_CLAIMED_EVENT = getAbiItem({ abi: NameRegistryAbi, name: "NameClaimed" })

export interface NameClaimLogRecord {
  nameHash: Hex
  nonce: string
  deadline: string
  signature: Hex
}

const SCAN_CHUNK_BLOCKS = 9_000n
const SCAN_CHUNK_BUDGET = 200

export class NameClaimScanExhaustedError extends Error {
  constructor(oxideAccount: Address, scannedFrom: bigint) {
    super(
      `NameClaimed log for ${oxideAccount} not located within the scan budget ` +
        `(scanned back to block ${scannedFrom}); the live NameRegistry binding proves it exists — ` +
        `pass fromBlock (the NameRegistry deployment block) or raise the budget`,
    )
    this.name = "NameClaimScanExhaustedError"
  }
}

export async function readNameClaimLog(
  publicClient: PublicClient,
  nameRegistry: Address,
  oxideAccount: Address,
  fromBlock?: bigint,
): Promise<NameClaimLogRecord | null> {
  const nameHash = await readNameOf(publicClient, nameRegistry, oxideAccount)
  if (!nameHash || /^0x0*$/.test(nameHash)) return null

  const args = { owner: oxideAccount, nameHash }

  if (fromBlock !== undefined) {
    const logs = await publicClient.getLogs({
      address: nameRegistry,
      event: NAME_CLAIMED_EVENT,
      args,
      fromBlock,
      toBlock: "latest",
    })
    return toRecord(logs.at(-1), oxideAccount, fromBlock)
  }

  const head = await publicClient.getBlockNumber()
  let to = head
  let reachedGenesis = false
  for (let i = 0; i < SCAN_CHUNK_BUDGET; i++) {
    const from = to >= SCAN_CHUNK_BLOCKS ? to - SCAN_CHUNK_BLOCKS + 1n : 0n
    const logs = await publicClient.getLogs({
      address: nameRegistry,
      event: NAME_CLAIMED_EVENT,
      args,
      fromBlock: from,
      toBlock: to,
    })
    const latest = logs.at(-1)
    if (latest) return toRecord(latest, oxideAccount, from)
    if (from === 0n) {
      reachedGenesis = true
      break
    }
    to = from - 1n
  }
  if (!reachedGenesis) throw new NameClaimScanExhaustedError(oxideAccount, to)
  throw new Error(
    `NameRegistry ${nameRegistry} maps ${oxideAccount} to a name but no NameClaimed log exists in ` +
      `the scanned history — incomplete RPC log history?`,
  )
}

function toRecord(
  log: { args?: unknown } | undefined,
  oxideAccount: Address,
  scannedFrom: bigint,
): NameClaimLogRecord {
  const { nameHash, nonce, deadline, signature } = (log?.args ?? {}) as {
    nameHash?: Hex
    nonce?: bigint
    deadline?: bigint
    signature?: Hex
  }
  if (!nameHash || nonce === undefined || deadline === undefined || !signature) {
    throw new NameClaimScanExhaustedError(oxideAccount, scannedFrom)
  }
  return {
    nameHash,
    nonce: nonce.toString(),
    deadline: deadline.toString(),
    signature,
  }
}
