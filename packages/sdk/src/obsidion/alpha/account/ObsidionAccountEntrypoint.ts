import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import {
  Capsule,
  ExecutionPayload,
  HashedValues,
  TxContext,
  TxExecutionRequest,
} from "@aztec/stdlib/tx"
import { ChainInfo, EntrypointInterface } from "@aztec/entrypoints/interfaces"
import { CAPSULE_SLOT } from "../../../utils/constants.js"
import { logger } from "../../../utils/logger.js"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { encodeArguments, FunctionAbi, FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { DomainSeparator } from "@aztec/constants"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

export const DEFAULT_CHAIN_ID = L1_CHAIN_ID.LOCAL
export const DEFAULT_VERSION = 1

const INTENT_HASHES_LEN = 4

type EntrypointType =
  | "entrypoint"
  | "entrypoint_with_intent"
  | "entrypoint_setup"
  | "entrypoint_setup_with_intent"

export interface AlphaSetupParams {
  pubkeyX: Buffer
  pubkeyY: Buffer
}

export interface AlphaEntrypointOptions extends DefaultAccountEntrypointOptions {
  isSetup: boolean
  setupParams?: AlphaSetupParams
}

export class ObsidionAccountEntrypoint implements EntrypointInterface {
  constructor(
    private address: AztecAddress,
    private authProvider: AlphaAuthProvider,
    private chainId: number = DEFAULT_CHAIN_ID,
    private version: number = DEFAULT_VERSION,
  ) {}

  setAuthProvider(authProvider: AlphaAuthProvider) {
    this.authProvider = authProvider
  }

  async createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    chainInfo: ChainInfo,
    options: AlphaEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    const { isSetup, setupParams } = options
    const { calls, authWitnesses, capsules, extraHashedArgs } = exec
    const { cancellable, txNonce, feePaymentMethodOptions } = options

    // Build a fresh capsules list for THIS request instead of mutating the
    // caller's `exec.capsules`. `sendTx` reuses the same `ExecutionPayload`
    // across pre-simulation and prove; mutating it here makes the pre-sim's
    // intent capsule leak into the prove request, where PXE's transient
    // capsule lookup (`.find()`, first match wins) returns the stale one
    // while `entrypoint_with_intent`'s ABI param has the up-to-date hashes.
    // `verify_private_authwit` then queries the wrong slot and the note
    // lookup fails.
    let requestCapsules: Capsule[] = [...capsules]

    // Defensive: setup txs (entrypoint_setup / entrypoint_setup_with_intent)
    // MUST NOT be cancellable — the cancel nullifier path is not wired into
    // the setup branch, and the wallet caller should never set both flags.
    // Force the bit off here so a future caller bug cannot smuggle
    // `cancellable=true` into a setup entrypoint ABI arg list.
    const effectiveCancellable = isSetup ? false : !!cancellable

    const appEncodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)
    const appEncodedCallsHash = await appEncodedCalls.hash()

    const hasIntents = authWitnesses.length > 0
    const entrypointType = this.getEntrypointType(hasIntents, isSetup)

    let payloadHash: Fr
    let entrypointHashedArgs: HashedValues
    let abi: FunctionAbi

    if (hasIntents) {
      const intentHashes = this.buildIntentHashes(authWitnesses)

      abi = this.getEntrypointWithIntentAbi(entrypointType)
      const abiArgs = this.buildArgsWithIntent(
        appEncodedCalls,
        feePaymentMethodOptions,
        intentHashes,
        effectiveCancellable,
        isSetup,
        setupParams,
      )

      const encodedArgs = encodeArguments(abi, abiArgs)
      entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)

      requestCapsules = this.withEntrypointIntentCapsule(
        requestCapsules,
        new Capsule(this.address, new Fr(CAPSULE_SLOT), [appEncodedCallsHash, ...intentHashes]),
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, ...intentHashes],
        DomainSeparator.SIGNATURE_PAYLOAD,
      )
    } else {
      abi = this.getEntrypointAbi(entrypointType)
      const abiArgs = this.buildArgs(
        appEncodedCalls,
        feePaymentMethodOptions,
        effectiveCancellable,
        isSetup,
        setupParams,
      )
      const encodedArgs = encodeArguments(abi, abiArgs)
      entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)
      payloadHash = appEncodedCallsHash
    }

    const combinedPayloadAuthWitness = await this.authProvider.createAuthWit(payloadHash)

    const txContext = new TxContext(this.chainId, this.version, gasSettings)

    return TxExecutionRequest.from({
      firstCallArgsHash: entrypointHashedArgs.hash,
      origin: this.address,
      functionSelector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
      txContext,
      argsOfCalls: [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs],
      authWitnesses: [...authWitnesses, combinedPayloadAuthWitness],
      capsules: requestCapsules,
      salt: Fr.random(),
    })
  }

  private buildArgs(
    appEncodedCalls: EncodedAppEntrypointCalls,
    feePaymentMethodOptions: any,
    cancellable: boolean,
    isSetup: boolean,
    setupParams?: AlphaSetupParams,
  ): any[] {
    const baseArgs = [appEncodedCalls, feePaymentMethodOptions, cancellable]

    if (isSetup) {
      if (!setupParams) {
        throw new Error("Setup params required for setup tx but not provided.")
      }
      return [...baseArgs, Array.from(setupParams.pubkeyX), Array.from(setupParams.pubkeyY)]
    }

    return baseArgs
  }

  private buildArgsWithIntent(
    appEncodedCalls: EncodedAppEntrypointCalls,
    feePaymentMethodOptions: any,
    intentHashes: Fr[],
    cancellable: boolean,
    isSetup: boolean,
    setupParams?: AlphaSetupParams,
  ): any[] {
    const baseArgs = [appEncodedCalls, feePaymentMethodOptions, intentHashes, cancellable]

    if (isSetup) {
      if (!setupParams) {
        throw new Error("Setup params required for setup tx but not provided.")
      }
      return [...baseArgs, Array.from(setupParams.pubkeyX), Array.from(setupParams.pubkeyY)]
    }

    return baseArgs
  }

  /**
   * Build the fixed-length `intent_hashes` array: the real per-authwit request
   * hashes followed by padding. The first free padding slot carries a fresh
   * random value so the per-intent marker the account writes lands at a
   * different storage slot on every build.
   *
   * Why the random padding is safe: the marker slot, the membership-checked
   * intent capsule, the signed payload hash, and the entrypoint ABI argument
   * are all derived from THIS one array within a single request build, so
   * randomizing a padding slot moves them together and preserves membership of
   * the real authwit hashes (the consumer only asserts its inner hash is a
   * member, not that padding is zero). The value never enters the parked-prove
   * canonical key — the same property the existing per-build `salt: Fr.random()`
   * already relies on. The pre-simulation and prove builds get different
   * diversifiers, but each request is built with a fresh capsule list and
   * `withEntrypointIntentCapsule` displaces any prior intent capsule at the
   * slot, so the prove build reads its own capsule, not the pre-sim's.
   *
   * With no free slot (authwit count === INTENT_HASHES_LEN) the slot cannot be
   * diversified, so we warn and fall back to the undiversified array rather
   * than silently degrading; shipped flows stay well under that bound. More
   * authwitnesses than slots is a caller error and throws.
   */
  private buildIntentHashes(authWitnesses: ExecutionPayload["authWitnesses"]): Fr[] {
    const rawIntentHashes = authWitnesses?.map((aw) => aw.requestHash) ?? []
    const padLen = INTENT_HASHES_LEN - rawIntentHashes.length

    if (padLen < 0) {
      throw new Error(
        `Too many intent authwitnesses: ${rawIntentHashes.length} exceeds the ${INTENT_HASHES_LEN}-slot intent_hashes array.`,
      )
    }

    if (padLen === 0) {
      logger.warn(
        `intent_hashes has no free padding slot (${rawIntentHashes.length} authwitnesses); ` +
          "retry diversification is disabled for this transaction.",
      )
      return rawIntentHashes
    }

    return [...rawIntentHashes, Fr.random(), ...Array(padLen - 1).fill(Fr.ZERO)]
  }

  async wrapExecutionPayload(
    exec: ExecutionPayload,
    _chainInfo: ChainInfo,
    options: DefaultAccountEntrypointOptions,
  ): Promise<ExecutionPayload> {
    const { authWitnesses, capsules, extraHashedArgs, feePayer } = exec
    const callData = await this.buildEntrypointCallData(exec, options)
    const wrappedCapsules = this.withEntrypointIntentCapsule(capsules, callData.intentCapsule)

    const entrypointCall = FunctionCall.from({
      name: callData.abi.name,
      to: this.address,
      selector: callData.functionSelector,
      type: callData.abi.functionType,
      hideMsgSender: false,
      isStatic: callData.abi.isStatic,
      args: callData.encodedArgs,
      returnTypes: callData.abi.returnTypes,
    })

    return new ExecutionPayload(
      [entrypointCall],
      [callData.payloadAuthWitness, ...authWitnesses],
      wrappedCapsules,
      [...callData.encodedCalls.hashedArguments, ...extraHashedArgs],
      feePayer ?? this.address,
    )
  }

  private async buildEntrypointCallData(
    exec: ExecutionPayload,
    options: DefaultAccountEntrypointOptions,
  ) {
    const { calls, authWitnesses } = exec
    const { cancellable, txNonce, feePaymentMethodOptions } = options

    const encodedCalls = await EncodedAppEntrypointCalls.create(calls, txNonce)
    const appEncodedCallsHash = await encodedCalls.hash()

    const hasIntents = authWitnesses.length > 0
    const isSetup = false
    const entrypointType = this.getEntrypointType(hasIntents, isSetup)

    let abi: FunctionAbi
    let args: any[]
    let payloadHash: Fr
    let intentCapsule: Capsule | undefined

    if (hasIntents) {
      const intentHashes = this.buildIntentHashes(authWitnesses)

      abi = this.getEntrypointWithIntentAbi(entrypointType)
      args = this.buildArgsWithIntent(
        encodedCalls,
        feePaymentMethodOptions,
        intentHashes,
        !!cancellable,
        false,
      )

      payloadHash = await poseidon2HashWithSeparator(
        [appEncodedCallsHash, ...intentHashes],
        DomainSeparator.SIGNATURE_PAYLOAD,
      )
      intentCapsule = new Capsule(this.address, new Fr(CAPSULE_SLOT), [
        appEncodedCallsHash,
        ...intentHashes,
      ])
    } else {
      abi = this.getEntrypointAbi(entrypointType)
      args = this.buildArgs(encodedCalls, feePaymentMethodOptions, !!cancellable, false)
      payloadHash = appEncodedCallsHash
    }

    const encodedArgs = encodeArguments(abi, args)
    const functionSelector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
    const payloadAuthWitness = await this.authProvider.createAuthWit(payloadHash)

    return { encodedCalls, abi, encodedArgs, functionSelector, payloadAuthWitness, intentCapsule }
  }

  /**
   * Append the alpha account's intent capsule to the request's capsule list,
   * displacing any prior capsule at `(this.address, CAPSULE_SLOT, ZERO scope)`.
   *
   * Why displace, not append: PXE's transient capsule lookup uses `.find(...)`
   * over the request's capsule list (see `pxe/src/storage/capsule_store/
   * capsule_service.ts` — transient capsules `overshadow` persisted data with
   * first-match-wins semantics). Two capsules at the same `(address, slot,
   * scope)` triple means the older one wins and the newer ABI `intent_hashes`
   * parameter no longer agrees with what `verify_private_authwit` loads from
   * the capsule, producing a slot mismatch on `intents_hashes.at(...).get_note()`.
   *
   * Filtering by `(address, slot, scope)` is intentional — capsules pushed by
   * unrelated contracts (e.g. a sponsor FPC) or by the same contract at a
   * different slot must pass through untouched.
   */
  private withEntrypointIntentCapsule(capsules: Capsule[], intentCapsule?: Capsule): Capsule[] {
    if (!intentCapsule) {
      return [...capsules]
    }

    const slot = new Fr(CAPSULE_SLOT)
    const filtered = capsules.filter(
      (capsule) =>
        !(
          capsule.contractAddress.equals(this.address) &&
          capsule.storageSlot.equals(slot) &&
          (capsule.scope ?? AztecAddress.ZERO).equals(AztecAddress.ZERO)
        ),
    )
    return [...filtered, intentCapsule]
  }

  private getEntrypointType(hasIntents: boolean, isSetup: boolean): EntrypointType {
    if (isSetup) {
      return hasIntents ? "entrypoint_setup_with_intent" : "entrypoint_setup"
    }
    return hasIntents ? "entrypoint_with_intent" : "entrypoint"
  }

  private getEntrypointAbi(entrypointType: EntrypointType): FunctionAbi {
    const isSetup = entrypointType === "entrypoint_setup"
    const parameters = isSetup
      ? [
          APP_PAYLOAD_PARAM,
          FEE_PAYMENT_METHOD_PARAM,
          CANCELLABLE_PARAM,
          PUB_KEY_X_PARAM,
          PUB_KEY_Y_PARAM,
        ]
      : [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, CANCELLABLE_PARAM]

    return { name: entrypointType, ...BASE_ABI_PROPS, parameters } as unknown as FunctionAbi
  }

  private getEntrypointWithIntentAbi(entrypointType: EntrypointType): FunctionAbi {
    const isSetup = entrypointType === "entrypoint_setup_with_intent"
    const parameters = isSetup
      ? [
          APP_PAYLOAD_PARAM,
          FEE_PAYMENT_METHOD_PARAM,
          INTENT_HASHES_PARAM,
          CANCELLABLE_PARAM,
          PUB_KEY_X_PARAM,
          PUB_KEY_Y_PARAM,
        ]
      : [APP_PAYLOAD_PARAM, FEE_PAYMENT_METHOD_PARAM, INTENT_HASHES_PARAM, CANCELLABLE_PARAM]

    return { name: entrypointType, ...BASE_ABI_PROPS, parameters } as unknown as FunctionAbi
  }
}

const FUNCTION_CALL_TYPE = {
  kind: "struct",
  path: "authwit::entrypoint::function_call::FunctionCall",
  fields: [
    { name: "args_hash", type: { kind: "field" } },
    {
      name: "function_selector",
      type: {
        kind: "struct",
        path: "authwit::aztec::protocol_types::abis::function_selector::FunctionSelector",
        fields: [{ name: "inner", type: { kind: "integer", sign: "unsigned", width: 32 } }],
      },
    },
    {
      name: "target_address",
      type: {
        kind: "struct",
        path: "authwit::aztec::protocol_types::address::AztecAddress",
        fields: [{ name: "inner", type: { kind: "field" } }],
      },
    },
    { name: "is_public", type: { kind: "boolean" } },
    { name: "hide_msg_sender", type: { kind: "boolean" } },
    { name: "is_static", type: { kind: "boolean" } },
  ],
} as const

const APP_PAYLOAD_PARAM = {
  name: "app_payload",
  type: {
    kind: "struct",
    path: "authwit::entrypoint::app::AppPayload",
    fields: [
      { name: "function_calls", type: { kind: "array", length: 5, type: FUNCTION_CALL_TYPE } },
      { name: "tx_nonce", type: { kind: "field" } },
    ],
  },
  visibility: "public",
} as const

const FEE_PAYMENT_METHOD_PARAM = {
  name: "fee_payment_method",
  type: { kind: "integer", sign: "unsigned", width: 8 },
} as const

const INTENT_HASHES_PARAM = {
  name: "intent_hashes",
  type: { kind: "array", length: 4, type: { kind: "field" } },
} as const

const CANCELLABLE_PARAM = {
  name: "cancellable",
  type: { kind: "boolean" },
} as const

const PUB_KEY_X_PARAM = {
  name: "pub_key_x",
  type: { kind: "array", length: 32, type: { kind: "integer", sign: "unsigned", width: 8 } },
} as const

const PUB_KEY_Y_PARAM = {
  name: "pub_key_y",
  type: { kind: "array", length: 32, type: { kind: "integer", sign: "unsigned", width: 8 } },
} as const

const BASE_ABI_PROPS = {
  isInitializer: false,
  functionType: "private" as const,
  isInternal: false,
  isStatic: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}
