// The light node's L1. An l1-sim chain in this process, loaded from a snapshot of Aztec's L1 contracts as the
// local network deploys them (fixtures/aztec-l1.json, written by `aztec-l1-fixture.ts`), and served on a local port
// in this process (fetchRoutes.ts) for code that dials an L1 URL.
import { readFileSync } from "node:fs"
import { InboxContract, OutboxContract, RollupContract } from "@aztec-labs/ethereum/contracts"
import { createPublicClient, custom, encodeAbiParameters, hexToBigInt, keccak256 } from "viem"
import { foundry } from "viem/chains"
import { span } from "./spans.js"
import { route, unroute } from "./fetchRoutes.js"
import { L1Chain, type L1Snapshot, createL1Provider } from "@obsidion/l1-sim"

export interface AztecL1Fixture {
  addresses: Record<string, string>
  rollupVersion: number
  snapshot: L1Snapshot
}

/** One L1 to L2 message as the archiver's message store keeps it. */
export interface InboxMessage {
  index: bigint
  leaf: import("@aztec-labs/foundation/curves/bn254").Fr
  l1BlockNumber: bigint
  inboxRollingHash: import("@aztec-labs/foundation/curves/bn254").Fr
}

/** An L1 chain as {@link LightL1.snapshot} records it: the chain and how far the light node has read its Inbox. */
export interface LightL1Snapshot {
  chain: L1Snapshot
  scanned: string
}

export interface LightL1 {
  /** The chain now; {@link LightL1.restore} replaces it behind the same URL. */
  readonly chain: L1Chain
  url: string
  fixture: Omit<AztecL1Fixture, "snapshot">
  /** MessageSent events mined since the last call, in Inbox order. */
  newInboxMessages(): Promise<InboxMessage[]>
  /** Whether L1 has mined blocks the light node has not scanned its Inbox in. */
  hasUnscannedBlocks(): boolean
  /** The Outbox, read the way the archiver reads it. */
  readonly outbox: OutboxContract
  /**
   * Records a checkpoint on L1 as proposing and proving it would: its archive and the chain tips on the rollup, and
   * its epoch's Outbox root (one checkpoint per epoch). Writes storage directly, as the rollup cheat codes do, and
   * mines a block at the checkpoint's time, as the propose would land.
   */
  settleCheckpoint(
    checkpoint: bigint,
    archiveRoot: bigint,
    outHash: bigint,
    timestamp: number,
  ): Promise<void>
  /** Moves L1's clock to at least `timestamp` and mines a block there. */
  warpTo(timestamp: number): Promise<void>
  snapshot(): LightL1Snapshot
  restore(snapshot: LightL1Snapshot): Promise<void>
  /** Answers one JSON-RPC request body (single or batch), as the URL's handler does. */
  handle(body: string): Promise<string>
  close(): Promise<void>
}

let fixtureCache: AztecL1Fixture | undefined
const loadFixture = () =>
  (fixtureCache ??= JSON.parse(
    readFileSync(new URL("./fixtures/aztec-l1.json", import.meta.url), "utf8"),
  ))

export async function startLightL1(): Promise<LightL1> {
  const { snapshot, ...fixture } = loadFixture()
  let chain!: L1Chain
  let provider!: ReturnType<typeof createL1Provider>
  let inbox!: InboxContract
  let outbox!: OutboxContract
  let scanned = 0n
  const use = (next: L1Chain, scannedTo: bigint) => {
    chain = next
    if (process.env.L1SIM_SLOTS_IN_AN_EPOCH)
      chain.slotsInAnEpoch = Number(process.env.L1SIM_SLOTS_IN_AN_EPOCH)
    const raw = createL1Provider(chain)
    provider = {
      ...raw,
      request: (args: { method: string; params?: unknown }) =>
        span(`l1.${args.method}`, () => raw.request(args as never)),
    } as typeof raw
    const client = createPublicClient({
      chain: foundry,
      transport: custom(provider),
      pollingInterval: 50,
    })
    inbox = new InboxContract(client as never, fixture.addresses.inboxAddress!)
    outbox = new OutboxContract(client as never, fixture.addresses.outboxAddress!)
    scanned = scannedTo
  }
  // A block with no transactions sends no Inbox message, so one mined right after a scan needs no scan of its own.
  const mineEmpty = async () => {
    const before = BigInt(chain.head.header.number)
    await chain.mineEmpty()
    if (scanned === before) scanned = BigInt(chain.head.header.number)
  }
  const loaded = await L1Chain.load(snapshot)
  use(loaded, BigInt(loaded.head.header.number))
  const answer = async (call: { id?: unknown; method: string; params?: unknown[] }) => {
    try {
      return { jsonrpc: "2.0", id: call.id ?? null, result: await provider.request(call) }
    } catch (err) {
      const { code, message, data } = err as { code?: number; message?: string; data?: unknown }
      return {
        jsonrpc: "2.0",
        id: call.id ?? null,
        error: { code: code ?? -32603, message: message ?? String(err), data },
      }
    }
  }
  const handle = async (body: string) => {
    const parsed = JSON.parse(body)
    const reply = Array.isArray(parsed)
      ? await Promise.all(parsed.map(answer))
      : await answer(parsed)
    return JSON.stringify(reply)
  }
  const url = await route("l1", async (body) => ({ status: 200, body: await handle(body) }))

  return {
    get chain() {
      return chain
    },
    url,
    fixture,
    async newInboxMessages() {
      const head = BigInt(chain.head.header.number)
      if (head <= scanned) return []
      const logs = await inbox.getMessageSentEvents(scanned + 1n, head)
      scanned = head
      return logs.map((log) => ({
        index: log.args.index,
        leaf: log.args.leaf,
        l1BlockNumber: log.l1BlockNumber,
        inboxRollingHash: log.args.inboxRollingHash,
      }))
    },
    hasUnscannedBlocks: () => BigInt(chain.head.header.number) > scanned,
    get outbox() {
      return outbox
    },
    async settleCheckpoint(checkpoint, archiveRoot, outHash, timestamp) {
      const word = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}` as const
      const rollup = fixture.addresses.rollupAddress! as `0x${string}`
      const stf = hexToBigInt(RollupContract.stfStorageSlot as `0x${string}`)
      const archiveSlot = hexToBigInt(
        keccak256(
          encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [checkpoint, stf + 1n]),
        ),
      )
      await chain.setStorageAt(rollup, archiveSlot, word(archiveRoot))
      await chain.setStorageAt(
        rollup,
        stf,
        word(RollupContract.packChainTips(checkpoint, checkpoint)),
      )
      if (outHash !== 0n)
        await chain.setStorageAt(
          fixture.addresses.outboxAddress! as `0x${string}`,
          OutboxContract.getEpochRootStorageSlot(checkpoint as never, 1),
          word(outHash),
        )
      if (timestamp > Number(chain.head.header.timestamp)) chain.setNextBlockTimestamp(timestamp)
      await mineEmpty()
    },
    async warpTo(timestamp: number) {
      if (Number(chain.head.header.timestamp) >= timestamp) return
      chain.setNextBlockTimestamp(timestamp)
      await mineEmpty()
    },
    snapshot: () => ({ chain: chain.dump(), scanned: scanned.toString() }),
    async restore(next) {
      use(await L1Chain.load(next.chain), BigInt(next.scanned))
    },
    handle,
    close: async () => void unroute(url),
  }
}
