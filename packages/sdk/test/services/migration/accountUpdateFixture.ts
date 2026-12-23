/**
 * An account whose record must be written, over the rail fixture's fakes of the wallet, the node
 * and L1. A test runs the real service, and reads the transactions it sent and what L1 holds.
 */
import { vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EntryPointAbi } from "@obsidion/l1-contracts/artifacts.js"
import { CANONICAL_ENTRY_POINT_V08 } from "@obsidion/l1-contracts/entrypoint.js"
import type { UserRecordArg } from "@obsidion/l1-contracts/account_metadata_registry.js"
import type { WebAuthnAuthArg } from "@obsidion/l1-contracts/account.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  encodeAbiParameters,
  encodeEventTopics,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem"
import {
  checkRecordUpdate,
  MIGRATION_RELAY_EXPIRY_MARGIN_MS,
  restoreRecordUpdate,
  type MetadataDestination,
} from "../../../src/services/migration/metadataMigration.js"
import {
  MetadataMigrationService,
  type AccountUpdateRelay,
  type MetadataMigrationSource,
  type SaveAccountUpdate,
} from "../../../src/services/migration/MetadataMigrationService.js"
import {
  CHECKPOINTED,
  DEADLINE,
  GATE,
  migrationRailFixture,
  USER,
  type RelayedFunction,
} from "./migrationRailFixture.js"

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address
const field = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex

/** The account's L1 account, which owns its name and its record. */
export const ACCOUNT = addr(11)
/** The profile's attestation recipient. */
export const RECIPIENT = AztecAddress.fromBigIntUnsafe(14n)
export const MIGRATION_RAIL = 3
export const REGISTERED_RAIL = 2
/** The last instant at which a request sent at the fixture's start counts as live. */
export const LIVE_UNTIL = DEADLINE * 1000 + MIGRATION_RELAY_EXPIRY_MARGIN_MS
/** The first L1 second at which that request counts as ended. */
export const ENDED_AT = LIVE_UNTIL + 1000
/** The EntryPoint call that runs an account's record update, as both rails relay it. */
export const HANDLE_OPS: RelayedFunction = {
  to: CANONICAL_ENTRY_POINT_V08,
  selector: Number(
    toFunctionSelector(EntryPointAbi.find((f) => f.type === "function" && f.name === "handleOps")!),
  ),
  cap: RELAY_GAS_LIMITS.RECORD_UPDATE_CAP,
}

const passkey = { qx: field(31), qy: field(32) }
const assertion: WebAuthnAuthArg = {
  r: field(41),
  s: field(42),
  challengeIndex: 23n,
  typeIndex: 1n,
  authenticatorData: "0x05",
  clientDataJSON: '{"type":"webauthn.get"}',
}
/** The run of the wallet's own deployment: it holds no funds to move. */
const NO_SOURCE = {
  identity: "no-source-deployment",
  state: async () => "empty",
  remainingComplete: async () => true,
} as unknown as MetadataMigrationSource

/** The account's runs on `rail`: by default one whose two rails relay only `handleOps`. */
export async function accountUpdateFixture({
  rail,
}: { rail?: Awaited<ReturnType<typeof migrationRailFixture>> } = {}) {
  const shared = rail ?? (await migrationRailFixture([HANDLE_OPS], { railId: MIGRATION_RAIL }))
  const registered = await shared.railOf(REGISTERED_RAIL, [HANDLE_OPS])
  const destination: MetadataDestination = {
    chainId: 31337n,
    rollupVersion: 5n,
    nameRegistry: addr(1),
    metadataRegistry: addr(2),
    controller: addr(3),
    generation: { addPasskeySIPAFactory: addr(4) },
    forwardingTable: addr(20),
    portal: addr(5),
    namePortal: addr(7),
    token: addr(17),
  }
  /** The record the upgrade writes. */
  const record: UserRecordArg = {
    l2Address: USER.toString(),
    rollupVersion: 5n,
    publicKey: { x: 21n, y: 22n },
    resolverOperator: addr(13),
  }
  const l1 = {
    /** The account's record state on the registry. */
    hash: zeroHash as Hex,
    nonce: 3n,
    /** The logs of the L1 transaction that ran the account's user operation, if one did. */
    execution: undefined as unknown[] | undefined,
  }
  const reads: Record<string, () => unknown> = {
    NAME_REGISTRY: () => destination.nameRegistry,
    accountMetadataRegistry: () => destination.metadataRegistry,
    registrationController: () => destination.controller,
    nameOf: () => field(9),
    metadataStateHash: () => l1.hash,
    getAuthKeys: () => [{ key: passkey, metadata: "0x" }],
    getNonce: () => l1.nonce,
  }
  const client = {
    ...shared.client,
    chain: { id: 31337 },
    getChainId: async () => 31337,
    readContract: async (args: { functionName: string }) =>
      reads[args.functionName]?.() ?? shared.client.readContract(args),
    getContractEvents: async () => (l1.execution ? [{ transactionHash: field(77) }] : []),
    getTransactionReceipt: async () => ({ logs: l1.execution }),
  }
  const sign = vi.fn(async (): Promise<WebAuthnAuthArg> => assertion)
  /**
   * A run's service as a tab builds it, over the deployment and the record as they are now: the
   * run that updates the record, or with `recoveryOnly` one that moves `source`'s funds beside it.
   */
  const make = ({
    source = NO_SOURCE,
    recoveryOnly = false,
  }: { source?: MetadataMigrationSource; recoveryOnly?: boolean } = {}) =>
    new MetadataMigrationService({
      wallet: {
        ...shared.wallet,
        node: { ...shared.wallet.node, getNodeInfo: async () => ({ rollupVersion: 5 }) },
      },
      client,
      destination,
      owner: ACCOUNT,
      record,
      source,
      ...(recoveryOnly ? { recoveryOnly: true } : {}),
      migration: shared.rail,
      registered,
      migrationGate: async () => GATE,
      namePortalRecipient: RECIPIENT,
      recordPasskey: passkey,
      signRecordUpdate: sign,
    } as never)
  const service = make()
  const saved: { hash: string; recordNonce: bigint; relay: AccountUpdateRelay }[] = []
  const save: SaveAccountUpdate = async (hash, sent) => void saved.push({ hash, ...sent })
  /** Prepares the run and sends its account update, which lands on L2. */
  const sendUpdate = async () => {
    const plan = await service.prepare()
    await service.broadcast(plan, save)
    shared.chain.receipts.set(saved[0]!.hash, CHECKPOINTED)
    return { plan, bootstrapTx: saved[0]!.hash, updateRelay: saved[0]!.relay }
  }
  const context = () => ({
    client: client as never,
    destination,
    owner: ACCOUNT,
    record,
    namePortalRecipient: RECIPIENT,
  })
  /** The plan's signed update, from the plan or from the request a run saved for it. */
  const restored = (recordUpdate: string) => restoreRecordUpdate(recordUpdate, context())
  /** The `handleOps` call of the signed update `recordUpdate`. */
  const handleOps = async (recordUpdate: string) =>
    (await checkRecordUpdate(client as never, destination, await restored(recordUpdate))).call
  /** The EntryPoint's report that the signed update's user operation ran, and how its call did. */
  const ran = async (recordUpdate: string, success: boolean) => {
    const { update } = await restored(recordUpdate)
    l1.nonce = update.userOp.nonce + 1n
    l1.execution = [
      {
        address: CANONICAL_ENTRY_POINT_V08,
        topics: encodeEventTopics({
          abi: EntryPointAbi,
          eventName: "UserOperationEvent",
          args: { userOpHash: update.userOpHash, sender: ACCOUNT, paymaster: zeroAddress },
        }),
        data: encodeAbiParameters(
          [{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }],
          [update.userOp.nonce, success, 0n, 0n],
        ),
        blockHash: field(78),
        transactionHash: field(77),
        logIndex: 0,
        removed: false,
      },
    ]
  }
  return {
    ...shared,
    registered,
    destination,
    record,
    service,
    make,
    l1,
    sign,
    saved,
    save,
    sendUpdate,
    handleOps,
    ran,
  }
}
