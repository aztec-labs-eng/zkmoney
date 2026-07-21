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
import type { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { type ArchiveRef, resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import * as frozenNotesApi from "@oxide/oxide-client/frozen_notes.js"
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
   * Prove the refund of `notes` out of the frozen portal to `l1Recipient`: resolve the freeze
   * archive and build the frozen-notes refund proof (real UltraHonk) with the TEE co-signature.
   * Nothing reaches L1 — encode the result with {@link emitExitL1Operation} and hand it to a
   * relayer. The portal must already be frozen (see {@link ensurePortalFrozen}).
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
  async buildExitProof(args: {
    l1Recipient: EthAddress
    notes: NullificationEffectData[]
    advanceChain?: () => Promise<void>
  }): Promise<ExitProofOutput> {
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
    resolveSpendMetadata?: SpendMetadataResolver
  }): Promise<{ target: Address; payoutToken: Address; calldata: Hex }> {
    const { PoolAbi } = await import("@oxide/l1-contracts")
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
        node: this.params.node,
        signer: this.exit.teeSigner,
        l2Token: this.params.token.address,
      },
      {
        l1Recipient: args.l1Recipient,
        notesToRefund: args.notes,
        processorTip: 0n,
        resolveSpendMetadata: args.resolveSpendMetadata ?? this.exit.resolveSpendMetadata,
      },
    )
    const [pool, payoutToken] = await Promise.all([portal.getPool(), portal.getUnderlying()])
    const calldata = encodeFunctionData({
      abi: PoolAbi,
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
    args: {
      l1Recipient: EthAddress
      notes: NullificationEffectData[]
      advanceChain?: () => Promise<void>
    },
  ): Promise<ExitProofOutput> {
    const { portal, teeSigner, owner, resolveSpendMetadata } = ctx
    const { node, token } = this.params
    const { notes } = args

    const frozenRoot = await portal.getFreezeArchive()
    if (frozenRoot.equals(Fr.ZERO)) {
      throw new Error("buildProofForNotes: portal is not frozen — call ensurePortalFrozen first")
    }

    let archive: ArchiveRef | undefined
    for (let i = 0; !archive; i++) {
      try {
        archive = await resolveArchive(node, frozenRoot)
      } catch (err) {
        if (!args.advanceChain || i >= 9) throw err
        await args.advanceChain()
      }
    }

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
   * Prove-only tail shared by the same-era exit paths. Nothing here reaches L1: the caller
   * encodes the result with {@link emitExitL1Operation} and hands it to a relayer, mirroring what
   * the app does. A harness that direct-submitted would prove the retired path.
   */
  private async proveAndWithdrawNotes(
    ctx: ExitContext,
    args: {
      l1Recipient: EthAddress
      notes: NullificationEffectData[]
      advanceChain?: () => Promise<void>
    },
  ): Promise<ExitProofOutput> {
    return this.buildProofForNotes(ctx, args)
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
