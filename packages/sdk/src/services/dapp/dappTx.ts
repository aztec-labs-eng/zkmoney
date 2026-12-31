/**
 * A dapp's transaction, sent the way every zk.money transaction goes: sponsored by the ClaimFPC.
 *
 * A dapp hands the wallet an aztec.js `ExecutionPayload`. zk.money accounts hold no fee juice, so
 * the ClaimFPC dispatches the dapp's calls and `msg_sender` of each top-level call is the FPC.
 * Each authorization the calls ask for (aztec-nr `authorize_once` emits a `CallAuthorizationRequest`
 * offchain effect) becomes an intent. The user signs the intent list once, with one passkey prompt.
 *
 * `planDappTx` finds every authorization in a sponsored-shape simulation with the user's account
 * stubbed, and describes each one (contract, function by selector, caller, decoded arguments) for
 * the approval screen. It also checks the batch limits and refuses what the pipeline cannot send,
 * all before the passkey. `sendDappTx` signs exactly the planned list. A simulation of the signed
 * batch then finds the Oxide token the calls move. It carries a seed capsule for every candidate token, because the token's note
 * creation reads one. When one token moves, the batch rides the TEE pipeline as `outerCall`
 * operations, so the enclave signs the notes. When none moves, it is a plain sponsored batch. A
 * batch that moves two tokens is refused: the TEE pipeline signs for one token per batch.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import {
  type AuthWitness,
  CallAuthorizationRequest,
  computeAuthWitMessageHash,
} from "@aztec-labs/aztec.js/authorization"
import {
  type Contract,
  type ContractFunctionInteraction,
  NO_WAIT,
} from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  type ContractArtifact,
  countArgumentsSize,
  decodeEachFromAbi,
  findFunctionAbiBySelector,
  type FunctionCall,
  type FunctionSelector,
} from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import { collectOffchainEffects, ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { buildSeedCapsule } from "@oxide/oxide-client/capsules.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"

import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { collectAccountingEffects, type Operation } from "../../oxide/index.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../feePaymentMethod/index.js"
import { claimFpcSponsoredFee } from "../../feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import {
  INTENT_HASHES_LEN,
  MAX_SPONSORED_CALLS,
} from "../../feePaymentMethod/claimFpc/sponsoredCall.js"
import {
  type ClaimSponsorContext,
  authorizeSponsoredBatch,
  chainInfoFields,
  registerSponsorFpc,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import type { ContractService } from "@obsidion/contracts"
import { buildSponsoredTeeOperation } from "../tee/sponsoredTeeOperation.js"

/**
 * One dapp call as a batch item that the TEE pipeline can give capsules to. The pipeline only calls
 * `with` and `request`, so this stands in for the `ContractFunctionInteraction` it expects.
 */
export class DappCallInteraction {
  constructor(
    private readonly call: FunctionCall,
    private readonly authWitnesses: AuthWitness[] = [],
    private readonly capsules: Capsule[] = [],
  ) {}

  /** The same call with more capsules and witnesses, as `ContractFunctionInteraction.with` does. */
  with(extra: { capsules?: Capsule[]; authWitnesses?: AuthWitness[] }): DappCallInteraction {
    return new DappCallInteraction(
      this.call,
      [...this.authWitnesses, ...(extra.authWitnesses ?? [])],
      [...this.capsules, ...(extra.capsules ?? [])],
    )
  }

  request(): Promise<ExecutionPayload> {
    return Promise.resolve(new ExecutionPayload([this.call], this.authWitnesses, this.capsules))
  }

  /** As the pipeline's interaction type. */
  asInteraction(): ContractFunctionInteraction {
    return this as unknown as ContractFunctionInteraction
  }
}

export interface DappTxContext {
  wallet: ObsidionWallet
  contractService: ContractService
  account: ObsidionAccount
  sponsor: ClaimSponsorContext
  /** The Oxide tokens a dapp call may move. */
  tokens: Contract[]
  /** The co-signer of a token's notes. */
  teeSignerOf: (token: Contract) => Promise<RegisteredTeeSigner>
}

export class DappTxRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DappTxRefusedError"
  }
}

/**
 * The ClaimFPC batch: `sponsor` on a rail the account subscribes to, or `subscribe` with the rail's
 * gate witnesses on the account's first sponsored transaction, as `sendTokenSponsored` does.
 */
function sponsorPayload(
  sponsor: ClaimSponsorContext,
  opts: Parameters<typeof buildClaimSponsorPayload>[0],
): Promise<ExecutionPayload> {
  const gate = sponsor.subscribe?.gate
  return gate ? buildClaimSubscribePayload({ ...opts, gate }) : buildClaimSponsorPayload(opts)
}

function assertSendable(payload: ExecutionPayload) {
  if (payload.calls.length === 0) throw new DappTxRefusedError("the dapp sent no calls")
  if (payload.feePayer) throw new DappTxRefusedError("a dapp cannot choose the fee payer")
  if (payload.extraHashedArgs.length > 0) {
    throw new DappTxRefusedError("dapp calls with extra hashed args are not supported")
  }
}

/** A call or an authorization as the approval screen shows it. */
export interface DescribedCall {
  contract: string
  /** The artifact's name, when the wallet knows the contract's class. */
  contractName?: string
  selector: string
  /** The function whose selector matches, from the artifact; never the dapp's label. */
  functionName?: string
  /** Each argument, decoded by the artifact's ABI when known, else the raw fields. */
  args: { name: string; value: string }[]
  /** The exact fields the call or authorization carries: decoding can hide some (an Option's
   *  unused value, a bool's encoding), so the approval shows these too. */
  fields: string[]
}

/** One authorization the user signs: who may call what, on whose contract. */
export interface DescribedAuthorization extends DescribedCall {
  /** The caller the authorization admits: the FPC for a top-level call, the calling contract else. */
  caller: string
}

export interface DappTxPlan {
  intents: Fr[]
  calls: DescribedCall[]
  authorizations: DescribedAuthorization[]
  /** The ox token whose authorization the calls ask for, if any. */
  spends?: Contract
}

/** A decoded ABI value as text, with every nested field: bigints, addresses, arrays, structs. */
function show(v: unknown): string {
  if (typeof v === "bigint") return v.toString()
  if (Array.isArray(v)) return `[${v.map(show).join(", ")}]`
  if (v && typeof v === "object") {
    if ((v as object).toString !== Object.prototype.toString) return String(v)
    return `{ ${Object.entries(v)
      .map(([k, x]) => `${k}: ${show(x)}`)
      .join(", ")} }`
  }
  return JSON.stringify(v)
}

/**
 * The artifact of the class the contract runs now. The node reports the current class (after any
 * upgrade); the PXE's store has the artifact only if the class was registered.
 */
async function artifactOf(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<ContractArtifact | undefined> {
  const instance = await wallet.node.getContract(address)
  if (!instance) return undefined
  return wallet.pxe.getContractArtifact(instance.currentContractClassId)
}

/** Names a call by the selector that runs, and decodes its arguments with the artifact's ABI. */
export async function describeCall(
  wallet: ObsidionWallet,
  to: AztecAddress,
  selector: FunctionSelector,
  args: Fr[],
): Promise<DescribedCall> {
  const artifact = await artifactOf(wallet, to).catch(() => undefined)
  const fn = artifact ? await findFunctionAbiBySelector(artifact, selector) : undefined
  let decoded: { name: string; value: string }[] | undefined
  // Only a decoding that consumes exactly the signed fields may stand for them.
  if (fn && countArgumentsSize(fn) === args.length) {
    try {
      const values = decodeEachFromAbi(
        fn.parameters.map((p) => p.type),
        args,
      )
      decoded = fn.parameters.map((p, i) => ({ name: p.name, value: show(values[i]) }))
    } catch {
      decoded = undefined
    }
  }
  return {
    contract: to.toString(),
    contractName: artifact?.name,
    selector: selector.toString(),
    functionName: fn?.name,
    args: decoded ?? args.map((a, i) => ({ name: `field ${i}`, value: a.toString() })),
    fields: args.map((a) => a.toString()),
  }
}

/** An offchain effect as the simulation reports it: the emitting contract and its fields. */
export interface OffchainEffect {
  contractAddress: AztecAddress
  data: Fr[]
}

/**
 * The authorizations the calls ask the user for, from aztec-nr's `CallAuthorizationRequest`
 * offchain effects: each one's intent, once, and its description. Other effects are skipped. An
 * authorization for any other account is refused: this wallet signs only for the user.
 */
export async function readAuthorizations(
  effects: readonly OffchainEffect[],
  user: AztecAddress,
  chainInfo: { chainId: Fr; version: Fr },
  describe: (to: AztecAddress, selector: FunctionSelector, args: Fr[]) => Promise<DescribedCall>,
): Promise<{ intents: Fr[]; authorizations: DescribedAuthorization[] }> {
  const intents: Fr[] = []
  const authorizations: DescribedAuthorization[] = []
  for (const effect of effects) {
    let request: CallAuthorizationRequest
    try {
      request = await CallAuthorizationRequest.fromFields(effect.data)
    } catch {
      continue // another kind of offchain effect
    }
    if (!request.onBehalfOf.equals(user)) {
      throw new DappTxRefusedError(
        `a call asks ${request.onBehalfOf.toString()} for an authorization this wallet cannot give`,
      )
    }
    const intent = await computeAuthWitMessageHash(
      { consumer: effect.contractAddress, innerHash: request.innerHash },
      chainInfo,
    )
    if (intents.some((i) => i.equals(intent))) continue
    intents.push(intent)
    authorizations.push({
      ...(await describe(effect.contractAddress, request.functionSelector, request.args)),
      caller: request.msgSender.toString(),
    })
  }
  return { intents, authorizations }
}

/** A token's accounting effects in a simulation, as `collectAccountingEffects` reads them. */
type Accounting = Pick<
  ReturnType<typeof collectAccountingEffects>,
  "nullifiedNotes" | "createdNotes" | "withdrawals" | "deposits"
>

/**
 * The tokens the calls move, and whether any of them leaves for L1, from the simulation's
 * accounting effects. `collect` throws for a token the calls never touched.
 */
export function tokensMoved<T extends { address: AztecAddress }>(
  tokens: readonly T[],
  offchainEffects: Parameters<typeof collectAccountingEffects>[1],
  collect: (
    token: AztecAddress,
    effects: typeof offchainEffects,
  ) => Accounting = collectAccountingEffects,
): { moved: T[]; withdraws: boolean } {
  const moved: T[] = []
  let withdraws = false
  for (const t of tokens) {
    let c: Accounting
    try {
      c = collect(t.address, offchainEffects)
    } catch (err) {
      if (String(err).includes("No accounting effects found")) continue
      throw err
    }
    if (c.withdrawals.length > 0) withdraws = true
    if (
      c.nullifiedNotes.length + c.createdNotes.length + c.withdrawals.length + c.deposits.length >
      0
    )
      moved.push(t)
  }
  return { moved, withdraws }
}

/** The one token a batch moves, if any: the TEE pipeline signs for one token per batch. */
export function singleToken<T>(moved: readonly T[]): T | undefined {
  if (moved.length > 1) {
    throw new DappTxRefusedError("a dapp transaction may move one Oxide token, not several")
  }
  return moved[0]
}

/**
 * Refuses a batch the current ClaimFPC cannot send: one with no authorization to bind the user,
 * more intents than it holds, or more calls than a sponsored batch takes. The batch is the
 * account's `authorize_intents`, the dapp's calls, and `publish_da` when a token moves.
 */
export function checkBatch(intents: number, dappCalls: number, movesToken: boolean): void {
  if (intents === 0) {
    // A sponsored batch binds the user only through a signed intent list, and the account stores
    // each list once: an empty list would be the same all-zero list every time.
    throw new DappTxRefusedError(
      "the calls ask you for no authorization, so zk.money cannot bind the sponsored batch to you",
    )
  }
  if (intents > INTENT_HASHES_LEN) {
    throw new DappTxRefusedError(
      `the calls ask for ${intents} authorizations; a zk.money transaction holds ${INTENT_HASHES_LEN}`,
    )
  }
  const batchCalls = 1 + dappCalls + (movesToken ? 1 : 0)
  if (batchCalls > MAX_SPONSORED_CALLS) {
    throw new DappTxRefusedError(
      `the transaction needs ${batchCalls} calls; a sponsored zk.money batch holds ${MAX_SPONSORED_CALLS}`,
    )
  }
}

/**
 * Finds and describes every authorization the dapp's calls ask the user for, and checks that the
 * batch can be sent, all before the user is asked to sign.
 *
 * The calls run in the sponsored shape, so each top-level call sees the FPC as `msg_sender` and each
 * nested call sees its calling contract. The user's account is stubbed, so every authorization
 * passes, and aztec-nr's `authorize_once` reports each request as an offchain effect whose fields
 * (`CallAuthorizationRequest.fromFields` checks them against the hash) say who may call what.
 */
export async function planDappTx(
  ctx: DappTxContext,
  payload: ExecutionPayload,
): Promise<DappTxPlan> {
  assertSendable(payload)
  const { wallet, account, sponsor } = ctx
  const user = account.getAddress()
  const paying = sponsoredAccounts(sponsor, user)
  const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
  const probe = await sponsorPayload(sponsor, {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact,
    railId: sponsor.railId,
    policy: sponsor.policy,
    ...paying.args,
    innerCalls: payload.calls,
    // The FPC reads an intent capsule; the stubbed account never checks the list.
    intentHashes: [Fr.random()],
    extraCapsules: [...payload.capsules, ...ctx.tokens.map((t) => buildSeedCapsule(t.address))],
  })
  const sim = await wallet.simulateWithStubbedAccounts(probe, {
    stubbed: paying.scopes,
    additionalScopes: paying.scopes,
    sendMessagesAs: user,
    fee: claimFpcSponsoredFee(sponsor.policy, payload.calls),
  })
  const { intents, authorizations } = await readAuthorizations(
    collectOffchainEffects(sim.privateExecutionResult),
    user,
    await chainInfoFields(wallet),
    (to, selector, args) => describeCall(wallet, to, selector, args),
  )
  // A contract may spend its own notes, with no authorization of the user's, so the tokens the
  // calls move come from their accounting effects.
  const { moved, withdraws } = tokensMoved(ctx.tokens, sim.offchainEffects)
  if (withdraws) {
    throw new DappTxRefusedError(
      "dapp transactions that withdraw an ox token to L1 are not supported",
    )
  }
  const spends = singleToken(moved)
  checkBatch(intents.length, payload.calls.length, !!spends)

  const calls = await Promise.all(
    payload.calls.map((c) => describeCall(wallet, c.to, c.selector, c.args)),
  )
  return { intents, calls, authorizations, spends }
}

/**
 * The `sendTx` options every dapp send shares: its kind, the caller's Operation id, the hash
 * callback as a string, and `NO_WAIT` when the dapp asked to return at submit.
 */
export function dappSendOptions(opts: {
  onTxHash?: (txHash: string) => Promise<void>
  operationId?: string
  noWait?: boolean
}) {
  const { onTxHash } = opts
  return {
    kind: "send" as const,
    operationId: opts.operationId,
    onTxHash: onTxHash ? (h: { toString(): string }) => onTxHash(h.toString()) : undefined,
    ...(opts.noWait ? { wait: NO_WAIT } : {}),
  }
}

/**
 * Signs exactly the plan's intents (one passkey prompt), finds the Oxide token the calls move, and
 * sends them in a sponsored batch. The dapp's own authwits are not used: the intents cover them.
 */
export async function sendDappTx(
  ctx: DappTxContext,
  payload: ExecutionPayload,
  plan: DappTxPlan,
  opts: {
    signal?: AbortSignal
    onTxHash?: (txHash: string) => Promise<void>
    /** The caller's Operation: the proof reports its stages under this id. */
    operationId?: string
    /** `NO_WAIT` returns at submit, as aztec.js `sendTx` does. */
    noWait?: boolean
  } = {},
): Promise<{ txHash: string; blockNumber?: number; token?: Contract }> {
  assertSendable(payload)
  const { wallet, contractService, account, sponsor } = ctx
  const user = account.getAddress()
  const paying = sponsoredAccounts(sponsor, user)
  const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
  const chainInfo = await chainInfoFields(wallet)
  const intents = plan.intents
  const authorized = await authorizeSponsoredBatch(
    wallet,
    contractService,
    sponsor,
    user,
    account.getAuthProvider(),
    intents,
    chainInfo,
    opts.signal,
  )

  const innerCalls = [authorized.accountCall.call, ...payload.calls]
  const plain = (extraCapsules: Capsule[]) =>
    sponsorPayload(sponsor, {
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact,
      railId: sponsor.railId,
      policy: sponsor.policy,
      ...paying.args,
      innerCalls,
      classWitnesses: [authorized.accountCall.classWitness, ...payload.calls.map(() => undefined)],
      intentHashes: authorized.intentHashes,
      combinedAuthWitness: authorized.combinedAuthWitness,
      extraCapsules,
    })
  const fee = claimFpcSponsoredFee(sponsor.policy, innerCalls)

  // The signed batch, simulated with a seed capsule for each candidate token: which token moves?
  const probe = await plain([
    ...payload.capsules,
    ...ctx.tokens.map((t) => buildSeedCapsule(t.address)),
  ])
  const sim = await wallet.simulateTx(probe, {
    from: NO_FROM,
    sendMessagesAs: user,
    additionalScopes: paying.scopes,
    fee,
  })
  const { moved, withdraws } = tokensMoved(ctx.tokens, sim.offchainEffects)
  if (withdraws) {
    throw new DappTxRefusedError(
      "dapp transactions that withdraw an ox token to L1 are not supported",
    )
  }
  const token = singleToken(moved)

  let sent
  if (token) {
    const operations: Operation[] = payload.calls.map((call) => ({
      kind: "outerCall" as const,
      interaction: new DappCallInteraction(call).asInteraction(),
    }))
    const op = await buildSponsoredTeeOperation(
      { wallet, node: wallet.node as never },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        tokenContract: token,
        signer: await ctx.teeSignerOf(token),
        operations,
        buildOperationCall: (o, capsules) => {
          if (o.kind !== "outerCall") throw new Error(`unexpected operation kind ${o.kind}`)
          const base = o.interaction as unknown as DappCallInteraction
          return base.with({ capsules: [...payload.capsules, ...capsules] }).asInteraction()
        },
        resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: payload.calls.map(() => undefined),
        ...authorized,
        gate: sponsor.subscribe?.gate,
      },
    )
    sent = await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      ...dappSendOptions(opts),
    })
  } else {
    sent = await wallet.sendTx(await plain(payload.capsules), {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: paying.scopes,
      fee,
      ...dappSendOptions(opts),
    })
  }
  const result = sent as {
    txHash?: { toString(): string }
    receipt?: { txHash?: { toString(): string }; blockNumber?: number }
  }
  const receipt = result.receipt
  const txHash = (result.txHash ?? receipt?.txHash)?.toString()
  if (!txHash) throw new Error("the dapp transaction returned no tx hash")
  return { txHash, blockNumber: receipt?.blockNumber, token }
}
