import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import { L1Actor, L1ToL2Message, L2Actor } from "@aztec-labs/stdlib/messaging"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { userRecordStateHash } from "@obsidion/l1-contracts/account_metadata_registry.js"
import { zeroHash, type Address, type Hex } from "viem"
import { expect, it } from "vitest"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../../src/services/migration/MetadataMigrationService.js"
import { nameOwnershipMessageContent } from "../../../src/services/name/registrationMessage.js"

const addr = (n: number): Address => `0x${n.toString(16).padStart(40, "0")}`
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`
const record = {
  l2Address: hash(1),
  rollupVersion: 7n,
  publicKey: { x: 1n, y: 2n },
  resolverOperator: addr(2),
}
const submitted = { plan: "unreadable saved executable", bootstrapTx: hash(3) }
const fpc = AztecAddress.fromNumberUnsafe(42)
const rail = {
  fpcArtifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
  fpcAddress: fpc,
  user: AztecAddress.fromNumberUnsafe(1),
  railId: 1,
}

function fixture(
  state: Hex = zeroHash,
  receipt: { status: TxStatus; executionResult?: TxExecutionResult } = { status: TxStatus.PENDING },
  chain: { uses?: number; spent?: boolean; message?: L1ToL2Message; held?: boolean } = {},
  source: Pick<MetadataMigrationSource, "remainingComplete"> = {
    remainingComplete: async () => true,
  },
) {
  const controller = addr(4)
  const registry = addr(5)
  return new MetadataMigrationService({
    source,
    bootstrap: { ...rail, railId: 0 },
    registered: rail,
    owner: addr(6),
    record,
    destination: {
      controller,
      metadataRegistry: registry,
      namePortal: addr(7),
      chainId: 1n,
      rollupVersion: 7n,
    },
    registrationKeyProof: () => ({ keyWitness: new Uint8Array(32) }),
    wallet: {
      node: {
        getTxReceipt: async () => receipt,
        getNodeInfo: async () => ({
          rollupVersion: 7,
          l1ContractAddresses: { inboxAddress: addr(8) },
        }),
        getL1Constants: async () => ({ l1StartBlock: 170n }),
        findLeavesIndexes: async () => [chain.spent ? 42n : undefined],
        getL1ToL2MessageIndex: async () => 2n,
        getBlockData: async () => ({
          header: { state: { l1ToL2MessageTree: { nextAvailableLeafIndex: 3 } } },
        }),
      },
      executeUtility: async ({ name }: { name: string }) => ({
        result: [new Fr(name === "has_subscription" ? Number(!!chain.held) : chain.uses ?? 0)],
        offchainEffects: [],
      }),
      pxe: { getSyncedBlockHeader: async () => ({ hash: () => hash(9) }) },
      getSnapshot: async (read: () => Promise<unknown>) => ({ value: await read() }),
    },
    client: {
      getChainId: async () => 1,
      getBlockNumber: async () => 190n,
      getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        const message = chain.message
        if (!message || fromBlock > 170n || toBlock < 170n) return []
        return [
          {
            blockNumber: 170n,
            blockHash: hash(10),
            args: {
              hash: message.hash().toString(),
              inboxRollingHash: zeroHash,
              message: {
                recipient: { actor: fpc.toString(), version: 7n },
                content: message.content.toString(),
                secretHash: message.secretHash.toString(),
                index: 2n,
              },
            },
          },
        ]
      },
      readContract: async ({
        functionName,
        address,
      }: {
        functionName: string
        address: Address
      }) => {
        switch (functionName) {
          case "registrationController":
            return controller
          case "accountMetadataRegistry":
            return registry
          case "nameOf":
            return hash(8)
          case "bootstrapOwner":
            return addr(9)
          case "metadataStateHash":
            expect(address).toBe(controller)
            return state
          default:
            throw new Error(`Unexpected contract read: ${functionName}`)
        }
      },
    },
  } as never)
}

it.each([
  [true, 1, "complete", true],
  [true, 1, "replan", true],
  [false, 1, "complete", false],
  [true, 0, "complete", false],
  [true, 1, "waiting", false],
  [true, 1, "unknown", false],
  [true, 1, "read-error", false],
] as const)(
  "after interruption, settles an empty frozen source only with current metadata=%s, uses=%s and journal=%s",
  async (current, uses, journal, complete) => {
    let settled = journal === "complete"
    const source: MetadataMigrationSource = {
      identity: "frozen-source",
      fundsOnly: true,
      state: async () => "empty",
      observeSubmitted: async () => {
        if (journal === "read-error") throw new Error("journal read unavailable")
        return journal
      },
      prepareRemaining: async () => {
        if (journal !== "replan") throw new Error("Unexpected batch preparation")
        settled = true
      },
      remainingComplete: async () => settled,
      recoverRemaining: () => {
        throw new Error("Unexpected funds send")
      },
    }
    const service = fixture(
      current ? userRecordStateHash(record) : zeroHash,
      undefined,
      { uses },
      source,
    )
    if (journal !== "complete" && journal !== "replan") {
      await expect(service.prepare()).rejects.toThrow(
        journal === "read-error" ? "journal read unavailable" : "unsettled batch",
      )
      return
    }
    const plan = await service.prepare()
    await expect(service.observe({ plan })).resolves.toMatchObject({ complete })
  },
)

it.each([submitted.plan, JSON.stringify({ binding: "retired controller" })])(
  "completes from today's controller and subscription without restoring plan %s",
  async (plan) => {
    const journal = { ...submitted, plan }
    await expect(
      fixture(userRecordStateHash(record), undefined, { uses: 2 }).observeSubmitted(journal),
    ).resolves.toEqual({
      kind: "complete",
    })
  },
)

it.each([
  [TxStatus.PENDING, undefined, false, "waiting"],
  [TxStatus.DROPPED, undefined, false, "unknown"],
  [TxStatus.CHECKPOINTED, TxExecutionResult.SUCCESS, true, "waiting"],
  [TxStatus.PROPOSED, TxExecutionResult.REVERTED, false, "waiting"],
  [TxStatus.FINALIZED, TxExecutionResult.REVERTED, false, "replan"],
  [TxStatus.FINALIZED, TxExecutionResult.REVERTED, true, "unknown"],
] as const)(
  "keeps a %s/%s setup with spent=%s in %s",
  async (status, executionResult, spent, kind) => {
    const service = fixture(zeroHash, { status, executionResult }, { spent })
    await expect(service.observeSubmitted(submitted)).resolves.toEqual({ kind })
  },
)

it("can replan a definitively reverted setup with executable recurring sponsorship", async () => {
  const reverted = { status: TxStatus.FINALIZED, executionResult: TxExecutionResult.REVERTED }
  await expect(
    fixture(zeroHash, reverted, { uses: 2, spent: true }).observeSubmitted(submitted),
  ).resolves.toEqual({
    kind: "replan",
  })
})

it("continues a landed setup from an attestation since rollup genesis, not from the old plan", async () => {
  const chain = {
    message: new L1ToL2Message(
      new L1Actor(EthAddress.fromString(addr(7)), 1),
      new L2Actor(fpc, 7),
      nameOwnershipMessageContent(
        EthAddress.fromString(addr(9)),
        Buffer.from(hash(8).slice(2), "hex"),
      ),
      await computeSecretHash(Fr.ZERO),
      new Fr(2),
    ),
    spent: false,
    held: false,
  }
  const service = fixture(userRecordStateHash(record), undefined, chain)
  await expect(service.observeSubmitted(submitted)).resolves.toEqual({ kind: "subscribe" })
  // Another device subscribed after observation. The send must not spend another subscription.
  chain.spent = true
  chain.held = true
  await expect(service.subscribeSubmitted(async () => {})).resolves.toBeUndefined()
})

it("does not replace an ambiguously dropped subscription or complete a missing refund journal", async () => {
  const chain = { uses: 0 }
  const service = fixture(userRecordStateHash(record), { status: TxStatus.DROPPED }, chain)
  await expect(
    service.observeSubmitted({ ...submitted, subscriptionTx: hash(9) }),
  ).resolves.toEqual({
    kind: "unknown",
  })
  chain.uses = 1
  await expect(service.observeSubmitted({ fundsSent: true })).resolves.toEqual({ kind: "unknown" })
})
