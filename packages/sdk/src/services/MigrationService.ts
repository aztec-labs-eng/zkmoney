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
import { TEEPortalContract } from "@oxide/l1-contracts"
import { type ArchiveRef, resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import * as frozenNotesApi from "@oxide/oxide-client/frozen_notes.js"
import { deposit as l1Deposit } from "@oxide/oxide-client/l1_operations.js"
import type {
  NullificationEffectData,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import { createPublicClient, createWalletClient, getContract, http } from "viem"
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

/** AssertedToken bound to the acting wallet (structural — any generated contract class fits). */
type TokenContract = { address: AztecAddress; methods: Record<string, (...args: any[]) => any> }

/** v4-side context — everything the exit leg needs beyond node + token. */
interface ExitContext {
  portal: TEEPortalContract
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
    const { portal, teeSigner, owner, resolveSpendMetadata } = this.exit
    const { node, token } = this.params
    const { notes } = args

    const frozenRoot = await portal.getFreezeArchive()
    if (frozenRoot.equals(Fr.ZERO)) {
      throw new Error("exitFrozenNotesToL1: portal is not frozen — call ensurePortalFrozen first")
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

    const p = portal as any
    if (typeof p.refundFrozenNotes === "function") {
      await p.refundFrozenNotes(
        args.l1Recipient,
        amount,
        0n,
        finalization.nullifiers,
        proof,
        finalization.signature,
        { waitForReceipt: true },
      )
    } else {
      await p.withdrawFrozenNotes(
        args.l1Recipient,
        amount,
        finalization.nullifiers,
        proof,
        finalization.signature,
        { waitForReceipt: true },
      )
    }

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

    const depositorPortal = new TEEPortalContract(
      createExtendedL1Client([args.l1RpcUrl], args.depositorKey, args.l1Chain) as any,
      args.portalAddress,
    )
    const { event } = await l1Deposit(
      depositorPortal,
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
