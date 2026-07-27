/**
 * Device wiring for the migration's deposit-exit enumeration — binds front-core's
 * `enumerateDepositExitCandidates` over the frozen band's L1 surface (portal Sweep/Deposit
 * logs + Inbox MessageSent subtree, addresses from the frozen GENERATIONS entry and the
 * frozen node's info). One bound source feeds BOTH seams: candidates → the v4 prover boot,
 * the full enumeration (residuals included) → createMigrationSteps.
 *
 * Records carry whichever L2 address was current when the deposit was made (the v4-era
 * address for frozen-band sweeps), so enumeration runs per distinct record recipient; the
 * frozen-portal message-key read scopes out canonical-band sweeps by returning null.
 */
import type { Address, PublicClient } from "viem"
import {
  createDepositExitL1Reads,
  enumerateDepositExitCandidates,
  SIPADepositStore,
  type DepositExitEnumeration,
} from "@obsidion/front-core"
import { buildInboxSiblingPathHex, type InboxMessageSource } from "@obsidion/sdk"

// Same event shape on the v4 and canonical pins (checkpointNumber-indexed, bytes32 `hash`
// leaf — the pin-tolerant path builder reads `leaf` or `hash`).
const INBOX_MESSAGE_SENT_ABI = [
  {
    type: "event",
    name: "MessageSent",
    inputs: [
      { name: "checkpointNumber", type: "uint256", indexed: true },
      { name: "index", type: "uint256", indexed: false },
      { name: "hash", type: "bytes32", indexed: true },
      { name: "rollingHash", type: "bytes16", indexed: false },
    ],
  },
] as const

/** The frozen (4.3.0 `node_*` RPC) node's Inbox address. */
async function fetchInboxAddress(nodeUrl: string): Promise<Address> {
  const res = await fetch(nodeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
  })
  if (!res.ok) throw new Error(`v4 exit: frozen node info fetch failed (${res.status})`)
  const body = (await res.json()) as {
    result?: { l1ContractAddresses?: { inboxAddress?: string } }
  }
  const inbox = body.result?.l1ContractAddresses?.inboxAddress
  if (!inbox) throw new Error("v4 exit: frozen node info has no l1ContractAddresses.inboxAddress")
  return inbox as Address
}

function inboxSource(publicClient: PublicClient, inbox: Address): InboxMessageSource {
  return {
    client: { getBlockNumber: () => publicClient.getBlockNumber() },
    getMessageSentEvents: async (fromBlock: bigint, toBlock: bigint) =>
      (await publicClient.getContractEvents({
        address: inbox,
        abi: INBOX_MESSAGE_SENT_ABI,
        eventName: "MessageSent",
        fromBlock,
        toBlock,
      })) as unknown as Awaited<ReturnType<InboxMessageSource["getMessageSentEvents"]>>,
  }
}

export interface DepositExitEnumerationArgs {
  /** Frozen node RPC URL, already device-rewritten. */
  frozenNodeUrl: string
  /** The frozen band's L1 TEE portal. */
  frozenPortalAddress: string
  publicClient: PublicClient
  store: SIPADepositStore
}

export function makeDepositExitEnumeration(
  args: DepositExitEnumerationArgs,
): () => Promise<DepositExitEnumeration> {
  let inboxAddress: Promise<Address> | null = null
  return async () => {
    await args.store.load()
    const records = args.store.list()
    const recipients = [...new Set(records.map((r) => r.recipientL2Address.toLowerCase()))]
    if (recipients.length === 0) return { candidates: [], residuals: [] }

    let inboxFetch = inboxAddress
    if (!inboxFetch) {
      inboxFetch = fetchInboxAddress(args.frozenNodeUrl)
      inboxAddress = inboxFetch
      // A transient node failure must not poison the memo for the session — clear so retries re-fetch.
      inboxFetch.catch(() => {
        if (inboxAddress === inboxFetch) inboxAddress = null
      })
    }
    const inbox = inboxSource(args.publicClient, await inboxFetch)
    // Version seam: front-core types its client against the root workspace's @aztec/viem;
    // the mobile client duck-types into it (same v4BootWallet cast philosophy).
    const l1Reads = createDepositExitL1Reads(
      args.publicClient as unknown as Parameters<typeof createDepositExitL1Reads>[0],
      args.frozenPortalAddress as Parameters<typeof createDepositExitL1Reads>[1],
    )
    const buildSiblingPath = (messageLeafIndex: bigint, anchorBlock?: bigint) =>
      buildInboxSiblingPathHex(
        inbox,
        messageLeafIndex,
        anchorBlock === undefined ? {} : { anchorBlock },
      )

    const out: DepositExitEnumeration = { candidates: [], residuals: [] }
    for (const recipientL2Address of recipients) {
      const one = await enumerateDepositExitCandidates({
        records,
        recipientL2Address,
        l1Reads,
        buildSiblingPath,
      })
      out.candidates.push(...one.candidates)
      out.residuals.push(...one.residuals)
    }
    return out
  }
}

/**
 * Attempt-scoped memo over the enumeration: both consumers (prover-boot candidates +
 * createMigrationSteps residuals) read ONE underlying enumeration within an attempt.
 * `invalidate()` at attempt start (wired into beforeExit) forces the next read fresh —
 * a retry always re-enumerates. A rejected read clears itself.
 */
export function memoizeDepositExitEnumeration(fn: () => Promise<DepositExitEnumeration>): {
  get: () => Promise<DepositExitEnumeration>
  invalidate: () => void
} {
  let memo: Promise<DepositExitEnumeration> | null = null
  return {
    get: () => {
      if (!memo) {
        const p = fn()
        memo = p
        p.catch(() => {
          if (memo === p) memo = null
        })
      }
      return memo
    },
    invalidate: () => {
      memo = null
    },
  }
}
