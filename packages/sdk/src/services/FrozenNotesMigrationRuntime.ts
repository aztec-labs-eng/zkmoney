import type { AztecNode } from "@aztec/aztec.js/node"
import type { Contract } from "@aztec/aztec.js/contracts"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { ViemClient } from "@aztec/ethereum/types"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { buildRefundFrozenNotesPortalCalldata } from "@oxide/oxide-client/atlatl/process_refund_requests.js"
import { getRefundableFrozenNotes } from "@oxide/oxide-client/frozen_notes.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { computeNoteNullifier } from "@oxide/oxide-lib/hash.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { MAX_FROZEN_NOTES_PER_REFUND } from "@oxide/oxide-lib/oxide_constants.gen.js"
import { RefundCircuit } from "@oxide/refund-proof/frozen_notes_refund/artifact.js"
import { buildPlainExecutorCall } from "@oxide/oxide-lib/plain_withdrawal.js"
import {
  deriveRefundOwnerAddress,
  type RefundOwner,
} from "@oxide/oxide-lib/refund_authorization.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import { keccak256, toHex, type Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import type { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import { WebAuthnAlphaAuthProvider } from "../obsidion/alpha/auth/WebAuthnAlphaAuthProvider.js"
import {
  FrozenMetadataMigrationSource,
  type FrozenMigrationRuntime,
} from "./FrozenMetadataMigrationSource.js"
import type { LiveMetadataMigrationSourceOptions } from "./LiveMetadataMigrationSource.js"
import { TokenService } from "./TokenService.js"

interface Options {
  node: AztecNode
  token: Contract
  portal: OxidePortalContract
  rollup: Address
  rollupVersion: bigint
  owner: RefundOwner
  resolveSpendMetadata: SpendMetadataResolver
  teeSigner: TeeSigner
  /** The source deployment's plain withdrawal executor; it pays the tip and forwards the rest. */
  executor: EthAddress
  withdrawalSubsidy?: EthAddress
  /** Paid the relayer tip: the destination's operation executor, which forwards it to the relayer. */
  tipRecipient: EthAddress
}

/** The alpha account's passkey as the owner a frozen refund authorizes with. */
export async function passkeyRefundOwner(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
): Promise<RefundOwner> {
  const auth = account.getAuthProvider()
  if (!(auth instanceof WebAuthnAlphaAuthProvider))
    throw new Error("A frozen refund is authorized with the account's passkey")
  const address = account.getAddress()
  const instance = await wallet.pxe.getContractInstance(address)
  if (!instance) throw new Error("The account instance is not registered in this PXE")
  const [x, y] = await auth.getPubkeys()
  const owner: RefundOwner = {
    address,
    publicKeys: instance.publicKeys,
    instance: {
      contractClassId: instance.originalContractClassId,
      salt: instance.salt,
      initializationHash: instance.initializationHash,
      deployer: instance.deployer,
    },
    authorizer: {
      kind: "passkey",
      signer: {
        publicKey: { x, y },
        sign: async (message) => {
          const signed = await auth.signChallenge(message.toBuffer())
          return {
            authenticatorData: Buffer.from(signed.authenticatorData),
            clientDataJSON: Buffer.from(signed.clientDataJSON),
            signature: Buffer.from(signed.signature),
          }
        },
      },
    },
  }
  if (!(await deriveRefundOwnerAddress(owner)).equals(address))
    throw new Error("The account's passkey does not derive its address")
  return owner
}

/** The owner's frozen notes that are still refundable, keyed by refund nullifier. */
export async function readRefundableFrozenNotes(o: {
  portal: OxidePortalContract
  token: Contract
  node: AztecNode
  owner: AztecAddress
  resolveSpendMetadata: SpendMetadataResolver
}) {
  const notes = await getRefundableFrozenNotes(
    o.portal,
    o.token,
    o.node,
    o.owner,
    o.resolveSpendMetadata,
  )
  return Promise.all(
    notes.map(async (note) => ({
      note,
      id: (
        await computeNoteNullifier(
          note.provenNoteHash,
          o.token.address,
          (
            await o.resolveSpendMetadata(note)
          ).masterNullifierHidingKey,
        )
      ).toString(),
    })),
  )
}

/**
 * What the account can still refund from a frozen source portal, or `undefined` while it is live. A refund pays
 * on L1 and leaves the L2 notes in place, so the token balance overstates a frozen source.
 */
export async function frozenNotesBalance(o: {
  client: unknown
  wallet: ObsidionWallet
  account: ObsidionAccount
  tuple: OxideEnvTuple
}): Promise<bigint | undefined> {
  const portal = new OxidePortalContract(o.client as ViemClient, o.tuple.portal as Address)
  if (!(await portal.isFrozen())) return undefined
  const tokenService = await TokenService.create(
    o.wallet,
    o.account,
    AztecAddress.fromStringUnsafe(o.tuple.l2Token),
  )
  const notes = await readRefundableFrozenNotes({
    portal,
    token: await tokenService.getTokenContract(),
    node: o.wallet.node,
    owner: o.account.getAddress(),
    resolveSpendMetadata: await o.account.makeSpendMetadataResolver(),
  })
  return notes.reduce((sum, { note }) => sum + note.amount.toBigInt(), 0n)
}

/** Current-generation refund adapter. Older source generations must run their own SDK realm. */
export class FrozenNotesMigrationRuntime implements FrozenMigrationRuntime {
  readonly identity: string

  constructor(private readonly o: Options) {
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          generation: "aztec-5.2.0",
          portal: o.portal.address.toString(),
          rollup: o.rollup,
          version: String(o.rollupVersion),
          token: o.token.address.toString(),
          owner: o.owner.address.toString(),
          executor: o.executor.toString(),
        }),
      ),
    )
  }

  async validate(destinationAsset: Address): Promise<void> {
    const o = this.o
    if (typeof RefundCircuit.bytecode !== "string")
      throw new Error(
        "The frozen-notes refund circuit is a build stub: run `pnpm --filter @obsidion/oxide-build build:refund-circuits`",
      )
    const [info, token, rollup, version, asset, frozen] = await Promise.all([
      o.node.getNodeInfo(),
      o.portal.getL2Portal(),
      o.portal.getRollup(),
      o.portal.getRollupVersion(),
      o.portal.getUnderlying(),
      o.portal.isFrozen(),
    ])
    if (
      info.nodeVersion.replace(/^v/, "") !== "5.2.0" ||
      !frozen ||
      !token.equals(o.token.address) ||
      rollup.toString().toLowerCase() !== o.rollup.toLowerCase() ||
      !rollup.equals(info.l1ContractAddresses.rollupAddress) ||
      version !== o.rollupVersion ||
      BigInt(info.rollupVersion) !== version ||
      asset.toString().toLowerCase() !== destinationAsset.toLowerCase()
    ) {
      throw new Error(
        "Frozen source does not match its pinned proof generation or destination funding asset",
      )
    }
  }

  private notes() {
    return readRefundableFrozenNotes({ ...this.o, owner: this.o.owner.address })
  }

  async candidates() {
    return {
      maxBatchSize: MAX_FROZEN_NOTES_PER_REFUND,
      notes: (await this.notes()).map(({ id, note }) => ({
        id,
        amount: String(note.amount.toBigInt()),
      })),
    }
  }

  async build(selection: string[], recipient: Address, relayerTip: bigint) {
    const o = this.o
    if (
      !selection.length ||
      selection.length > MAX_FROZEN_NOTES_PER_REFUND ||
      new Set(selection).size !== selection.length
    ) {
      throw new Error("Invalid frozen refund selection")
    }
    const candidates = await this.notes()
    const available = new Map<string, (typeof candidates)[number]["note"]>(
      candidates.map(({ id, note }) => [id, note]),
    )
    const notes = selection.map((id) => {
      const note = available.get(id)
      if (!note) throw new Error("A selected frozen note is no longer refundable")
      return note
    })
    const amount = notes.reduce((sum, note) => sum + note.amount.toBigInt(), 0n)
    if (relayerTip < 0n || amount <= relayerTip)
      throw new Error("Frozen refund cannot cover its relayer tip")
    const calldata = await buildRefundFrozenNotesPortalCalldata(
      { portal: o.portal, chain: o.node, signer: o.teeSigner, l2Token: o.token.address },
      {
        executorCall: buildPlainExecutorCall({
          executor: o.executor,
          recipient: EthAddress.fromString(recipient),
          relayerTip,
          tipRecipient: o.tipRecipient,
          withdrawalSubsidy: o.withdrawalSubsidy,
        }),
        notesToRefund: notes,
        owner: o.owner,
        resolveSpendMetadata: o.resolveSpendMetadata,
      },
    )
    return {
      amount,
      operation: {
        target: o.portal.address,
        payoutToken: await o.portal.getUnderlying(),
        calldata: Buffer.from(calldata.slice(2), "hex"),
        condition: L1OperationCondition.immediate(),
      },
    }
  }

  async refunded(selection: string[]): Promise<boolean> {
    return (
      selection.length > 0 &&
      (
        await Promise.all(
          selection.map((id) => this.o.portal.isRefundNullifierSpent(Fr.fromString(id))),
        )
      ).every(Boolean)
    )
  }
}

/** Select from actual portal state; never freezes a live source to reuse the refund path. */
export async function createLocalMetadataMigrationSource(
  options: LiveMetadataMigrationSourceOptions & {
    teeSigner: TeeSigner
    /** The account on the source's rollup; on one rollup it is the destination's. */
    sourceChain?: { wallet: ObsidionWallet; account: ObsidionAccount }
  },
) {
  const client = options.client as unknown as ViemClient
  const tuple = options.source.tuple
  const portal = new OxidePortalContract(client, tuple.portal as Address)
  if (!(await portal.isFrozen())) {
    const { LiveMetadataMigrationSource } = await import("./LiveMetadataMigrationSource.js")
    return new LiveMetadataMigrationSource(options)
  }
  if (!tuple.plainWithdrawalExecutor) throw new Error("The frozen source has no withdrawal executor")
  const chain = options.sourceChain ?? { wallet: options.wallet, account: options.account }
  const info = await chain.wallet.node.getNodeInfo()
  const destination = new OxidePortalContract(client, options.destination.portal)
  return new FrozenMetadataMigrationSource({
    ...options,
    destinationAsset: (await destination.getUnderlying()).toString() as Address,
    runtime: new FrozenNotesMigrationRuntime({
      node: chain.wallet.node,
      token: await options.source.tokenService.getTokenContract(),
      portal,
      rollup: info.l1ContractAddresses.rollupAddress.toString() as Address,
      rollupVersion: BigInt(info.rollupVersion),
      owner: await passkeyRefundOwner(chain.wallet, chain.account),
      resolveSpendMetadata: await chain.account.makeSpendMetadataResolver(),
      teeSigner: options.teeSigner,
      executor: EthAddress.fromString(tuple.plainWithdrawalExecutor),
      withdrawalSubsidy: tuple.withdrawalSubsidy
        ? EthAddress.fromString(tuple.withdrawalSubsidy)
        : undefined,
      tipRecipient: EthAddress.fromString(options.destination.operationExecutor),
    }),
  })
}
