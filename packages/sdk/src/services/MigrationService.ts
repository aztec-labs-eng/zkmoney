/**
 * User-perspective v4→v5 migration steps (phase 2, exit-and-reclaim): freeze-aware exit of
 * AssertedToken notes from a demoted rollup's portal to L1, and the deposit→claim that brings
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
import { createPublicClient, createWalletClient, getContract, http } from "viem"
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

type PortalWriteOptions = { waitForReceipt?: boolean }

type FrozenNotesPortal = {
  getFreezeArchive(): Promise<Fr>
  freeze(options?: PortalWriteOptions): Promise<unknown>
  refundFrozenNotes?(
    recipient: EthAddress,
    amount: bigint,
    processorTip: bigint,
    nullifiers: Fr[],
    proof: Buffer,
    teeSignature: { toString(): string },
    options?: PortalWriteOptions,
  ): Promise<unknown>
  withdrawFrozenNotes?(
    recipient: EthAddress,
    amount: bigint,
    nullifiers: Fr[],
    proof: Buffer,
    teeSignature: { toString(): string },
    options?: PortalWriteOptions,
  ): Promise<unknown>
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

/** AssertedToken bound to the acting wallet (structural — any generated contract class fits). */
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

/** Per-deposit inputs for the frozen→unprocessed fallback (superset of both flavors' builds). */
export interface DepositExitFallbackArgs {
  l1Recipient: EthAddress
  amount: bigint
  processorTip?: bigint
  messageSecret: Fr
  l2Recipient: AztecAddress
  l2RecipientAddressPreimage: CompleteAddress
  l2RecipientMasterTaggingSecretKey: GrumpkinScalar
  messageKey: Fr
  messageLeafIndex: bigint
  inboxSiblingPath: Fr[]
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
   * Enumerate the owner's AssertedToken notes still exitable through the frozen portal
   * (unspent on L2 and not already drained on L1) and their total amount.
   */
  async getExitableNotes(): Promise<{ notes: NullificationEffectData[]; amount: bigint }> {
    const { portal, owner, resolveSpendMetadata } = this.exit
    const { token } = this.params
    const api = frozenNotesApi as any

    let notes: NullificationEffectData[]
    if (api.getRefundableFrozenNotes) {
      notes = await api.getRefundableFrozenNotes(portal, token, owner, resolveSpendMetadata)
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
   * Exit `notes` from the frozen portal to `l1Recipient` on L1: resolve the freeze archive,
   * build the frozen-notes refund proof (real UltraHonk) with the TEE co-signature, and submit
   * the L1 withdrawal. The portal must already be frozen (see {@link ensurePortalFrozen}).
   *
   * `advanceChain` (optional) produces L2 blocks — the archive resolves only once the node has
   * the freeze-checkpoint block AND its successor, which a quiet chain may not have produced yet.
   */
  async exitFrozenNotesToL1(args: {
    l1Recipient: EthAddress
    notes: NullificationEffectData[]
    advanceChain?: () => Promise<void>
  }): Promise<{ amount: bigint }> {
    return this.proveAndWithdrawNotes(this.exit, args)
  }

  /**
   * Exit an UNCLAIMED paylink's escrowed note off the frozen portal to L1. The escrow is owned by
   * the paylink CONTRACT, not the account, so it's invisible to {@link getExitableNotes} /
   * {@link exitFrozenNotesToL1}. owner/resolver/notes are INJECTED, not derived here: note
   * enumeration simulates `token.withdraw(owner)` (a PRIVATE fn) which needs an account entrypoint
   * a paylink lacks, and both the note discovery and the resolver need the tree-specific paylink
   * API. The caller supplies them; the proof + L1 withdrawal are the account-free account path
   * (see {@link proveAndWithdrawNotes}) with the paylink's exit context swapped in.
   *
   * @param owner              the paylink contract address (its escrow note's owner)
   * @param resolveSpendMetadata resolver built from the paylink's key material (secret + tagging)
   * @param notes              the escrow note(s), discovered via the paylink refund simulation
   */
  async exitPaylinkEscrow(args: {
    owner: AztecAddress
    resolveSpendMetadata: SpendMetadataResolver
    notes: NullificationEffectData[]
    l1Recipient: EthAddress
    advanceChain?: () => Promise<void>
  }): Promise<{ amount: bigint }> {
    const { portal, teeSigner } = this.exit
    return this.proveAndWithdrawNotes(
      { portal, teeSigner, owner: args.owner, resolveSpendMetadata: args.resolveSpendMetadata },
      { l1Recipient: args.l1Recipient, notes: args.notes, advanceChain: args.advanceChain },
    )
  }

  /**
   * Exit a swept-but-never-claimed deposit off the frozen portal to L1 (see DESIGN.md §3.4 for
   * the full flavor description). No PXE note exists for it, so it's invisible to
   * {@link getExitableNotes}; per-deposit inputs are injected — enumeration lives in front-core.
   * Returns the gross escrowed amount; a non-zero `processorTip` is deducted on L1, so the
   * recipient receives `amount − processorTip`.
   */
  async exitFrozenDeposit(args: {
    l1Recipient: EthAddress
    /** The deposit's escrowed amount — the sweep's NET amount, not the gross funding amount. */
    amount: bigint
    processorTip?: bigint
    messageSecret: Fr
    l2Recipient: AztecAddress
    l2RecipientAddressPreimage: CompleteAddress
    l2RecipientMasterTaggingSecretKey: GrumpkinScalar
    messageKey: Fr
    messageLeafIndex: bigint
    advanceChain?: () => Promise<void>
  }): Promise<{ amount: bigint }> {
    let proof: Buffer
    let finalization: { siloedNullifier: Fr; signature: { toString(): string } }
    try {
      ;({ proof, finalization } = await this.buildDepositRefundProof(args))
    } catch (err) {
      throw DepositExitError.classify(err)
    }
    await this.submitDepositRefundToL1({
      l1Recipient: args.l1Recipient,
      amount: args.amount,
      processorTip: args.processorTip ?? 0n,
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
  async buildDepositRefundProof(args: {
    l1Recipient: EthAddress
    amount: bigint
    processorTip?: bigint
    messageSecret: Fr
    l2Recipient: AztecAddress
    l2RecipientAddressPreimage: CompleteAddress
    l2RecipientMasterTaggingSecretKey: GrumpkinScalar
    messageKey: Fr
    messageLeafIndex: bigint
    advanceChain?: () => Promise<void>
  }): Promise<{
    proof: Buffer
    finalization: { siloedNullifier: Fr; signature: { toString(): string } }
  }> {
    const { portal, teeSigner } = this.exit
    const { node, token } = this.params

    const archive = await this.resolveFrozenArchive(portal, args.advanceChain)

    const { proof, finalization } = await frozenDepositApi.buildFrozenDepositRefundProof(
      portal as any,
      {
        node,
        signer: teeSigner,
        l2Token: token.address,
        archive,
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        processorTip: args.processorTip ?? 0n,
        messageSecret: args.messageSecret,
        l2Recipient: args.l2Recipient,
        l2RecipientAddressPreimage: args.l2RecipientAddressPreimage,
        l2RecipientMasterTaggingSecretKey: args.l2RecipientMasterTaggingSecretKey,
        messageKey: args.messageKey,
        messageLeafIndex: args.messageLeafIndex,
      },
    )
    return { proof, finalization }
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
    const processorTip = args.processorTip ?? 0n
    if (built.flavor === "frozenDeposit") {
      await this.submitDepositRefundToL1({
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        processorTip,
        siloedNullifier: built.finalization.siloedNullifier,
        proof: built.proof,
        signature: built.finalization.signature,
      })
    } else {
      await this.submitUnprocessedRefundToL1({
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        processorTip,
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
      if (!/No L1->L2 membership witness/.test(message)) throw DepositExitError.classify(err)
      // The frozen guard already established the message is NOT proven-absorbed; skip the
      // unprocessed flavor's messageKey guard (it would repeat the same node query).
      const { messageKey: _unused, ...rest } = args
      try {
        const { proof, finalization } = await this.buildUnprocessedRefundProof(rest)
        return { flavor: "unprocessedDeposit", proof, finalization }
      } catch (err2) {
        // Unprocessed circuit has no claim-nullifier step: never classify as already-claimed.
        throw err2 instanceof DepositExitError ? err2 : new DepositExitError("transient", { cause: err2 })
      }
    }
  }

  /**
   * Exit a deposit whose message was never absorbed into PROVEN history (see DESIGN.md §3.4).
   * The circuit proves the leaf slot lies beyond the frozen tree's absorption boundary, so unlike
   * {@link exitFrozenDeposit} there is no `messageKey` inclusion witness — but the L1 submit needs
   * `inboxSiblingPath` (an L1 inbox membership proof), which is INJECTED like every other input.
   * When `messageKey` is provided, a cheap pre-proof guard rejects a proven-absorbed message
   * before proving begins (that case belongs to the frozen-deposit flavor).
   */
  async exitUnprocessedDeposit(args: {
    l1Recipient: EthAddress
    amount: bigint
    processorTip?: bigint
    messageSecret: Fr
    l2Recipient: AztecAddress
    l2RecipientAddressPreimage: CompleteAddress
    l2RecipientMasterTaggingSecretKey: GrumpkinScalar
    messageLeafIndex: bigint
    inboxSiblingPath: Fr[]
    messageKey?: Fr
    advanceChain?: () => Promise<void>
  }): Promise<{ amount: bigint }> {
    let proof: Buffer
    let finalization: { siloedNullifier: Fr; messageHash: Fr; signature: { toString(): string } }
    try {
      ;({ proof, finalization } = await this.buildUnprocessedRefundProof(args))
    } catch (err) {
      // Unprocessed circuit has no claim-nullifier step: never classify as already-claimed.
      throw err instanceof DepositExitError ? err : new DepositExitError("transient", { cause: err })
    }
    await this.submitUnprocessedRefundToL1({
      l1Recipient: args.l1Recipient,
      amount: args.amount,
      processorTip: args.processorTip ?? 0n,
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
  async buildUnprocessedRefundProof(args: {
    l1Recipient: EthAddress
    amount: bigint
    processorTip?: bigint
    messageSecret: Fr
    l2Recipient: AztecAddress
    l2RecipientAddressPreimage: CompleteAddress
    l2RecipientMasterTaggingSecretKey: GrumpkinScalar
    messageLeafIndex: bigint
    messageKey?: Fr
    advanceChain?: () => Promise<void>
  }): Promise<{
    proof: Buffer
    finalization: { siloedNullifier: Fr; messageHash: Fr; signature: { toString(): string } }
  }> {
    const { portal, teeSigner } = this.exit
    const { node } = this.params

    const archive = await this.resolveFrozenArchive(portal, args.advanceChain)

    if (args.messageKey) {
      const anchorBlockHash = await (archive as any).checkpointEndBlock.hash()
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
        node,
        signer: teeSigner,
        l2Token: this.params.token.address,
        frozenArchive: archive,
        l1Recipient: args.l1Recipient,
        amount: args.amount,
        processorTip: args.processorTip ?? 0n,
        messageSecret: args.messageSecret,
        l2Recipient: args.l2Recipient,
        l2RecipientAddressPreimage: args.l2RecipientAddressPreimage,
        l2RecipientMasterTaggingSecretKey: args.l2RecipientMasterTaggingSecretKey,
        messageLeafIndex: args.messageLeafIndex,
      },
    )
    return { proof, finalization }
  }

  /** Submit a built deposit refund. Recipient and portal come from args/service state, never from proof output. */
  private async submitDepositRefundToL1(args: {
    l1Recipient: EthAddress
    amount: bigint
    processorTip: bigint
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
      args.processorTip,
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
    processorTip: bigint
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
      args.processorTip,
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
   * submitExitToL1}, or the cross-era raw ABI fragment) with recipient/portal taken from host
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
   * read-only (freeze archive, witnesses); submission is {@link submitExitToL1}'s job — in the
   * exit-bundle flow this runs inside the frozen-generation bundle and the HOST submits from
   * the returned calldata material. Portal must already be frozen ({@link ensurePortalFrozen}).
   */
  async buildExitProof(args: {
    l1Recipient: EthAddress
    notes: NullificationEffectData[]
    advanceChain?: () => Promise<void>
  }): Promise<ExitProofOutput> {
    return this.buildProofForNotes(this.exit, args)
  }

  /**
   * Submit a built exit through THIS tree's portal wrapper (refund-era or escape-door-era by
   * feature detection). Same-era only: the wrapper's ABI must match the DEPLOYED portal. A
   * cross-era host (v5 host draining a v4 portal) submits with a raw viem ABI fragment instead
   * — see the exit-bundle harness helper in test/migration/.
   */
  async submitExitToL1(args: {
    l1Recipient: EthAddress
    amount: bigint
    nullifiers: Fr[]
    proof: Buffer
    signature: { toString(): string }
  }): Promise<void> {
    const p = this.exit.portal
    if (typeof p.refundFrozenNotes === "function") {
      await p.refundFrozenNotes(
        args.l1Recipient,
        args.amount,
        0n,
        args.nullifiers,
        args.proof,
        args.signature,
        { waitForReceipt: true },
      )
    } else if (typeof p.withdrawFrozenNotes === "function") {
      await p.withdrawFrozenNotes(
        args.l1Recipient,
        args.amount,
        args.nullifiers,
        args.proof,
        args.signature,
        { waitForReceipt: true },
      )
    } else {
      throw new Error("MigrationService: portal wrapper cannot submit frozen-note exits")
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
    args: {
      l1Recipient: EthAddress
      notes: NullificationEffectData[]
      advanceChain?: () => Promise<void>
    },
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
   * Build-and-submit tail shared by the same-era exit paths.
   */
  private async proveAndWithdrawNotes(
    ctx: ExitContext,
    args: {
      l1Recipient: EthAddress
      notes: NullificationEffectData[]
      advanceChain?: () => Promise<void>
    },
  ): Promise<{ amount: bigint }> {
    const { amount, proof, finalization } = await this.buildProofForNotes(ctx, args)
    await this.submitExitToL1({
      l1Recipient: args.l1Recipient,
      amount,
      nullifiers: finalization.nullifiers,
      proof,
      signature: finalization.signature,
    })
    return { amount }
  }

  /**
   * Bring an exited (or otherwise held) ERC20 balance onto the new rollup: approve + deposit
   * `amount` from `depositorKey`'s L1 wallet into the portal (no mint), wait for the L1→L2
   * message, then materialize the private balance via `store_unclaimed_deposit` (PXE-side
   * simulate — the on-chain claim is consumed lazily by the next spend).
   *
   * `advanceChain` produces L2 blocks while waiting for the message (sandbox/harness chains
   * don't advance on their own).
   */
  async reclaimDeposit(args: {
    recipient: AztecAddress
    amount: bigint
    messageSecret: Fr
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
      // ponytail: `as any` — the alpha-pinned oxide types this arg with `sharedSecret`, keeping
      // the file typecheckable in both trees; this method only ever runs against this tree.
      {
        recipient: args.recipient,
        amount: args.amount,
        messageSecret: args.messageSecret,
      } as any,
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
      .store_unclaimed_deposit(new Fr(event.leafIndex), args.amount, args.recipient, {
        message_secret: args.messageSecret,
      })
      .simulate({ from: args.recipient })
  }
}
