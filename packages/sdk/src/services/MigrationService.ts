/**
 * User-perspective v4→v5 migration steps (phase 2, exit-and-reclaim): freeze-aware exit of
 * OxideToken notes from a demoted rollup's portal to L1, and the deposit→claim that brings
 * the recovered ERC20 balance onto the new rollup.
 *
 * Source-compatible with BOTH trees — this tree and the v4 (alpha) worktree the migration
 * runner copies it into. Types are this tree's (refund-era oxide); the alpha-pinned oxide's
 * older escape-door API is reached by runtime feature detection, so the exit methods work
 * unchanged when executed in the v4 subprocess.
 */
import type { AztecAddress, CompleteAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr, type GrumpkinScalar } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { type ArchiveRef, resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import * as frozenDepositApi from "@oxide/oxide-client/frozen_deposit.js"
import * as frozenNotesApi from "@oxide/oxide-client/frozen_notes.js"
import * as unprocessedDepositApi from "@oxide/oxide-client/unprocessed_deposit.js"
import { deposit as l1Deposit } from "@oxide/oxide-client/l1_operations.js"
import type {
  NullificationEffectData,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import type {
  ExitBundleRequest,
  ExitBundleResult,
  FrozenNotesEnumeration,
  GenerationStack,
} from "@obsidion/core/types"
import { createPublicClient, createWalletClient, encodeFunctionData, getContract, http } from "viem"
import type { Address, Chain, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { DepositExitError } from "./DepositExitError.js"

const RECLAIM_MESSAGE_WAIT_MS = 300_000

const erc20ApproveAbi = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const

// Era-pinned `Pool.processWithdrawals` for the FROZEN generation's pool. The exit path submits to
// the pool the frozen portal's `POOL()` points at, whose deployed bytecode permanently speaks the
// 4-arg floors-era selector — the vendored `PoolAbi` tracks the current cut (3-arg, no floors) and
// must not be used here.
const FROZEN_POOL_PROCESS_WITHDRAWALS_ABI = [
  {
    type: "function",
    name: "processWithdrawals",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_portal", type: "address" },
      { name: "_subsidyManager", type: "address" },
      {
        name: "_withdrawals",
        type: "tuple[]",
        components: [
          { name: "processData", type: "bytes" },
          {
            name: "subsidyContext",
            type: "tuple",
            components: [
              { name: "operationSelector", type: "bytes4" },
              { name: "epochNumber", type: "uint256" },
              { name: "messageLeafIndex", type: "uint256" },
              { name: "pathLength", type: "uint256" },
              { name: "tip", type: "uint256" },
              { name: "policyData", type: "bytes" },
            ],
          },
        ],
      },
      {
        name: "_floors",
        type: "tuple",
        components: [
          { name: "perOp", type: "uint256" },
          { name: "batch", type: "uint256" },
        ],
      },
    ],
    outputs: [],
  },
] as const

type PortalWriteOptions = { waitForReceipt?: boolean }

type FrozenNotesPortal = {
  getFreezeArchive(): Promise<Fr>
  freeze(options?: PortalWriteOptions): Promise<unknown>
  refundFrozenDeposit?(
    recipient: EthAddress,
    amount: bigint,
    processorTip: bigint,
    siloedNullifier: Fr,
    proof: Buffer,
    teeSignature: { toString(): string },
    options?: PortalWriteOptions,
  ): Promise<unknown>
  refundUnprocessedDeposit?(
    recipient: EthAddress,
    amount: bigint,
    processorTip: bigint,
    siloedNullifier: Fr,
    messageHash: Fr,
    messageLeafIndex: bigint,
    inboxSiblingPath: Fr[],
    proof: Buffer,
    teeSignature: { toString(): string },
    options?: PortalWriteOptions,
  ): Promise<unknown>
  deposit?(recipientHash: Fr, amount: bigint, options?: PortalWriteOptions): Promise<unknown>
}

type PortalCtor = new (client: unknown, address: string) => FrozenNotesPortal

async function loadPortalCtor(): Promise<PortalCtor> {
  const mod = (await import("@oxide/l1-contracts")) as {
    OxidePortalContract?: PortalCtor
    TEEPortalContract?: PortalCtor
  }
  const ctor = mod.OxidePortalContract ?? mod.TEEPortalContract
  if (!ctor) {
    throw new Error("MigrationService: @oxide/l1-contracts exposes no portal wrapper")
  }
  return ctor
}

/** OxideToken bound to the acting wallet (structural — any generated contract class fits). */
type TokenContract = { address: AztecAddress; methods: Record<string, (...args: any[]) => any> }

/**
 * Calldata material from a proof build, sufficient for any submitter (this tree's portal
 * wrapper, or a cross-era host with a raw ABI fragment). `finalization.signature` stringifies
 * to the hex the portal's ECDSA recover expects.
 */
export interface ExitProofOutput {
  amount: bigint
  proof: Buffer
  finalization: { nullifiers: Fr[]; signature: { toString(): string } }
}

/**
 * Per-deposit proof inputs shared by every deposit-refund flavor. Caller policy (recipient, token,
 * key material) is injected here; the frozen and unprocessed variants extend it with their extra
 * witness (`messageKey` and/or `inboxSiblingPath`).
 */
export interface DepositRefundInputs {
  l1Recipient: EthAddress
  /** The deposit's escrowed amount — the sweep's NET amount, not the gross funding amount. */
  amount: bigint
  sharedSecretSalt: Fr
  l2Recipient: AztecAddress
  l2RecipientAddressPreimage: CompleteAddress
  l2RecipientMasterFallbackSecretKey: GrumpkinScalar
  l2RecipientMasterNullifierHidingKey: GrumpkinScalar
  messageLeafIndex: bigint
  advanceChain?: () => Promise<void>
}

/** Per-deposit inputs for the frozen→unprocessed fallback (superset of both flavors' builds). */
export type DepositExitFallbackArgs = DepositRefundInputs & {
  messageKey: Fr
  inboxSiblingPath: Fr[]
}

/**
 * Inputs shared by every frozen-NOTE exit flavor. `advanceChain` (optional) produces L2 blocks —
 * the freeze archive resolves only once the node has the checkpoint block AND its successor, which
 * a quiet chain may not have produced yet.
 */
export interface NotesExitInputs {
  l1Recipient: EthAddress
  notes: NullificationEffectData[]
  advanceChain?: () => Promise<void>
}

/** v4-side context — everything the exit leg needs beyond node + token. */
interface ExitContext {
  portal: FrozenNotesPortal
  teeSigner: TeeSigner
  /** L2 account whose notes are being exited. */
  owner: AztecAddress
  resolveSpendMetadata: SpendMetadataResolver
}

export class MigrationService {
  constructor(
    private readonly params: {
      node: AztecNode
      token: TokenContract
      /** Required for the exit methods; omit on the reclaim-only (new-rollup) side. */
      exit?: ExitContext
    },
  ) {}

  private get exit(): ExitContext {
    if (!this.params.exit) {
      throw new Error("MigrationService: exit context (portal/teeSigner/owner) not provided")
    }
    return this.params.exit
  }

  /**
   * Freeze the portal if it isn't already (idempotent). Owner path when the portal's L1 client
   * is the owner; permissionless once the rollup is demoted. Returns the freeze archive root.
   */
  async ensurePortalFrozen(): Promise<Fr> {
    const { portal } = this.exit
    try {
      const root = await portal.getFreezeArchive()
      if (!root.equals(Fr.ZERO)) return root
    } catch {
      // fall through to freeze
    }
    await portal.freeze({ waitForReceipt: true })
    return await portal.getFreezeArchive()
  }

  /**
   * Enumerate the owner's OxideToken notes still exitable through the frozen portal
   * (unspent on L2 and not already drained on L1) and their total amount.
   */
  async getExitableNotes(): Promise<{ notes: NullificationEffectData[]; amount: bigint }> {
    const { portal, owner, resolveSpendMetadata } = this.exit
    const { node, token } = this.params
    const api = frozenNotesApi as any

    let notes: NullificationEffectData[]
    if (api.getRefundableFrozenNotes) {
      // Judges candidates against the portal's freeze archive (the caller has already frozen it),
      // so it needs the node to check archive membership and pre-freeze spentness.
      notes = await api.getRefundableFrozenNotes(portal, token, node, owner, resolveSpendMetadata)
    } else {
      // Alpha-pinned oxide: candidates include notes already withdrawn on L1; filter them out.
      const candidates: NullificationEffectData[] = await api.getFrozenNotesEscapeDoorCandidates(
        token,
        owner,
      )
      const withdrawn = await Promise.all(
        candidates.map((note) =>
          api.isFrozenNoteWithdrawn(portal, {
            contract: token.address,
            note,
            resolveSpendMetadata,
          }),
        ),
      )
      notes = candidates.filter((_, i) => !withdrawn[i])
    }

    const amount = notes.reduce((sum, n) => sum + n.amount.toBigInt(), 0n)
    return { notes, amount }
  }

  /**
   * Exit an UNCLAIMED paylink's escrowed note off the frozen portal to L1. The escrow is owned by
   * the paylink CONTRACT, not the account, so it's invisible to {@link getExitableNotes} /
   * {@link buildExitProof}. owner/resolver/notes are INJECTED, not derived here: note
   * enumeration simulates `token.withdraw(owner)` (a PRIVATE fn) which needs an account entrypoint
   * a paylink lacks, and both the note discovery and the resolver need the tree-specific paylink
   * API. The caller supplies them; the proof is the account-free path
   * (see {@link buildProofForNotes}) with the paylink's exit context swapped in.
   *
   * @param owner              the paylink contract address (its escrow note's owner)
   * @param resolveSpendMetadata resolver built from the paylink's key material (secret + tagging)
   * @param notes              the escrow note(s), discovered via the paylink refund simulation
   */
  async exitPaylinkEscrow(
    args: NotesExitInputs & { owner: AztecAddress; resolveSpendMetadata: SpendMetadataResolver },
  ): Promise<{ amount: bigint }> {
    const { portal, teeSigner } = this.exit
    return this.buildProofForNotes(
      { portal, teeSigner, owner: args.owner, resolveSpendMetadata: args.resolveSpendMetadata },
      { l1Recipient: args.l1Recipient, notes: args.notes, advanceChain: args.advanceChain },
    )
  }

  /**
   * Exit a swept-but-never-claimed deposit off the frozen portal to L1. No PXE note exists for
   * it, so it's invisible to
   * {@link getExitableNotes}; per-deposit inputs are injected — enumeration lives in front-core.
   * Returns the escrowed amount, released in full to the recipient.
   */
  async exitFrozenDeposit(
    args: DepositRefundInputs & { messageKey: Fr },
  ): Promise<{ amount: bigint }> {
    let proof: Buffer
    let finalization: { siloedNullifier: Fr; signature: { toString(): string } }
    try {
      ;({ proof, finalization } = await this.buildDepositRefundProof(args))
    } catch (err) {
      throw await DepositExitError.classifyConfirmed(err, () =>
        this.claimNullifierIsInFrozenTree(args),
      )
    }
    await this.submitDepositRefundToL1({
      l1Recipient: args.l1Recipient,
      amount: args.amount,
      siloedNullifier: finalization.siloedNullifier,
      proof,
      signature: finalization.signature,
    })
    return { amount: args.amount }
  }

  /**
   * Build tail for the deposit refund: read-only (freeze archive + witnesses), no L1 writes.
   * Throws RAW oxide errors before any L1 call when the deposit was already claimed (its claim
   * nullifier is in the tree, so the non-inclusion witness fails); the exit avenues classify
   * them into {@link DepositExitError}.
   */
  async buildDepositRefundProof(args: DepositRefundInputs & { messageKey: Fr }): Promise<{
    proof: Buffer
    finalization: { siloedNullifier: Fr; signature: { toString(): string } }
  }> {
    const { portal, teeSigner } = this.exit
    const { node, token } = this.params

    const archive = await this.resolveFrozenArchive(portal, args.advanceChain)

    const { proof, finalization } = await frozenDepositApi.buildFrozenDepositRefundProof(
      portal as any,
      {
        chain: node,
        signer: teeSigner,
        l2Token: token.address,
        archive,
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        // The direct portal entrypoint enforces a zero tip, so the proof binds it as zero too.
        processorTip: 0n,
        sharedSecretSalt: args.sharedSecretSalt,
        l2Recipient: args.l2Recipient,
        l2RecipientAddressPreimage: args.l2RecipientAddressPreimage,
        l2RecipientMasterFallbackSecretKey: args.l2RecipientMasterFallbackSecretKey,
        l2RecipientMasterNullifierHidingKey: args.l2RecipientMasterNullifierHidingKey,
        messageKey: args.messageKey,
        messageLeafIndex: args.messageLeafIndex,
      },
    )
    return { proof, finalization }
  }

  /**
   * The positive evidence a benign deposit write-off requires: recompute the deposit's claim
   * nullifier and look for it in the frozen tree at the freeze anchor. Present means the deposit
   * really was claimed on L2. Anything else — absent, a pruned or unreachable node, a portal
   * wrapper without the context getters — is false, so the caller retries instead of writing off.
   */
  private async claimNullifierIsInFrozenTree(args: {
    amount: bigint
    sharedSecretSalt: Fr
    l2Recipient: AztecAddress
    l2RecipientMasterNullifierHidingKey: GrumpkinScalar
    messageLeafIndex: bigint
    advanceChain?: () => Promise<void>
  }): Promise<boolean> {
    const portal = this.exit.portal as any
    const archive = await this.resolveFrozenArchive(portal, args.advanceChain)
    const anchorBlockHash = await (archive.checkpointEndBlockHeader ?? (archive as any).checkpointEndBlock).hash()
    const { computeDepositMessageHash, computeSiloedDepositMessageNullifier } = await import(
      "@oxide/oxide-lib/deposit_message_hashing.js"
    )
    const [l2Portal, rollupVersion] = await Promise.all([
      portal.getL2Portal(),
      portal.getRollupVersion(),
    ])
    const messageHash = await computeDepositMessageHash(
      { l1Portal: portal.address, l1ChainId: portal.getChainId(), l2Portal, rollupVersion },
      {
        sharedSecretSalt: args.sharedSecretSalt,
        recipient: args.l2Recipient,
        amount: args.amount,
        messageLeafIndex: new Fr(args.messageLeafIndex),
      },
    )
    const claimNullifier = await computeSiloedDepositMessageNullifier(
      l2Portal,
      messageHash,
      args.l2RecipientMasterNullifierHidingKey,
    )
    return Boolean(
      await this.params.node.getNullifierMembershipWitness(anchorBlockHash, claimNullifier),
    )
  }

  /**
   * Attempt-based deposit exit: try the frozen-deposit refund, falling back to the unprocessed
   * flavor ONLY when the build fails its message-membership witness (the message is absent from
   * frozen history). Any other failure — claimed nullifier, anchor mismatch, leaf mismatch —
   * propagates: those are not classification signals. Mirrors oxide's epoch-proof race fallback;
   * at migration time local records are candidates, never truth.
   */
  async exitDepositWithFallback(
    args: DepositExitFallbackArgs,
  ): Promise<{ amount: bigint; flavor: "frozenDeposit" | "unprocessedDeposit" }> {
    const built = await this.buildDepositExitWithFallback(args)
    if (built.flavor === "frozenDeposit") {
      await this.submitDepositRefundToL1({
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        siloedNullifier: built.finalization.siloedNullifier,
        proof: built.proof,
        signature: built.finalization.signature,
      })
    } else {
      await this.submitUnprocessedRefundToL1({
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        messageLeafIndex: args.messageLeafIndex,
        inboxSiblingPath: args.inboxSiblingPath,
        proof: built.proof,
        finalization: built.finalization,
      })
    }
    return { amount: args.amount, flavor: built.flavor }
  }

  /** Build-only fallback: same frozen→unprocessed attempt order as {@link exitDepositWithFallback}, no L1 writes. */
  async buildDepositExitWithFallback(args: DepositExitFallbackArgs): Promise<
    | {
        flavor: "frozenDeposit"
        proof: Buffer
        finalization: { siloedNullifier: Fr; signature: { toString(): string } }
      }
    | {
        flavor: "unprocessedDeposit"
        proof: Buffer
        finalization: { siloedNullifier: Fr; messageHash: Fr; signature: { toString(): string } }
      }
  > {
    try {
      const { proof, finalization } = await this.buildDepositRefundProof(args)
      return { flavor: "frozenDeposit", proof, finalization }
    } catch (err) {
      const message = String((err as Error)?.message ?? err)
      if (!/No L1->L2 membership witness/.test(message)) {
        throw await DepositExitError.classifyConfirmed(err, () =>
          this.claimNullifierIsInFrozenTree(args),
        )
      }
      // The frozen guard already established the message is NOT proven-absorbed; skip the
      // unprocessed flavor's messageKey guard (it would repeat the same node query).
      const { messageKey: _unused, ...rest } = args
      try {
        const { proof, finalization } = await this.buildUnprocessedRefundProof(rest)
        return { flavor: "unprocessedDeposit", proof, finalization }
      } catch (err2) {
        // Unprocessed circuit has no claim-nullifier step: never classify as already-claimed.
        throw err2 instanceof DepositExitError
          ? err2
          : new DepositExitError("transient", { cause: err2 })
      }
    }
  }

  /**
   * Exit a deposit whose message was never absorbed into PROVEN history.
   * The circuit proves the leaf slot lies beyond the frozen tree's absorption boundary, so unlike
   * {@link exitFrozenDeposit} there is no `messageKey` inclusion witness — but the L1 submit needs
   * `inboxSiblingPath` (an L1 inbox membership proof), which is INJECTED like every other input.
   * When `messageKey` is provided, a cheap pre-proof guard rejects a proven-absorbed message
   * before proving begins (that case belongs to the frozen-deposit flavor).
   */
  async exitUnprocessedDeposit(
    args: DepositRefundInputs & { inboxSiblingPath: Fr[]; messageKey?: Fr },
  ): Promise<{ amount: bigint }> {
    let proof: Buffer
    let finalization: { siloedNullifier: Fr; messageHash: Fr; signature: { toString(): string } }
    try {
      ;({ proof, finalization } = await this.buildUnprocessedRefundProof(args))
    } catch (err) {
      // Unprocessed circuit has no claim-nullifier step: never classify as already-claimed.
      throw err instanceof DepositExitError
        ? err
        : new DepositExitError("transient", { cause: err })
    }
    await this.submitUnprocessedRefundToL1({
      l1Recipient: args.l1Recipient,
      amount: args.amount,
      messageLeafIndex: args.messageLeafIndex,
      inboxSiblingPath: args.inboxSiblingPath,
      proof,
      finalization,
    })
    return { amount: args.amount }
  }

  /**
   * Build tail for the unprocessed-deposit refund: read-only, throws RAW oxide errors (the exit
   * avenues classify them into {@link DepositExitError}). The guard runs before the (real,
   * minutes-long) proof: a message with a membership witness at the freeze anchor is
   * proven-absorbed and must go through the frozen-deposit flavor instead.
   */
  async buildUnprocessedRefundProof(args: DepositRefundInputs & { messageKey?: Fr }): Promise<{
    proof: Buffer
    finalization: { siloedNullifier: Fr; messageHash: Fr; signature: { toString(): string } }
  }> {
    const { portal, teeSigner } = this.exit
    const { node } = this.params

    const archive = await this.resolveFrozenArchive(portal, args.advanceChain)

    if (args.messageKey) {
      const anchorBlockHash = await (archive.checkpointEndBlockHeader ?? (archive as any).checkpointEndBlock).hash()
      const witness = await node.getL1ToL2MessageMembershipWitness(anchorBlockHash, args.messageKey)
      if (witness) {
        throw new Error(
          `exitUnprocessedDeposit: message ${args.messageKey.toString()} is proven-absorbed at the freeze anchor — use the frozen-deposit refund`,
        )
      }
    }

    const { proof, finalization } = await unprocessedDepositApi.buildUnprocessedDepositRefundProof(
      portal as any,
      {
        chain: node,
        signer: teeSigner,
        l2Token: this.params.token.address,
        frozenArchive: archive,
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        // The direct portal entrypoint enforces a zero tip, so the proof binds it as zero too.
        processorTip: 0n,
        sharedSecretSalt: args.sharedSecretSalt,
        l2Recipient: args.l2Recipient,
        l2RecipientAddressPreimage: args.l2RecipientAddressPreimage,
        l2RecipientMasterFallbackSecretKey: args.l2RecipientMasterFallbackSecretKey,
        l2RecipientMasterNullifierHidingKey: args.l2RecipientMasterNullifierHidingKey,
        messageLeafIndex: args.messageLeafIndex,
      },
    )
    return { proof, finalization }
  }

  /** Submit a built deposit refund. Recipient and portal come from args/service state, never from proof output. */
  private async submitDepositRefundToL1(args: {
    l1Recipient: EthAddress
    amount: bigint
    siloedNullifier: Fr
    proof: Buffer
    signature: { toString(): string }
  }): Promise<void> {
    const p = this.exit.portal
    if (typeof p.refundFrozenDeposit !== "function") {
      throw new Error("MigrationService: portal wrapper cannot submit frozen-deposit refunds")
    }
    await p.refundFrozenDeposit(
      args.l1Recipient,
      args.amount,
      // Zero tip: the direct portal entrypoint rejects a non-zero one.
      0n,
      args.siloedNullifier,
      args.proof,
      args.signature,
      { waitForReceipt: true },
    )
  }

  /** Submit a built unprocessed-deposit refund. Recipient and portal come from args/service state, never from proof output. */
  private async submitUnprocessedRefundToL1(args: {
    l1Recipient: EthAddress
    amount: bigint
    messageLeafIndex: bigint
    inboxSiblingPath: Fr[]
    proof: Buffer
    finalization: { siloedNullifier: Fr; messageHash: Fr; signature: { toString(): string } }
  }): Promise<void> {
    const p = this.exit.portal
    if (typeof p.refundUnprocessedDeposit !== "function") {
      throw new Error("MigrationService: portal wrapper cannot submit unprocessed-deposit refunds")
    }
    await p.refundUnprocessedDeposit(
      args.l1Recipient,
      args.amount,
      // Zero tip: the direct portal entrypoint rejects a non-zero one.
      0n,
      args.finalization.siloedNullifier,
      args.finalization.messageHash,
      args.messageLeafIndex,
      args.inboxSiblingPath,
      args.proof,
      args.finalization.signature,
      { waitForReceipt: true },
    )
  }

  /**
   * Resolve the freeze archive, producing L2 blocks via `advanceChain` when the node doesn't yet
   * hold the checkpoint block and its successor. Throws when the portal isn't frozen.
   */
  private async resolveFrozenArchive(
    portal: FrozenNotesPortal,
    advanceChain?: () => Promise<void>,
  ): Promise<ArchiveRef> {
    const frozenRoot = await portal.getFreezeArchive()
    if (frozenRoot.equals(Fr.ZERO)) {
      throw new Error("MigrationService: portal is not frozen — call ensurePortalFrozen first")
    }
    let archive: ArchiveRef | undefined
    for (let i = 0; !archive; i++) {
      try {
        archive = await resolveArchive(this.params.node, frozenRoot)
      } catch (err) {
        if (!advanceChain || i >= 9) throw err
        await advanceChain()
      }
    }
    return archive
  }

  /**
   * Drive a frozen generation's stack through the version-agnostic seam — the only consumer of a
   * non-canonical GenerationStack. Syncs the frozen PXE to its freeze point, enumerates, and
   * builds the exit proof, all through DTOs; the adapter never sees this tree's Aztec types.
   * Returns null result when nothing is exitable. Submission stays host-side ({@link
   * emitExitL1Operation}) with recipient/portal taken from host
   * state, never from adapter output.
   */
  async exitFrozenGeneration(
    stack: GenerationStack,
    request: ExitBundleRequest,
  ): Promise<{
    freezeBlock: number
    enumeration: FrozenNotesEnumeration
    result: ExitBundleResult | null
  }> {
    const freezeBlock = await stack.syncToFreeze()
    const enumeration = await stack.enumerateFrozenNotes()
    if (enumeration.noteCount === 0) return { freezeBlock, enumeration, result: null }
    const result = await stack.buildExitProof(request)
    return { freezeBlock, enumeration, result }
  }

  /**
   * Build the exit proof for the account's own notes WITHOUT touching L1 state. L1 access is
   * read-only (freeze archive, witnesses); encoding for a relayer is {@link emitExitL1Operation}'s
   * job — in the
   * exit-bundle flow this runs inside the frozen-generation bundle and the HOST submits from
   * the returned calldata material. Portal must already be frozen ({@link ensurePortalFrozen}).
   */
  async buildExitProof(args: NotesExitInputs): Promise<ExitProofOutput> {
    return this.buildProofForNotes(this.exit, args)
  }

  /**
   * Encode a built exit as an L1 operation for a relayer to execute — the app never submits one
   * itself, so neither does the harness. Returns the `Pool.processWithdrawals` call: `target` is
   * the portal's Pool, `payoutToken` its underlying, and `calldata` the ABI-encoded request.
   *
   * Routing through the Pool is mandatory. The portal's `processWithdrawal` requires
   * `msg.sender == POOL`, and a direct portal call is forced to tip zero, leaving an executor's
   * payout at zero so it could never be picked up.
   */
  async emitExitL1Operation(args: {
    l1Recipient: EthAddress
    notes: NullificationEffectData[]
    exitSubsidyManager: Address
    sourcePoolAbi: "current" | "legacy-floors"
    processorTip?: bigint
    resolveSpendMetadata?: SpendMetadataResolver
  }): Promise<{ target: Address; payoutToken: Address; calldata: Hex }> {
    if (args.sourcePoolAbi !== "current" && args.sourcePoolAbi !== "legacy-floors") {
      throw new Error("Select the deployed source Pool ABI before preparing a refund")
    }
    const { toRewardContextArgs } = await import("@oxide/l1-contracts/pool.js")
    const { buildProcessRefundFrozenNotesRequest } = await import(
      "@oxide/oxide-client/atlatl/process_refund_requests.js"
    )
    // The builder is typed against the full portal wrapper; this tree's exit context holds the
    // narrow frozen-notes surface, which carries the same methods at runtime.
    const portal = this.exit.portal as unknown as {
      address: { toString(): string }
      getPool(): Promise<{ toString(): string }>
      getUnderlying(): Promise<{ toString(): string }>
    }
    const request = await buildProcessRefundFrozenNotesRequest(
      {
        portal: this.exit.portal as never,
        chain: this.params.node,
        signer: this.exit.teeSigner,
        l2Token: this.params.token.address,
      },
      {
        l1Recipient: args.l1Recipient,
        notesToRefund: args.notes,
        processorTip: args.processorTip ?? 0n,
        resolveSpendMetadata: args.resolveSpendMetadata ?? this.exit.resolveSpendMetadata,
      },
    )
    const [pool, payoutToken] = await Promise.all([portal.getPool(), portal.getUnderlying()])
    if (args.sourcePoolAbi === "current") {
      const api = await import("@oxide/l1-contracts/pool.js")
      if (!("encodeProcessWithdrawalsOperation" in api)) {
        throw new Error("Source toolchain has no current Pool operation encoder")
      }
      return api.encodeProcessWithdrawalsOperation({
        pool: pool.toString() as Address,
        portal: portal.address.toString() as Address,
        payoutToken: payoutToken.toString() as Address,
        subsidyManager: args.exitSubsidyManager,
        withdrawals: [request],
      })
    }
    const calldata = encodeFunctionData({
      abi: FROZEN_POOL_PROCESS_WITHDRAWALS_ABI,
      functionName: "processWithdrawals",
      args: [
        portal.address.toString() as Address,
        args.exitSubsidyManager,
        [
          {
            processData: request.processData,
            subsidyContext: toRewardContextArgs(request.subsidyContext),
          },
        ],
        { perOp: 0n, batch: 0n },
      ],
    })
    return {
      target: pool.toString() as Address,
      payoutToken: payoutToken.toString() as Address,
      calldata,
    }
  }

  /**
   * Shared build tail: resolve the freeze archive and build the frozen-notes refund proof (real
   * UltraHonk + TEE co-signature) for `notes` owned by `ctx.owner`. Account-free —
   * `buildFrozenNotesRefundProof`/`buildFrozenNotesEscapeDoorProof` are note-data driven, so this
   * works identically for an account owner or a paylink-contract owner. Read-only L1 access.
   * Portal must already be frozen (see {@link ensurePortalFrozen}).
   */
  private async buildProofForNotes(
    ctx: ExitContext,
    args: NotesExitInputs,
  ): Promise<ExitProofOutput> {
    const { portal, teeSigner, owner, resolveSpendMetadata } = ctx
    const { node, token } = this.params
    const { notes } = args

    const archive = await this.resolveFrozenArchive(portal, args.advanceChain)

    const amount = notes.reduce((sum, n) => sum + n.amount.toBigInt(), 0n)

    const api = frozenNotesApi as any
    const buildProof = api.buildFrozenNotesRefundProof ?? api.buildFrozenNotesEscapeDoorProof
    const { proof, finalization } = await buildProof(portal, {
      node,
      signer: teeSigner,
      // This tree names the token `l2Token`; the alpha-pinned oxide takes `contract` + `owner`.
      // Each version ignores the other's keys.
      l2Token: token.address,
      contract: token.address,
      owner,
      archive,
      l1Recipient: args.l1Recipient,
      notes,
      processorTip: 0n,
      resolveSpendMetadata,
    })

    return { amount, proof, finalization }
  }

  /**
   * Bring an exited (or otherwise held) ERC20 balance onto the new rollup: approve + deposit
   * `amount` from `depositorKey`'s L1 wallet into the portal (no mint), wait for the L1→L2
   * message, then materialize the private balance via `store_deposit` (PXE-side
   * simulate — the on-chain claim is consumed lazily by the next spend).
   *
   * `advanceChain` produces L2 blocks while waiting for the message (sandbox/harness chains
   * don't advance on their own).
   */
  async reclaimDeposit(args: {
    recipient: AztecAddress
    amount: bigint
    sharedSecretSalt: Fr
    depositorKey: Hex
    l1RpcUrl: string
    l1Chain: Chain
    portalAddress: Address
    erc20Address: Address
    advanceChain: () => Promise<void>
    timeoutMs?: number
  }): Promise<void> {
    const { node, token } = this.params

    const publicClient = createPublicClient({
      chain: args.l1Chain,
      transport: http(args.l1RpcUrl),
    })
    const depositorWallet = createWalletClient({
      account: privateKeyToAccount(args.depositorKey),
      chain: args.l1Chain,
      transport: http(args.l1RpcUrl),
    })

    const erc20 = getContract({
      address: args.erc20Address,
      abi: erc20ApproveAbi,
      client: { public: publicClient, wallet: depositorWallet },
    })
    const approveHash = await erc20.write.approve([args.portalAddress, args.amount], {
      account: depositorWallet.account!,
      chain: depositorWallet.chain,
    })
    await publicClient.waitForTransactionReceipt({ hash: approveHash })

    const PortalContract = await loadPortalCtor()
    const depositorPortal = new PortalContract(
      createExtendedL1Client([args.l1RpcUrl], args.depositorKey, args.l1Chain) as any,
      args.portalAddress,
    )
    const { event } = await l1Deposit(
      depositorPortal as Parameters<typeof l1Deposit>[0],
      {
        recipient: args.recipient,
        amount: args.amount,
        sharedSecretSalt: args.sharedSecretSalt,
      },
      { waitForReceipt: true },
    )
    if (!event) {
      throw new Error("reclaimDeposit: Deposit event missing from L1 receipt")
    }

    const deadline = Date.now() + (args.timeoutMs ?? RECLAIM_MESSAGE_WAIT_MS)
    while (Date.now() < deadline) {
      await args.advanceChain()
      if (await isL1ToL2MessageReady(node, event.messageKey)) {
        break
      }
    }
    if (!(await isL1ToL2MessageReady(node, event.messageKey))) {
      throw new Error(
        `reclaimDeposit: timed out waiting for L1→L2 message ${event.messageKey.toString()}`,
      )
    }

    await (token.methods as any)
      .store_deposit(new Fr(event.leafIndex), args.amount, args.recipient, args.sharedSecretSalt)
      .simulate({ from: args.recipient })
  }
}
