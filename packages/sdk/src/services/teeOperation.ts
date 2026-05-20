import {
  BatchCall,
  Contract,
  ContractFunctionInteraction,
  toSimulateOptions,
} from "@aztec/aztec.js/contracts"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Capsule } from "@aztec/stdlib/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { EthAddress } from "@aztec/foundation/eth-address"
import { type ViemClient } from "@aztec/ethereum/types"
import type { Hex } from "viem"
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
import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import { TEEPortalContract } from "@oxide/l1-contracts/tee_portal.js"
import {
  type SpendMetadataResolver,
  buildTokenOperation,
  collectTokenEffects,
  type L2SubmitContext,
  type Operation,
} from "../oxide/index.js"
import { getWithdrawContentHash } from "@oxide/tee/oxide/content_hash.js"
import {
  TEEMetadata,
  type DepositClaim,
  type OutboxExit,
  type TeeSigner,
} from "@oxide/tee/types.js"

// Re-export `TeeSigner` from the SDK barrel so front-core / mobile callers
// can consume it without depending on `@oxide/tee` directly. Per the
// project memory, `sdk-mobile` only forwards the SDK barrel — no subpath
// imports — so this re-export is the supported integration point.
export type { TeeSigner }

/**
 * Default network timeout for `RemoteTeeSigner.connect()` and subsequent
 * RPCs when callers don't override. The oxide vendor default is 60s, which
 * is too long for a UI bootstrap on the critical path of the asset screen.
 * Backend / script callers that want the longer ceiling can pass
 * `opts.timeoutMs` explicitly.
 */
const DEFAULT_TEE_SIGNER_TIMEOUT_MS = 10_000

export interface LoadTeeSignerOptions {
  /** Override the connect + per-RPC timeout. Defaults to 10s. */
  timeoutMs?: number
}

/**
 * Internal helper that takes a pre-built {@link TEEPortalContract} and
 * connects a {@link RemoteTeeSigner} against the supplied enclave URL.
 *
 * Used by the public {@link loadTeeSigner} and exposed only for tests that
 * want to inject a fully-mocked portal without going through the
 * `TEEPortalContract` constructor.
 *
 * Not re-exported from the package barrel.
 */
export async function _loadTeeSignerFromPortal(
  url: string,
  portal: TEEPortalContract,
  opts?: LoadTeeSignerOptions,
): Promise<TeeSigner> {
  return await RemoteTeeSigner.connect(url, portal, {
    timeoutMs: opts?.timeoutMs ?? DEFAULT_TEE_SIGNER_TIMEOUT_MS,
  })
}

/**
 * Connect a {@link RemoteTeeSigner} that signs against the enclave at `url`,
 * cross-checking the enclave's boot attestation against the on-chain TEE
 * binding registered in the L1 `TEEPortal` at `portalAddress`.
 *
 * Throws when:
 *   - the binding does not exist (TEE never registered)
 *   - the binding's PCR0 is not in the portal's approved set
 *   - the attestation's `(grumpkin pubkey, x25519 pubkey)` do not match
 *     the binding's keys
 *   - the underlying HTTP `getAttestation` call times out or rejects
 *
 * NOTE: the full Nitro COSE_Sign1 attestation is NOT re-verified client-side
 * by `connect()`. That verification was done L1-side at register-enclave
 * time; the client trusts the on-chain binding as the integrity root and
 * cross-checks the live attestation's keys against it. This is the intended
 * threat model — see the testnet TEE wiring plan for the trade-offs.
 *
 * @param url           Enclave HTTP proxy endpoint (e.g.
 *                      `http://127.0.0.1:8080/rpc` for local dev or the EC2
 *                      proxy URL for testnet).
 * @param portalAddress L1 `TEEPortal` contract address (typically sourced
 *                      from `ContractService.getL1Addresses().portal`).
 * @param viemClient    Read-capable viem client targeting the L1 chain.
 * @param opts          Optional timeout override; defaults to 10s.
 */
export async function loadTeeSigner(
  url: string,
  portalAddress: Hex | EthAddress,
  viemClient: ViemClient,
  opts?: LoadTeeSignerOptions,
): Promise<TeeSigner> {
  const portal = new TEEPortalContract(viemClient, portalAddress)
  return await _loadTeeSignerFromPortal(url, portal, opts)
}

/**
 * Dedupe `AztecAddress[]` by stringified hex. Object-identity dedupe would
 * miss two `AztecAddress` instances built from the same hex (each call to
 * `AztecAddress.fromString(...)` returns a fresh object), so callers (this
 * module and `sendAndWait` in `ServiceBase.ts`) canonicalize via
 * `.toString()` before keying.
 */
export function dedupeByAddressString(addrs: AztecAddress[]): AztecAddress[] {
  return Array.from(new Map(addrs.map((a) => [a.toString(), a])).values())
}

/**
 * Sidecar options returned alongside the assembled {@link BatchCall} from
 * {@link buildTeeOperation}. `BatchCall` has no `.with()` method, so the caller
 * receives `fee` and `additionalScopes` here and is responsible for merging
 * them into the final `.send(...)` options.
 *
 * INVARIANT: `fee` must NOT include `gasSettings` — only `paymentMethod`. The
 * shallow-merge contract in `sendAndWait` relies on this: caller-provided
 * `gasSettings` survives a `{ ...callerFee, ...initFee }` merge precisely
 * because the helper does not overwrite that sub-key. If a future revision
 * needs to set `gasSettings` here, switch `sendAndWait`'s merge to an explicit
 * per-sub-key deep merge.
 */
export interface BuildTeeOperationSendOpts {
  fee?: { paymentMethod: FeePaymentMethod }
  additionalScopes?: AztecAddress[]
}

/**
 * Result returned by {@link buildTeeOperation}. The function builds, simulates,
 * collects token effects, runs the TEE signing pipeline, and assembles the real
 * `BatchCall` — but does NOT dispatch. Callers route the returned `batchCall`
 * through `sendAndWait` (which itself goes through `wallet.sendTx`) so the
 * full pipeline (proving-progress emits, withProvingScope, pendingTxStore,
 * cancel) fires for TEE flows.
 */
export interface BuildTeeOperationResult {
  batchCall: BatchCall
  sendOpts: BuildTeeOperationSendOpts
}

/**
 * Validate that the caller supplied a `resolveSpendMetadata` resolver on the
 * options bag. Throws a uniform error referencing the call-site label and the
 * two production-grade resolver factories.
 *
 * Used by every public method that ultimately dispatches through
 * {@link buildTeeOperation} with nullifying operations (transfer, withdraw,
 * paylink deposit). The TEE pipeline needs a resolver to hydrate nullified
 * notes into the spend metadata the signer attests over — calling
 * `buildTeeOperation` without one would throw deep inside the helper at a
 * less actionable point.
 */
export function requireSpendMetadataResolver(
  options: { resolveSpendMetadata?: SpendMetadataResolver },
  callerLabel: string,
): SpendMetadataResolver {
  const resolver = options.resolveSpendMetadata
  if (!resolver) {
    throw new Error(
      `[${callerLabel}] \`resolveSpendMetadata\` is required: the TEE dispatch helper needs a resolver to hydrate nullified notes for signing. Pass \`accountManager.makeSpendMetadataResolver()\` (ObsidionAccount) or \`buildSpendMetadata\`-backed resolver (Schnorr fixtures).`,
    )
  }
  return resolver
}

/**
 * Build, simulate, sign, and assemble a batched operation against one token as a
 * single tx, returning a ready-to-dispatch `BatchCall` plus side data. The
 * caller owns dispatch (so `wallet.sendTx` runs and the full
 * proving-progress / persist / cancel pipeline fires).
 *
 * For the `Operation` variants this helper batches (`claim` / `transfer` /
 * `withdraw` / `outerCall`), see the canonical type definition at
 * `src/oxide/l2_operations.ts` — in particular the `outerCall` JSDoc, which
 * documents the cross-contract dispatch contract (no `from` field,
 * `additionalScopes` for outer-contract-owned notes, etc.).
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
 *     shallow-merge contract in `sendAndWait` relies on this.
 *   - `tokenOperation` and `signOutput` are nullifier-material-bearing
 *     objects: kept local to this function and never returned. Callers must
 *     not log, persist, or propagate them beyond the immediate dispatch site.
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
    additionalScopes: argsAdditionalScopes,
  } = args
  if (operations.length === 0) {
    throw new Error("buildTeeOperation called with no operations")
  }

  const { wallet, node, paymentMethod } = ctx
  const fee = paymentMethod ? { paymentMethod } : undefined

  // Union `args.additionalScopes` with the per-op `additionalScopes` carried
  // by `outerCall` operations. Both feed the sim's key-validation oracle and
  // the returned `sendOpts.additionalScopes` (so the caller's `.send()` sees
  // the same scope set the sim was attested against). Dedupe by address
  // string so the same scope passed via both paths doesn't double-list.
  const additionalScopes = dedupeByAddressString([
    ...(argsAdditionalScopes ?? []),
    ...operations.flatMap((op) =>
      op.kind === "outerCall" && op.additionalScopes ? op.additionalScopes : [],
    ),
  ])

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
  // Destructure scalar fields immediately so the closures below capture
  // small locals instead of the full secret-bearing objects. Defense-in-depth
  // against accidental serialization in error-reporting paths — the load-
  // bearing security improvement is the API-boundary narrowing (these objects
  // no longer leave the function via the return type).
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
  const { signatures, requiredNullifiers, teeNotes, exitMessageHashes, exitSignatures } = signOutput
  const { createdNotes } = tokenOperation
  const opAnchorBlockHeader = tokenOperation.anchorBlockHeader

  // 4. Build + run the real send.
  // Real signature capsules cover post-squash insertions; dummies cover transient pairs.
  const sigCapsules = await Promise.all(
    createdNotes.map(async (note, j) => {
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
      const sig = exitSignatures[k]!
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
            await opAnchorBlockHeader.hash(),
          ),
        ),
        buildTeeExitMessageHashesCapsule(tokenContract.address, exitMessageHashes),
      ],
    }),
  )

  return {
    batchCall: new BatchCall(wallet, realBatchCalls),
    sendOpts: { fee, additionalScopes },
  }
}
