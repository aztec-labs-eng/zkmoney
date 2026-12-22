import { readFileSync } from "node:fs"
import { InboxContract, OutboxContract, RollupContract } from "@aztec-labs/ethereum/contracts"
import { createPublicClient, custom, encodeAbiParameters, hexToBigInt, keccak256 } from "viem"
import { foundry } from "viem/chains"
import { span } from "./spans.js"
import { route, unroute } from "./fetchRoutes.js"
import { L1Chain, type L1Snapshot, createL1Provider } from "@obsidion/l1-sim"

export interface RollupFixture {
  addresses: Record<string, `0x${string}`>
  rollupVersion: number
}

export interface AztecL1Fixture {
  rollups: RollupFixture[]
  snapshot: L1Snapshot
}

export interface InboxMessage {
  index: bigint
  leaf: import("@aztec-labs/foundation/curves/bn254").Fr
  l1BlockNumber: bigint
  inboxRollingHash: import("@aztec-labs/foundation/curves/bn254").Fr
}

export interface LightL1Snapshot {
  chain: L1Snapshot
  scanned: string
}

export interface LightL1 {
  readonly chain: L1Chain
  url: string
  fixture: RollupFixture
  newInboxMessages(): Promise<{ messages: InboxMessage[]; through: bigint }>
  inboxScanned(through: bigint): void
  hasUnscannedBlocks(): boolean
  readonly outbox: OutboxContract
  settleCheckpoint(
    checkpoint: bigint,
    archiveRoot: bigint,
    outHash: bigint,
    timestamp: number,
  ): Promise<void>
  warpTo(timestamp: number): Promise<void>
  snapshot(): LightL1Snapshot
  restore(snapshot: LightL1Snapshot): Promise<void>
  handle(body: string): Promise<string>
  rollup(index: number): LightL1
  close(): Promise<void>
}

let fixtureCache: AztecL1Fixture | undefined
const loadFixture = (): AztecL1Fixture =>
  (fixtureCache ??= JSON.parse(
    readFileSync(new URL("./fixtures/aztec-l1.json", import.meta.url), "utf8"),
  ))

export async function startLightL1(): Promise<LightL1> {
  const { snapshot, rollups } = loadFixture()
  let chain!: L1Chain
  let provider!: ReturnType<typeof createL1Provider>
  let client!: ReturnType<typeof createPublicClient>
  const views = rollups.map((fixture) => ({
    fixture,
    inbox: undefined as unknown as InboxContract,
    outbox: undefined as unknown as OutboxContract,
    scanned: 0n,
  }))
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
    client = createPublicClient({
      chain: foundry,
      transport: custom(provider),
      pollingInterval: 50,
    })
    for (const view of views) {
      view.inbox = new InboxContract(client as never, view.fixture.addresses.inboxAddress!)
      view.outbox = new OutboxContract(client as never, view.fixture.addresses.outboxAddress!)
      view.scanned = scannedTo
    }
  }
  const mineEmpty = async () => {
    const before = BigInt(chain.head.header.number)
    await chain.mineEmpty()
    for (const view of views)
      if (view.scanned === before) view.scanned = BigInt(chain.head.header.number)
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

  const viewOf = (index: number): LightL1 => {
    const view = views[index]
    if (!view) throw new Error(`The L1 fixture has no rollup ${index}`)
    const { fixture } = view
    return {
      get chain() {
        return chain
      },
      url,
      fixture,
      async newInboxMessages() {
        const head = BigInt(chain.head.header.number)
        if (head <= view.scanned) return { messages: [], through: view.scanned }
        const logs = await view.inbox.getMessageSentEvents(view.scanned + 1n, head)
        const messages = logs.map((log) => ({
          index: log.args.index,
          leaf: log.args.leaf,
          l1BlockNumber: log.l1BlockNumber,
          inboxRollingHash: log.args.inboxRollingHash,
        }))
        return { messages, through: head }
      },
      inboxScanned(through) {
        if (through > view.scanned) view.scanned = through
      },
      hasUnscannedBlocks: () => BigInt(chain.head.header.number) > view.scanned,
      get outbox() {
        return view.outbox
      },
      settleCheckpoint: (checkpoint, archiveRoot, outHash, timestamp) =>
        provider.exclusive(async () => {
          const word = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}` as const
          const rollup = fixture.addresses.rollupAddress! as `0x${string}`
          const stf = hexToBigInt(RollupContract.stfStorageSlot as `0x${string}`)
          const archiveSlot = hexToBigInt(
            keccak256(
              encodeAbiParameters(
                [{ type: "uint256" }, { type: "uint256" }],
                [checkpoint, stf + 1n],
              ),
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
          if (timestamp > Number(chain.head.header.timestamp))
            chain.setNextBlockTimestamp(timestamp)
          await mineEmpty()
        }),
      warpTo: (timestamp: number) =>
        provider.exclusive(async () => {
          if (Number(chain.head.header.timestamp) >= timestamp) return
          chain.setNextBlockTimestamp(timestamp)
          await mineEmpty()
        }),
      snapshot: () => ({ chain: chain.dump(), scanned: view.scanned.toString() }),
      async restore(next) {
        use(await L1Chain.load(next.chain), BigInt(next.scanned))
      },
      handle,
      rollup: viewOf,
      close: async () => void unroute(url),
    }
  }
  return viewOf(0)
}
