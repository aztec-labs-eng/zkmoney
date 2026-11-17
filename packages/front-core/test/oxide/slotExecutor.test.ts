/**
 * The broadcast of the account's own deposit address is sponsored: it sends with no signature from
 * the user. It waits while the wallet is locked, while a backup passkey moves the balance whose note
 * pays for it, and until the registered rail admits the account.
 */
// @vitest-environment node
import { describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getAddress, type Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  BroadcasterContract,
  buildClaimFpcPolicy,
  buildDepositIntent,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  getHardcodedArtifact,
  KIND_BY_ANY,
  OxideTokenContract,
} from "@obsidion/sdk"
import {
  BROADCAST_WAIT_MS,
  BroadcastDeferred,
  type BroadcastJobOf,
} from "../../src/engine/sipaBroadcasts"
import type { SipaDeposit } from "../../src/engine/sipaDeposits"
import { fixed } from "../../src/engine/service"
import { memoryStore } from "../../src/engine/store"
import { RegistrationPendingError } from "../../src/oxide/registrationGate"
import type { SipaKeys } from "../../src/oxide/sipaRail"
import { slotBroadcastExecutor, type SlotExecutorDeps } from "../../src/oxide/slotExecutor"

const NOW = 1_000_000
const SIPA = getAddress(`0x${"ab".repeat(20)}`)
const FACTORY = getAddress(`0x${"22".repeat(20)}`)
const IMPL = getAddress(`0x${"11".repeat(20)}`)
const RECOVERY = getAddress(`0x${"55".repeat(20)}`)
const COMMITMENT = `0x${"44".repeat(32)}` as Hex
const INTENT = buildDepositIntent({ implementation: IMPL, recipientCommitment: COMMITMENT })
const USER = AztecAddress.fromStringUnsafe(`0x${"0e".repeat(32)}`)
const FPC = AztecAddress.fromStringUnsafe(`0x${"0f".repeat(32)}`)
const TX_HASH = `0x${"7a".repeat(32)}`

const TUPLE = {
  sipaFactory: FACTORY,
  l2Token: `0x${"0c".repeat(32)}`,
  l2Broadcaster: `0x${"0b".repeat(32)}`,
  token: getAddress(`0x${"d4".repeat(20)}`),
  portal: getAddress(`0x${"a0".repeat(20)}`),
  depositSubsidy: getAddress(`0x${"5b".repeat(20)}`),
  operationExecutor: getAddress(`0x${"e0".repeat(20)}`),
} as unknown as OxideEnvTuple

/** An address shown before its key changed: it publishes from what its record holds. */
const RECORD = {
  sipaAddress: SIPA,
  recipientL2Address: USER.toString(),
  messageSecret: `0x${"03".repeat(32)}`,
  recipientHash: COMMITMENT,
  origin: {
    protocol: "legacy-eoa",
    sipaFactory: FACTORY,
    implementation: IMPL,
    intentHash: INTENT.intentHash,
    rollupVersion: "7",
    resweepable: true,
    recoveryAddress: RECOVERY,
  },
} as unknown as SipaDeposit

const JOB = {
  address: SIPA.toLowerCase(),
  kind: "deposit",
  source: { type: "slot" },
} as BroadcastJobOf<"slot">

/** A wallet whose user is away: it sends a tx only when nobody has to sign it. */
function unattendedWallet() {
  const sent: string[] = []
  const wallet = {
    async sendTx(_payload: unknown, opts: { from: unknown }) {
      if (opts.from !== NO_FROM) throw new Error("the user is away and cannot sign")
      sent.push(TX_HASH)
      return { receipt: { txHash: { toString: () => TX_HASH } } }
    },
  }
  return { wallet: wallet as never, sent }
}

const account = { getAddress: () => USER } as unknown as SipaKeys["account"]
const KEYS = { account, recipient: USER } as SipaKeys

async function harness(over: Partial<SlotExecutorDeps> = {}) {
  const { wallet, sent } = unattendedWallet()
  const [tokenArtifact, broadcasterArtifact, fpcArtifact] = await Promise.all([
    getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
    getBroadcasterArtifact(),
    getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
  ])
  const policy = await buildClaimFpcPolicy([
    { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
  ])
  const broadcaster = BroadcasterContract.at(
    AztecAddress.fromStringUnsafe(TUPLE.l2Broadcaster!),
    broadcasterArtifact,
    wallet,
  )
  const owed: string[] = []
  const subscribed: string[] = []
  // The factory predicts the record's address, and the address already has code.
  const client = { readContract: async () => SIPA, getCode: async () => "0x60" as Hex }
  const deps: SlotExecutorDeps = {
    wallet,
    page: {
      config: { l1ChainId: 31337, network: "sandbox" },
      chain: { oxideTuple: { read: async () => TUPLE } },
      client: () => client,
    } as unknown as SlotExecutorDeps["page"],
    sipaDeposits: { get: async (address) => (address === JOB.address ? RECORD : undefined) },
    sipaKeys: fixed("sipaKeys", KEYS),
    sipaDiscovery: () => fixed("sipaDiscovery", { broadcaster }),
    backupRotations: null,
    contractService: fixed("contractService", {} as never),
    sponsor: async () => ({ fpcAddress: FPC, fpcArtifact, railId: 1, policy } as never),
    oxideToken: async (_contracts, l2Token) =>
      OxideTokenContract.at(AztecAddress.fromStringUnsafe(l2Token), tokenArtifact, wallet),
    subscriptionChecks: { landed: (key) => void subscribed.push(key) },
    oweFpcRefuel: (fpc) => void owed.push(fpc.address.toString()),
    now: () => NOW,
    ...over,
  }
  return { executor: slotBroadcastExecutor(deps), sent, owed, subscribed }
}

const attempt = { onTxHash: async () => {} }

describe("slotBroadcastExecutor", () => {
  it("publishes an address with no signature from the user, and owes its sponsor a refuel", async () => {
    const { executor, sent, owed } = await harness()

    expect(await executor.send(JOB, attempt)).toBe(TX_HASH)
    expect(sent).toEqual([TX_HASH])
    expect(owed).toEqual([FPC.toString()])
  })

  const locked = { ...fixed("sipaKeys", KEYS), get: () => ({ status: "pending" as const }) }
  const moving = memoryStore({
    records: [{ phase: "moved", plan: { address: USER.toString() } }],
    loaded: true,
    failed: false,
  }).readonly
  it.each([
    ["the wallet is locked", "unlock", { sipaKeys: locked }],
    ["a backup passkey moves the balance", "balanceMove", { backupRotations: { view: moving } }],
    [
      "the registered rail has not admitted the account",
      "registration",
      {
        sponsor: async () => {
          throw new RegistrationPendingError({ pending: "message" })
        },
      },
    ],
  ] as const)("waits while %s, and sends nothing", async (_, wait, over) => {
    const { executor, sent } = await harness(over as Partial<SlotExecutorDeps>)

    const deferred = await executor.send(JOB, attempt).catch((err: unknown) => err)
    expect(deferred).toBeInstanceOf(BroadcastDeferred)
    expect(deferred).toMatchObject({ wait, until: NOW + BROADCAST_WAIT_MS })
    expect(sent).toEqual([])
  })

  it.each([
    ["an address with no record", { ...JOB, address: "0x01" }],
    ["a pool fill of a previous deployment", { ...JOB, kind: "pool" }],
  ] as const)("has nothing to publish for %s", async (_, job) => {
    const { executor, sent } = await harness()

    await expect(executor.send(job as BroadcastJobOf<"slot">, attempt)).rejects.toMatchObject(
      new WalletError("deposit.addressRetired"),
    )
    expect(sent).toEqual([])
  })
})
