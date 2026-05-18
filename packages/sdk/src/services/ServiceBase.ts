import { EventEmitter } from "eventemitter3"
import { ContractService, ContractName } from "@obsidion/contracts"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  BatchCall,
  Contract,
  ContractBase,
  ContractFunctionInteraction,
  DeployInstantiationOptions,
  DeployMethod,
  DeployOptions,
  type OffchainOutput,
  SendInteractionOptions,
  SimulateInteractionOptions,
  NO_WAIT,
  toSimulateOptions,
} from "@aztec/aztec.js/contracts"
import { Account } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  Capsule,
  ExecutionPayload,
  TxExecutionRequest,
  TxReceipt,
  TxHash,
  TxProfileResult,
} from "@aztec/stdlib/tx"
import { waitForTx } from "@aztec/aztec.js/node"
import { FieldsOf } from "@aztec/foundation/types"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { QueueStatus, TransactionProgress } from "@obsidion/core/constants"
import { createAsyncTransaction } from "../utils/helper.js"
import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { proveTxWithProgress } from "../obsidion/proving-progress-helpers.js"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import type { OriginalFlowKind } from "@obsidion/proving-progress"
import {
  NOTE_SIGNATURE_CAPSULE_SLOT,
  WITHDRAWAL_SIGNATURE_CAPSULE_SLOT,
  buildSeedCapsule,
  buildStrictModeCapsule,
  buildTeeExitMessageHashesCapsule,
  buildTeeMetadataCapsule,
  buildTeeNotesCapsule,
  buildTeeRequiredNullifiersCapsule,
} from "@oxide/oxide-client/capsules.js"
import {
  type SpendMetadataResolver,
  buildTokenOperation,
  collectTokenEffects,
} from "@oxide/oxide-client/token_operations_collector.js"
import type {
  L2SubmitContext,
  Operation,
} from "@oxide/oxide-client/l2_operations.js"
import { getWithdrawContentHash } from "@oxide/tee/oxide/content_hash.js"
import {
  TEEMetadata,
  type DepositClaim,
  type OutboxExit,
  type SignTokenOperationOutput,
  type TeeSigner,
  type TokenOperation,
} from "@oxide/tee/types.js"

/**
 * Base options for all service methods that interact with contracts
 */
export interface BaseServiceMethodOptions {
  /** Options for the send transaction */
  sendOptions?: SendInteractionOptions
  /** If true, profile the transaction before sending (logs gate counts) */
  profile?: boolean
  /**
   * Caller-supplied operation id. When
   * the React-side `usePaymentFlow` mints a fresh op id at Confirm tap, it
   * threads the id through here so `wallet.sendTx` sees it on the merged
   * send options. The wallet's `withProvingScope` then registers the
   * provided id instead of generating one — keeping the synth row's op id
   * in sync with proving-progress events.
   */
  operationId?: string
  /**
   * Original-flow kind. Threaded through
   * `wallet.sendTx`'s `opts.kind` so withdraw / paylink-create flows route
   * their proving-progress events, persisted record, and `cancelled-local`
   * emission with the right discriminator. Defaults to `"send"` at the
   * wallet boundary when omitted.
   */
  kind?: OriginalFlowKind
  /**
   * Optional cancellation predicate. Routers (PaylinkService.claimPaylink,
   * refundPaylink) check this AFTER consumeNote and BEFORE leaf dispatch;
   * if true, throw `makePaylinkPreDispatchAbortError`. Per-flavor leaves do
   * NOT consume this — it is router-only.
   */
  isCancelled?: () => boolean
}

/**
 * Generic method options type that combines base options with method-specific options
 */
export type MethodOptions<T extends object = object> = BaseServiceMethodOptions & T

/**
 * Options for sendAndWaitPayload profiling
 */
export interface SendAndWaitPayloadOptions {
  /** If true, profile the transaction before sending */
  profile?: boolean
  /** The ExecutionPayload to profile (required if profile is true) */
  payloadForProfile?: ExecutionPayload
  /** The 'from' address for profiling */
  profileFrom?: AztecAddress
  /** Optional label for the profile output */
  profileLabel?: string
}

/**
 * Options for sendAndWaitTxRequest
 */
export interface SendAndWaitTxRequestOptions {
  /** If true, profile the transaction before sending */
  profile?: boolean
  /** Optional label for the profile output */
  profileLabel?: string
}

/**
 * Dedupe `AztecAddress[]` by stringified hex. Object-identity dedupe would
 * miss two `AztecAddress` instances built from the same hex (each call to
 * `AztecAddress.fromString(...)` returns a fresh object), so {@link sendAndWait}
 * canonicalizes via `.toString()` before keying.
 */
function dedupeByAddressString(addrs: AztecAddress[]): AztecAddress[] {
  return Array.from(new Map(addrs.map((a) => [a.toString(), a])).values())
}

/**
 * Sidecar options returned alongside the assembled {@link BatchCall} from
 * {@link buildTeeOperation}. `BatchCall` has no `.with()` method, so the caller
 * receives `fee` and `additionalScopes` here and is responsible for merging
 * them into the final `.send(...)` options.
 *
 * INVARIANT: `fee` must NOT include `gasSettings` — only `paymentMethod`. The
 * shallow-merge contract in `sendAndWait` (U2) relies on this: caller-provided
 * `gasSettings` survives a `{ ...callerFee, ...initFee }` merge precisely
 * because the helper does not overwrite that sub-key. If a future revision
 * needs to set `gasSettings` here, switch `sendAndWait`'s merge to an explicit
 * per-sub-key deep merge.
 */
export interface BuildTeeOperationSendOpts {
  fee?: { paymentMethod: SponsoredFeePaymentMethod }
  additionalScopes?: AztecAddress[]
}

/**
 * Result returned by {@link buildTeeOperation}. The function builds, simulates,
 * collects token effects, runs the TEE signing pipeline, and assembles the real
 * `BatchCall` — but does NOT dispatch. Callers route the returned `batchCall`
 * through `sendAndWait` (which itself goes through `wallet.sendTx`) so the
 * full pipeline (proving-progress emits, withProvingScope, pendingTxStore,
 * cancel) fires for TEE flows.
 *
 * `tokenOperation` and `signOutput` carry spend-metadata-derived nullifier
 * material — keep them local to the dispatch site; do NOT log, persist, or
 * propagate beyond the immediate caller.
 */
export interface BuildTeeOperationResult {
  batchCall: BatchCall
  tokenOperation: TokenOperation
  signOutput: SignTokenOperationOutput
  sendOpts: BuildTeeOperationSendOpts
}

/**
 * Build, simulate, sign, and assemble a batched operation against one token as a
 * single tx, returning a ready-to-dispatch `BatchCall` plus side data. The
 * caller owns dispatch (so `wallet.sendTx` runs and the full
 * proving-progress / persist / cancel pipeline fires).
 *
 * **Forked from** oxide-client's
 * `submit()` at `oxide/yarn-project/oxide-client/src/l2_operations.ts:115-272`.
 * Eventually upstreaming planned (deferred follow-up); until then this fork is
 * the authoritative dispatch path inside `@obsidion/sdk` for asserted-token
 * operations.
 *
 * Surgical edits applied vs. upstream `submit()`:
 *
 *   1. Renamed `submit` → `buildTeeOperation`; renamed second-positional
 *      param `from` → `batchSender` to make explicit that it's the
 *      tx originator, not necessarily the note-owning address.
 *   2. Dropped the `op.from === batchSender` assertion (upstream line 134).
 *      TEE-side `validateOwnerPreimage` provides the replacement guard for
 *      spend-bearing operations. THIS RELAXATION IS LOAD-BEARING for the
 *      paylink flavour: paylink claim/refund use `op.from = paylink.address`
 *      while `batchSender = claimer.account` / `depositor.account`. Do NOT
 *      restore the assertion — it would re-break paylink dispatch.
 *   3. Removed the final `BatchCall(...).send({ from, fee })` dispatch
 *      (upstream line 269). Returns the unsent `BatchCall` + a `sendOpts`
 *      sidecar (`fee`, `additionalScopes`) because `BatchCall` has no
 *      `.with()` method (verified at `aztec.js/src/contract/batch_call.ts`).
 *      The caller merges `sendOpts` into its final `.send()` call.
 *   4. `buildOperationCall` is now a required arg (closure). The local helper
 *      at upstream lines 86-97 is intentionally NOT carried over — callers
 *      pass their own (token side returns
 *      `tokenContract.methods.<transfer|withdraw>(...)`; paylink side returns
 *      `paylinkContract.methods.claim/refund_X(...)`).
 *   5. Added `additionalScopes?: AztecAddress[]` to `args`. Threaded into the
 *      simulation call and the returned `sendOpts`. Token callers pass
 *      `undefined`; paylink callers pass `[paylinkContract.address]` so PXE
 *      can discover paylink-owned private notes during sim when
 *      `batchSender = claimer.account`.
 *   6. Renamed `args.contract` → `args.tokenContract` throughout the function
 *      signature, body destructure, and every internal reference. Clarifies
 *      that this is always the asserted-token contract (which still owns
 *      `reset_note_index` and `publish_da`), even when the per-op call goes
 *      through a different contract (paylink) supplied by the
 *      `buildOperationCall` closure.
 *
 * INVARIANTS:
 *   - `sendOpts.fee` carries `paymentMethod` only — no `gasSettings`. The
 *     shallow-merge contract in `sendAndWait` (U2) relies on this.
 *   - `tokenOperation` and `signOutput` are nullifier-material-bearing
 *     objects: callers must not log, persist, or propagate them beyond the
 *     immediate dispatch site.
 */
export async function buildTeeOperation(
  ctx: L2SubmitContext,
  batchSender: AztecAddress,
  args: {
    tokenContract: Contract
    signer: TeeSigner
    operations: Operation[]
    /** Per-operation call builder. Callers supply a closure mapping
     *  `(op, capsules)` to the contract method invocation to insert into the
     *  batch (e.g. `tokenContract.methods.transfer_private_to_private(...)`
     *  or `paylinkContract.methods.claim(...)`), with `.with({ capsules })`
     *  attached. The closure replaces oxide's internal switch helper. */
    buildOperationCall: (op: Operation, capsules: Capsule[]) => ContractFunctionInteraction
    /** Resolves a nullification effect into the spend metadata the TEE needs.
     *  Optional — only required when the simulated batch produces at least
     *  one nullification (e.g. transfer or withdraw spends an existing note).
     *  A claim-only batch can omit it; `buildTeeOperation` throws a clear
     *  error if a nullification shows up without a resolver. */
    resolveSpendMetadata?: SpendMetadataResolver
    /** Extra addresses whose private state PXE should expose during the
     *  simulation. Required for paylink flavour where `batchSender =
     *  claimer.account` but the spent notes are owned by `paylink.address`. */
    additionalScopes?: AztecAddress[]
  },
): Promise<BuildTeeOperationResult> {
  const {
    tokenContract,
    signer,
    operations,
    buildOperationCall,
    resolveSpendMetadata,
    additionalScopes,
  } = args
  if (operations.length === 0) {
    throw new Error("buildTeeOperation called with no operations")
  }

  const { wallet, node, paymentMethod } = ctx
  const fee = paymentMethod ? { paymentMethod } : undefined

  const seedCapsule = buildSeedCapsule(tokenContract.address)
  const resetCall = tokenContract.methods.reset_note_index!()

  // 1. Build + run simulation.
  const simBatchCalls: ContractFunctionInteraction[] = [resetCall]
  for (const op of operations) {
    simBatchCalls.push(buildOperationCall(op, [seedCapsule]))
  }

  const simPayload = await new BatchCall(wallet, simBatchCalls).request({ fee })
  const simResult = await wallet.simulateTx(
    simPayload,
    toSimulateOptions({ from: batchSender, fee, additionalScopes }),
  )
  const anchorBlockHeader = simResult.publicInputs.constants.anchorBlockHeader
  const anchorBlockHash = await anchorBlockHeader.hash()

  // 2. Effects collection (filters offchain effects by contract address).
  const collected = collectTokenEffects(tokenContract.address, simResult.offchainEffects)

  // Bridge assertions: claims need an inbox membership witness; withdraws flatten straight
  // into the exit list.
  const deposits: DepositClaim[] = []
  const exits: OutboxExit[] = []
  for (const op of operations) {
    if (op.kind === "claim") {
      const witness = await node.getL1ToL2MessageMembershipWitness(anchorBlockHash, op.messageKey)
      if (!witness) {
        throw new Error(`No L1->L2 membership witness for deposit message ${op.messageKey}`)
      }
      const [witnessLeafIndex, siblingPath] = witness
      if (witnessLeafIndex !== op.messageLeafIndex) {
        throw new Error(
          `Deposit witness leaf index ${witnessLeafIndex} does not match event leaf index ${op.messageLeafIndex}`,
        )
      }
      deposits.push({
        recipient: op.recipient,
        amount: op.amount,
        sharedSecret: op.sharedSecret,
        messageLeafIndex: op.messageLeafIndex,
        siblingPath: siblingPath.toTuple(),
      })
    } else if (op.kind === "withdraw") {
      exits.push({ l1Recipient: op.l1Recipient, amount: op.amount })
    }
  }

  // Spend metadata for nullified notes.
  let spendMetadata: Awaited<ReturnType<SpendMetadataResolver>>[] = []
  if (collected.nullifiedNotes.length > 0) {
    if (!resolveSpendMetadata) {
      throw new Error(
        `buildTeeOperation: produced ${collected.nullifiedNotes.length} nullified note(s) but no resolveSpendMetadata was supplied`,
      )
    }
    spendMetadata = await Promise.all(collected.nullifiedNotes.map(resolveSpendMetadata))
  }

  // 3. TokenOperation + TEE sign.
  const tokenOperation = await buildTokenOperation(
    node,
    tokenContract.address,
    anchorBlockHeader,
    collected,
    spendMetadata,
    {
      deposits,
      exits,
    },
  )
  const signOutput = await signer.signTokenOperation(tokenOperation)
  const { signatures, requiredNullifiers, teeNotes, exitMessageHashes } = signOutput

  // 4. Build + run the real send.
  // Real signature capsules cover post-squash insertions; dummies cover transient pairs.
  const sigCapsules = await Promise.all(
    tokenOperation.createdNotes.map(async (note, j) => {
      const slot = await poseidon2Hash([NOTE_SIGNATURE_CAPSULE_SLOT, note.randomness])
      const sig = signatures[j]!
      return new Capsule(tokenContract.address, slot, [sig.sLo, sig.sHi, sig.eLo, sig.eHi])
    }),
  )
  const dummyCapsules = await Promise.all(
    collected.squashedTransientNotes.map(async (note) => {
      const slot = await poseidon2Hash([NOTE_SIGNATURE_CAPSULE_SLOT, note.randomness])
      return new Capsule(tokenContract.address, slot, [Fr.zero(), Fr.zero(), Fr.zero(), Fr.zero()])
    }),
  )

  // `publish_withdrawal` (called from `withdraw`) reads the exit signature from a capsule
  // keyed by the withdraw content hash and emits it in the public withdrawal log, so a third
  // party can finalize on L1 from just the burn tx hash. Exit signatures are emitted by the
  // TEE in the same order as the withdraw operations in `operations`.
  const withdrawOps = operations.filter(
    (op): op is Extract<Operation, { kind: "withdraw" }> => op.kind === "withdraw",
  )
  const withdrawalSigCapsules = await Promise.all(
    withdrawOps.map(async (op, k) => {
      const contentHash = getWithdrawContentHash(op.l1Recipient, op.amount)
      const slot = await poseidon2Hash([WITHDRAWAL_SIGNATURE_CAPSULE_SLOT, contentHash])
      const sig = signOutput.exitSignatures[k]!
      return new Capsule(tokenContract.address, slot, [sig.sLo, sig.sHi, sig.eLo, sig.eHi])
    }),
  )

  const realCallCapsules = [
    seedCapsule,
    buildStrictModeCapsule(tokenContract.address),
    ...sigCapsules,
    ...dummyCapsules,
    ...withdrawalSigCapsules,
  ]

  const realBatchCalls: ContractFunctionInteraction[] = [resetCall]
  for (const op of operations) {
    realBatchCalls.push(buildOperationCall(op, realCallCapsules))
  }
  realBatchCalls.push(
    tokenContract.methods.publish_da!().with({
      capsules: [
        buildTeeNotesCapsule(tokenContract.address, teeNotes),
        buildTeeRequiredNullifiersCapsule(tokenContract.address, requiredNullifiers),
        buildTeeMetadataCapsule(
          tokenContract.address,
          new TEEMetadata(
            signer.publicKey.x,
            signer.publicKey.y,
            await tokenOperation.anchorBlockHeader.hash(),
          ),
        ),
        buildTeeExitMessageHashesCapsule(tokenContract.address, exitMessageHashes),
      ],
    }),
  )

  return {
    batchCall: new BatchCall(wallet, realBatchCalls),
    tokenOperation,
    signOutput,
    sendOpts: { fee, additionalScopes },
  }
}

export class ServiceBase extends EventEmitter {
  protected wallet: ObsidionWallet
  protected _lastProfileSteps: { method: string; gateCount: number }[] | undefined = undefined
  /** Delegate whose profile steps are used as fallback when this service has none. */
  protected _profileDelegate: ServiceBase | undefined = undefined

  constructor(wallet: ObsidionWallet) {
    super()
    this.wallet = wallet
  }

  public get lastProfileSteps(): { method: string; gateCount: number }[] | undefined {
    return this._lastProfileSteps ?? this._profileDelegate?.lastProfileSteps
  }
  public emitInit() {
    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
  }

  public emitProveAndSend() {
    this.emit("status", QueueStatus.PROVING_AND_SENDING, TransactionProgress.PROVING_AND_SENDING)
  }

  public emitMining() {
    this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)
  }

  public emitSuccess(txHash: string) {
    this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
  }

  public emitFailed(txHash: string | undefined) {
    this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
  }

  /**
   * Get send options, using provided options or falling back to wallet defaults.
   * @param from - The sender address for default options
   * @param options - Optional method options that may contain sendOptions
   * @returns SendInteractionOptions to use for the transaction
   */
  protected async getSendOptions(
    from: AztecAddress,
    options?: BaseServiceMethodOptions,
  ): Promise<SendInteractionOptions> {
    return options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(from))
  }

  /**
   * Internal helper to log profile results as a formatted table.
   * @param executionSteps - The execution steps from the profile result
   * @param label - Label to display in the header (string or array of strings)
   */
  private logProfileResult(
    executionSteps: { functionName: string; gateCount?: number }[],
    label: string | string[],
  ): void {
    let totalGateCount = 0
    const steps: { id: number; method: string; gateCount: number }[] = []

    for (const step of executionSteps) {
      steps.push({
        id: steps.length + 1,
        method: step.functionName,
        gateCount: step.gateCount ?? 0,
      })
      totalGateCount += step.gateCount ?? 0
    }

    // Create table header
    console.log("\n" + "=".repeat(80))
    console.log("EXECUTION PROFILE: ", label)
    console.log("=".repeat(80))

    // Table header
    console.log("┌─────┬──────────────────────────────────────┬─────────────┐")
    console.log("│ ID  │ Method                               │ Gate Count  │")
    console.log("├─────┼──────────────────────────────────────┼─────────────┤")

    // Table rows
    for (const step of steps) {
      const id = step.id.toString().padStart(3)
      const method = step.method.padEnd(36)
      const gateCount = step.gateCount.toString().padStart(11)
      console.log(`│ ${id} │ ${method} │ ${gateCount} │`)
    }

    // Table footer with total
    console.log("├─────┼──────────────────────────────────────┼─────────────┤")
    const totalStr = totalGateCount.toString().padStart(11)
    console.log(`│     │ TOTAL                                │ ${totalStr} │`)
    console.log("└─────┴──────────────────────────────────────┴─────────────┘")
    console.log("=".repeat(80) + "\n")
  }

  /**
   * Profile a contract interaction and log gate counts.
   * This profiles the transaction without actually sending it.
   * @param interaction The contract function interaction or deploy method to profile
   * @param options Simulation options including the 'from' address
   */
  protected async profileInteraction(
    interaction: ContractFunctionInteraction | DeployMethod,
    options: SimulateInteractionOptions,
  ): Promise<{ method: string; gateCount: number }[]> {
    const result: TxProfileResult = await interaction.profile({
      ...options,
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const executionNames = (await interaction.request()).calls.map((call) => call.name)
    this.logProfileResult(result.executionSteps, executionNames)

    const steps = result.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    this._lastProfileSteps = steps
    return steps
  }

  /**
   * Helper to send a transaction and wait for completion with standardized emit lifecycle.
   * Supports optional profiling before sending the transaction.
   *
   * `init.interaction` accepts either a `ContractFunctionInteraction` (the
   * legacy single-call path used by every non-TEE caller) or a `BatchCall`
   * (the path U4/U6 lands when token/paylink TEE flows route through
   * {@link buildTeeOperation}). Both expose
   * `.send({ wait: NO_WAIT })` and return `{ txHash, offchainMessages, offchainEffects }`.
   *
   * `BatchCall` has no `.with()` method, so the profile branch is guarded
   * by an `instanceof ContractFunctionInteraction` check (see inline comment).
   *
   * Op-id parity with `ObsidionWallet.sendTx` (which emits
   * `ProvingStage.Mining` start) is achieved by threading
   * `options.operationId` / `options.kind` into the merged `sendOptions`
   * — NOT by emitting a second Mining stage-start here, which would
   * double-fire to subscribers (TxLifecycleService, mobile UI proving feed).
   *
   * @param initFn Function that returns the interaction and any extra data { interaction, ...extra }
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   * @param options Optional options including sendOptions and profile flag
   */
  protected sendAndWait<
    TInit extends {
      interaction: ContractFunctionInteraction | BatchCall
      sendOpts?: BuildTeeOperationSendOpts
    },
    TResult,
  >(
    initFn: () => Promise<TInit>,
    buildResult: (
      data: Omit<TInit, "interaction" | "sendOpts"> & {
        txHash: string
        receipt: TxReceipt
      } & OffchainOutput,
    ) => TResult | Promise<TResult>,
    options?: BaseServiceMethodOptions,
  ): {
    txPromise: Promise<TResult>
    txHash: Promise<string>
    // adding this for the offchin effects, little bit of duplication with the txhash
    sentTx: Promise<TInit & { txHash: string } & OffchainOutput>
  } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          const init = await initFn()

          // Profile if requested (capsules from sendOptions must also be available during simulation).
          // Profiling uses `.with({ capsules })`, which exists on `ContractFunctionInteraction` but
          // NOT on `BatchCall` — when `init.interaction` is a `BatchCall` (TEE token/paylink flows
          // landing under U4/U6), the profile branch is silently skipped. Accepted regression:
          // paylink benchmark tests that pass `profile: true` lose profile data for TEE flows.
          if (
            options?.profile &&
            options.sendOptions?.from &&
            init.interaction instanceof ContractFunctionInteraction
          ) {
            const capsules = options.sendOptions?.capsules
            const interactionToProfile = capsules?.length
              ? init.interaction.with({ capsules })
              : init.interaction
            this._lastProfileSteps = await this.profileInteraction(interactionToProfile, {
              from: options.sendOptions.from,
              additionalScopes: options.sendOptions.additionalScopes,
            })
          }

          // Send the transaction (sendOptions must be provided by the service method)
          if (!options?.sendOptions) {
            throw new Error("sendOptions must be provided to sendAndWait")
          }

          // Merge caller-supplied `sendOptions` with any `sendOpts` returned by
          // `buildTeeOperation`. Semantics:
          //   - `additionalScopes`: UNION of both arrays, deduped by
          //     `AztecAddress.toString()` (object-identity dedupe would miss
          //     two address instances built from the same hex).
          //   - `fee`: shallow-merge. The {@link buildTeeOperation} contract
          //     guarantees `sendOpts.fee` carries `paymentMethod` only — never
          //     `gasSettings` — so the caller's `gasSettings` survives by
          //     construction. If a future revision adds `gasSettings` to
          //     `sendOpts.fee`, switch to explicit per-sub-key deep merge.
          //   - `operationId` / `kind`: propagated from `options` so
          //     `wallet.sendTx` picks them up for Mining-stage emits and
          //     proving-scope registration.
          //   - Other keys: shallow-merged from `options.sendOptions`.
          const mergedSendOptions = {
            ...options.sendOptions,
            additionalScopes: dedupeByAddressString([
              ...(options.sendOptions?.additionalScopes ?? []),
              ...(init.sendOpts?.additionalScopes ?? []),
            ]),
            fee: { ...options.sendOptions?.fee, ...init.sendOpts?.fee },
            operationId: options.operationId,
            kind: options.kind,
          }

          // TODO: add simulation and gas estimation

          // //simulate first to check if the transaction is valid
          // try {
          //   const sim = await init.interaction.simulate({
          //     ...options.sendOptions,
          //   })
          //   console.log("sim: ", sim)
          // } catch (error: any) {
          //   console.log("[ServiceBase] SimulationError:", error?.message ?? error)
          //   throw error
          // }

          // Send with NO_WAIT to get txHash immediately
          const { txHash, offchainMessages, offchainEffects } = await init.interaction.send({
            ...mergedSendOptions,
            wait: NO_WAIT,
          })

          return {
            ...init,
            txHash: txHash.toString(),
            offchainMessages: offchainMessages,
            offchainEffects: offchainEffects,
          }
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          this.emitMining()
          // Use waitForTx to wait for the transaction to be mined
          const receipt = await waitForTx(this.wallet.node, TxHash.fromString(init.txHash), {
            timeout: TESTNET_TIMEOUT,
          })
          provingProgress.emitStageComplete(ProvingStage.Mining, options?.operationId)
          this.emitSuccess(init.txHash)
          const { interaction, sendOpts, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<
            TInit,
            "interaction" | "sendOpts"
          > & {
            txHash: string
            receipt: TxReceipt
          } & OffchainOutput)
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Helper to drive a `submit()`-style oxide-client flow with the standardized
   * emit lifecycle. Sibling to {@link sendAndWait}: where `sendAndWait` owns
   * dispatch via `interaction.send({ wait: NO_WAIT })` and a separate
   * `waitForTx`, `submitAndWait` delegates the full simulate→TEE-sign→
   * BatchCall.send→wait pipeline to the caller-supplied `submitFn` and
   * arranges the proving-progress + queue-status emits around it.
   *
   * TODO: oxide's `submit()` runs its own internal `BatchCall.send`, bypassing
   * `wallet.sendTx`. As a result, this flow does NOT emit
   * `ProvingStage.Simulating` / `Witgen` / `Proving` events — only `Mining`,
   * which we emit manually below. The `withProvingScope` machinery
   * (parked-prove fast path, post-prove cancel, R18 `pendingTxStore.create`)
   * is likewise bypassed. Pre-dispatch cancel still works because the gate
   * fires in caller methods before `submitFn` runs.
   *
   * To restore parity:
   *   (a) PR `oxide-client` to accept an `interceptor` callback in `submit()`
   *       that owns the final `BatchCall` dispatch — then we route through
   *       `wallet.sendTx` like the rest of the SDK does, OR
   *   (b) Vendor-copy `submit()` inline and split the final
   *       `BatchCall.send({ wait: NO_WAIT })` so we own dispatch ourselves.
   *
   * @param submitFn Caller-supplied function that runs oxide's `submit()` and
   *   returns `{ receipt, ...extra }`. Receipt is from the mined batch tx.
   * @param buildResult Function that transforms `{ receipt, txHash, ...extra }`
   *   into the caller's return shape. `txHash` is `receipt.txHash.toString()`.
   * @param options Optional options including `operationId` (threaded into
   *   `provingProgress.emit*` so `useWithdrawFlow`'s stage-start handler can
   *   patch the storage row's `l2TxHash`) and `sendOptions` (forwarded as
   *   metadata only; `submitAndWait` does not consume them — `submit()` is
   *   expected to receive any equivalent context inside `submitFn`).
   */
  protected submitAndWait<TInit extends { receipt: TxReceipt }, TResult>(
    submitFn: () => Promise<TInit>,
    buildResult: (data: TInit & { txHash: string }) => TResult | Promise<TResult>,
    options?: BaseServiceMethodOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          // Drive oxide's submit() — handles simulate → TEE sign → BatchCall.send
          // → wait internally and returns the mined receipt.
          const result = await submitFn()
          const txHash = result.receipt.txHash.toString()
          return { ...result, txHash }
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          // Emit Mining stage-start AFTER submit() returns, so the txHash is
          // available for `useWithdrawFlow`'s stage-start listener to patch
          // onto the WithdrawalRecord. Then immediately mark Mining complete
          // since the receipt is already in hand.
          provingProgress.emitStageStart(ProvingStage.Mining, options?.operationId, init.txHash)
          this.emitMining()
          provingProgress.emitStageComplete(ProvingStage.Mining, options?.operationId)
          this.emitSuccess(init.txHash)
          return await buildResult(init)
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Helper to send an ExecutionPayload and wait for completion with standardized emit lifecycle.
   * Use this when you need to send a merged payload (multiple calls) via an account's entrypoint.
   *
   * Unlike `sendAndWait`, this method expects the caller to provide a function that returns
   * a receipt directly (since the new API waits by default).
   *
   * @param sendFn Function that sends the payload and returns FieldsOf<TxReceipt>
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   * @param options Optional profiling options
   *
   * @example
   * ```typescript
   * const setupPayload = await this.buildSetupPayload(account, token)
   * return this.sendAndWaitPayload(
   *   async () => account.sendPayload(setupPayload, feePaymentMethod),
   *   (receipt) => ({ txHash: receipt.txHash.toString() }),
   *   {
   *     profile: true,
   *     payloadForProfile: setupPayload,
   *     profileFrom: account.getAddress(),
   *     profileLabel: "setup-payload"
   *   }
   * )
   * ```
   */
  protected sendAndWaitPayload<TResult>(
    sendFn: () => Promise<FieldsOf<TxReceipt>>,
    buildResult: (receipt: FieldsOf<TxReceipt>) => TResult | Promise<TResult>,
    options?: SendAndWaitPayloadOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()

          // Profile if requested
          if (options?.profile && options?.payloadForProfile && options?.profileFrom) {
            this._lastProfileSteps = await this.profilePayload(
              options.payloadForProfile,
              options.profileFrom,
              options.profileLabel,
            )
          }

          this.emitMining()
          const receipt = await sendFn()
          const txHash = receipt.txHash.toString()
          this.emitSuccess(txHash)

          return { receipt, txHash }
        } catch (error) {
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          return await buildResult(init.receipt)
        } catch (error) {
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Profile an ExecutionPayload and log gate counts.
   * Use this for transactions built from merged payloads that go through an account's entrypoint.
   *
   * @param payload - The execution payload to profile
   * @param from - The sender address for profiling context
   * @param label - Optional label for the profile output
   */
  protected async profilePayload(
    payload: ExecutionPayload,
    from: AztecAddress,
    label?: string,
  ): Promise<{ method: string; gateCount: number }[]> {
    const result = await this.wallet.profileTx(payload, {
      from,
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const displayLabel = label ?? payload.calls.map((call) => call.name).join(", ")
    this.logProfileResult(result.executionSteps, displayLabel)

    const steps = result.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    this._lastProfileSteps = steps
    return steps
  }

  /**
   * Profile a TxExecutionRequest and log gate counts.
   * Use this for transactions built manually (e.g., recovery entrypoints)
   * that don't go through ContractFunctionInteraction.
   *
   * @param txRequest - The transaction execution request to profile
   * @param label - Optional label for the profile output
   */
  protected async profileTxRequest(
    txRequest: TxExecutionRequest,
    label?: string,
  ): Promise<{ method: string; gateCount: number }[]> {
    const result = await this.wallet.pxe.profileTx(txRequest, {
      profileMode: "gates",
      skipProofGeneration: true,
      scopes: [txRequest.origin],
    })

    const displayLabel = label ?? txRequest.functionSelector.toString()
    this.logProfileResult(result.executionSteps, displayLabel)

    const steps = result.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    this._lastProfileSteps = steps
    return steps
  }

  /**
   * Helper to send a TxExecutionRequest and wait for completion with standardized emit lifecycle.
   * Use this for transactions that are built manually (e.g., recovery entrypoints with auth witnesses
   * and capsules) that don't go through ContractFunctionInteraction.
   *
   * @param buildFn Function that builds and returns the TxExecutionRequest and any extra data
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   * @param options Optional profiling options
   *
   * @example
   * ```typescript
   * return this.sendAndWaitTxRequest(
   *   async () => {
   *     const txRequest = await this.buildProposeRecoveryTxRequest(params)
   *     return { txRequest }
   *   },
   *   ({ txHash }) => ({ txHash }),
   *   { profile: true, profileLabel: "propose-recovery" }
   * )
   * ```
   */
  protected sendAndWaitTxRequest<TInit extends { txRequest: TxExecutionRequest }, TResult>(
    buildFn: () => Promise<TInit>,
    buildResult: (
      data: Omit<TInit, "txRequest"> & { txHash: string; receipt: TxReceipt },
    ) => TResult | Promise<TResult>,
    options?: SendAndWaitTxRequestOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          const init = await buildFn()

          // Profile if requested
          if (options?.profile) {
            this._lastProfileSteps = await this.profileTxRequest(
              init.txRequest,
              options.profileLabel,
            )
          }

          // Prove the transaction (instrumented with simulating-stage emit)
          const provenTx = await proveTxWithProgress(this.wallet.pxe, init.txRequest, {
            scopes: [init.txRequest.origin],
            senderForTags: init.txRequest.origin,
          })
          const tx = provenTx.toTx()

          // Send the transaction (mining-stage emit lands here, before node.sendTx)
          provingProgress.emitStageStart(ProvingStage.Mining)
          await this.wallet.node.sendTx(await tx)
          const txHash = (await tx).getTxHash().toString()

          return { ...init, txHash }
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          this.emitMining()
          // Use waitForTx to wait for the transaction to be mined
          const receipt = await waitForTx(this.wallet.node, TxHash.fromString(init.txHash), {
            timeout: TESTNET_TIMEOUT,
          })
          provingProgress.emitStageComplete(ProvingStage.Mining)
          this.emitSuccess(init.txHash)
          const { txRequest, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<TInit, "txRequest"> & {
            txHash: string
            receipt: TxReceipt
          })
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }
}

export abstract class ServiceContractBase extends ServiceBase {
  private static registrationPromises: Map<ContractName, Promise<void>> = new Map()

  protected contractService: ContractService
  private deploymentInProgress: Promise<ContractBase | undefined> | null = null
  protected contractAddress: AztecAddress | undefined
  protected contractName: ContractName
  protected contract: ContractBase | undefined
  protected deployer?: Account
  /**
   * Optional TEE signer for services that drive oxide's `submit()` /
   * `withdrawPublished()` flows. Services that don't need it (Paylink,
   * IdentityRegistry, ...) leave it undefined; calling {@link getTeeSigner}
   * on a service without a wired signer throws.
   */
  private _teeSigner?: TeeSigner

  constructor(
    contractName: ContractName,
    wallet: ObsidionWallet,
    contractAddress?: AztecAddress,
    deployer?: Account,
    contractService?: ContractService,
    teeSigner?: TeeSigner,
  ) {
    super(wallet)
    this.contractService = contractService ?? ContractService.getInstance()
    this.contractName = contractName
    this.contractAddress = contractAddress
    this.deployer = deployer
    this._teeSigner = teeSigner

    this.registerContract()
  }

  /**
   * Inject or replace the TEE signer post-construction. Mirrors the relayer
   * `BridgeService.setTeeSigner` pattern — useful when the bridge context
   * (l1Portal / l2Bridge addresses) is only known after the L2 bridge has
   * been deployed and the signer needs to be reified with it.
   */
  public setTeeSigner(teeSigner: TeeSigner): void {
    this._teeSigner = teeSigner
  }

  /**
   * Returns the wired TEE signer, throwing a clear error if none was passed
   * at construction or via {@link setTeeSigner}. Service methods that route
   * through oxide's `submit()` call this; methods that don't need a signer
   * never touch it.
   */
  protected getTeeSigner(): TeeSigner {
    if (!this._teeSigner) {
      throw new Error(
        `[${this.constructor.name}] TEE signer not wired. Pass \`teeSigner\` to the constructor / static \`create(...)\` or call \`setTeeSigner(...)\` before invoking a flow that requires oxide's submit().`,
      )
    }
    return this._teeSigner
  }

  protected getDeployer(): AztecAddress {
    if (!this.deployer) {
      throw new Error("Deployer not initialized")
    }
    return this.deployer.getAddress()
  }

  private registerContract(): void {
    if (ServiceContractBase.registrationPromises.has(this.contractName)) {
      return
    }

    const promise = this.contractService
      .registerContractWithName(this.contractName)
      .catch((error) => {
        console.error(`Error registering contract ${this.contractName}:`, error)
        ServiceContractBase.registrationPromises.delete(this.contractName)
      })

    ServiceContractBase.registrationPromises.set(this.contractName, promise)
  }

  protected async ensureContractsRegistered(): Promise<void> {
    const promise = ServiceContractBase.registrationPromises.get(this.contractName)
    if (promise) {
      await promise
    }
  }

  public async getContractAddress(): Promise<AztecAddress> {
    if (this.contractAddress) {
      return this.contractAddress
    }

    if (!this.contractAddress) {
      this.contractAddress = await this.contractService.getContractAddress(this.contractName)
      if (!this.contractAddress) {
        throw new Error(`Contract address not found for contract ${this.contractName}`)
      }
    }
    return this.contractAddress
  }

  protected async getContract(address?: AztecAddress): Promise<ContractBase> {
    if (this.contract) {
      await this.ensureContractsRegistered()
      return this.contract
    }

    let contract: ContractBase
    if (address) {
      contract = await this.contractService.getContractWithArtifactAndAddress(
        address,
        this.wallet,
        await this.contractService.getArtifactForContract(this.contractName),
      )
    } else {
      contract = await this.contractService.getContract(this.contractName, this.wallet)
    }

    if (!contract) {
      throw new Error(`Failed to get contract ${this.contractName}`)
    }

    this.contract = contract

    await this.ensureContractsRegistered()
    return contract
  }

  protected async deployContract(
    args: any[],
    options?: DeployOptions,
    instantiation?: DeployInstantiationOptions,
  ): Promise<ContractBase | undefined> {
    if (this.deploymentInProgress) {
      console.log(`Deployment for contract ${this.contractName} already in progress, waiting...`)
      return this.deploymentInProgress
    }

    this.deploymentInProgress = this.deployContractInternal(args, options, instantiation)

    return await this.deploymentInProgress
  }

  private async deployContractInternal(
    args: any[],
    options?: DeployOptions,
    instantiation?: DeployInstantiationOptions,
  ): Promise<ContractBase | undefined> {
    console.debug(`deploying contract ${this.contractName}...`)

    try {
      const artifact = await this.contractService.getArtifactForContract(this.contractName)

      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultSendOptions(this.getDeployer())

      // Update internal address and store in ContractService
      const deployed = await Contract.deploy(
        this.wallet,
        artifact,
        args,
        undefined,
        instantiation,
      ).send(defaultOptions)
      this.contract = deployed.contract
      this.contractAddress = this.contract.address

      await this.contractService.setContractAddress(this.contractName, this.contract.address)

      return this.contract
    } catch (error) {
      console.error(`Error deploying contract ${this.contractName}:`, error)
      throw error
    } finally {
      this.deploymentInProgress = null
    }
  }
}
