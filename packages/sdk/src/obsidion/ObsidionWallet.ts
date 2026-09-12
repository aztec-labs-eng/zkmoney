import {
  BaseWallet,
  buildMergedSimulationResult,
  extractOptimizablePublicStaticCalls,
  simulateViaNode,
  type FeeOptions,
} from "@aztec/wallet-sdk/base-wallet"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FPCPaymentType,
  getFPCContractName,
  getSimulatedAlphaAccountArtifact,
  ContractName,
} from "@obsidion/contracts"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { SimulationOverrides, type ContractOverrides } from "@aztec/stdlib/tx"
import { StubAlphaAuthProvider } from "./alpha/auth/StubAlphaAuthProvider.js"
import { ObsidionAccountEntrypoint } from "./alpha/account/ObsidionAccountEntrypoint.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  createStubSchnorrAccount,
  getStubSchnorrAccountContractArtifact,
} from "@aztec/accounts/schnorr/stub/lazy"
import {
  createStubEcdsaAccount,
  getStubEcdsaAccountContractArtifact,
} from "@aztec/accounts/ecdsa/stub/lazy"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
import {
  ObsidionAccountContractManager,
  AlphaContractManagerOptions,
} from "./alpha/account/ObsidionAccountContractManager.js"
import { alphaKeyId } from "./alpha/account/alphaKeyId.js"
import { AlphaAuthProvider } from "./alpha/auth/AlphaAuthProvider.js"
import {
  collectOffchainEffects,
  ExecutionPayload,
  mergeExecutionPayloads,
  type TxExecutionRequest,
  type TxProfileResult,
  type TxProvingResult,
  type UtilityExecutionResult,
} from "@aztec/stdlib/tx"
import { CallAuthorizationRequest } from "@aztec/aztec.js/authorization"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import {
  Aliased,
  ContractInitializationStatus,
  TxSimulationResultWithAppOffset,
  type ExecuteUtilityOptions,
  type PrivateEvent,
  type PrivateEventFilter,
  type ProfileOptions,
} from "@aztec/aztec.js/wallet"
import { Account, NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  Contract,
  SendInteractionOptions,
  SimulateInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { ContractArtifact, FunctionCall, type EventMetadataDefinition } from "@aztec/stdlib/abi"
import { FEE_MULTIPLIER, getBlockBaseMaxFees } from "../utils/index.js"
import { DEFAULT_WAIT_OPTS } from "../utils/constants.js"
import {
  AccountFeePaymentMethodOptions,
  type DefaultAccountEntrypointOptions,
} from "@aztec/entrypoints/account"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { assertProvenGasWithinLimits, type PayloadFinalizer } from "./stagedExecution.js"
import { ObsidionFeeJuicePaymentMethod } from "../feePaymentMethod/index.js"
import { ClientFeeService } from "../services/ClientFeeService.js"
import { FeeUnavailableError } from "./FeeUnavailableError.js"
import {
  ProvingStage,
  provingProgress,
  type OriginalFlowKind,
  type ProvingOperationContext,
  type ReplacementLegKind,
  type TxKind,
} from "@obsidion/proving-progress"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import { jsonStringify } from "@aztec/foundation/json-rpc"
import {
  PerfBucketAccumulator,
  proveTxWithProgress,
  readPerfLogFlag,
  readTimingBenchFlag,
  throwIfCancelled,
} from "./proving-progress-helpers.js"
import { benchmarkRegistry } from "./benchmark/benchmarkRegistry.js"
import { benchNow, extractProveTimings } from "./benchmark/proveTimingExtract.js"
import { extractSimFunctions } from "./benchmark/simFunctionExtract.js"
import {
  type InteractionWaitOptions,
  NO_WAIT,
  type SendReturn,
  type WaitOpts,
  extractOffchainOutput,
} from "@aztec/aztec.js/contracts"
import { getGasLimits } from "@aztec/wallet-sdk/base-wallet"
import type { SendOptions } from "@aztec/aztec.js/wallet"
import { waitForTx } from "@aztec/aztec.js/node"
import { displayDebugLogs } from "@aztec/pxe/client/lazy"
import { inspect } from "util"
import {
  InMemoryPendingTxStore,
  type IPendingTxStore,
  type PendingTxRecord,
} from "./pending/index.js"
import { buildCancelTxRequest, type MasterKeyProvider } from "./cancel/buildCancelTxRequest.js"
import { ProvenTx } from "./ProvenTx.js"

export type CreateObsidionAccountWalletOptions = {
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

/** What an alpha account says about a set of P-256 keys: whether it is set up, and which of them it has enabled. */
export type AlphaKeyStatus = {
  initialized: boolean
  /** The candidates the account has enabled, in hex as given. Empty when not initialized. */
  enabled: string[]
}

export interface FeePaymentOptions {
  gasSettings?: GasSettings
}

/**
 * Options accepted by `ObsidionWallet`'s constructor.
 *
 * - `pendingTxStore`: defaults to a fresh `InMemoryPendingTxStore` if
 *   none is injected, so existing tests and web/Node consumers Just Work.
 * - `masterKeyProvider`: required ONLY for `proveCancel`. Mobile injects
 *   a concrete provider (`MobileMasterKeyProvider`) that wraps the auth
 *   service's secret-key load and derives ovsk/tsk from it. Tests pass a
 *   fake provider with deterministic scalars.
 *   `proveCancel` rejects with a clear error if no provider was injected.
 */
export interface ObsidionWalletOptions {
  /** Persistent variant injected by mobile (`PendingTxStore` from front-core). */
  pendingTxStore?: IPendingTxStore
  /** Master-key components for `entrypoint_cancel`'s on-chain auth check. */
  masterKeyProvider?: MasterKeyProvider
}

/**
 * Logical inputs used to compute the parked-prove `inputFingerprint` and to
 * cheaply check whether the user's current input-screen state matches the
 * parked prove on retap. Pure user-facing values — no `feeOptions` /
 * `executionPayload` re-derivation.
 *
 * Discriminated union over the three original-flow kinds. The wallet's
 * `parkedProve` slot is in-memory only (no persistence across app restarts),
 * so there's no version-skew risk for parked inputs serialized under an older
 * type shape — every parked slot was minted by the current build.
 *
 * Cross-kind matching always returns `false`: a parked withdraw doesn't match
 * a re-tap on send even with identical numeric inputs. The fingerprint string
 * starts with the `kind` discriminator so collisions across kinds are
 * structurally impossible.
 */
export type ParkedProveInputs = ParkedSendInputs | ParkedWithdrawInputs | ParkedPaylinkCreateInputs

/** Send-flow parked inputs. The original (single-shape) ParkedProveInputs. */
export interface ParkedSendInputs {
  kind: "send"
  recipient: AztecAddress
  amount: bigint
  assetAddress: AztecAddress
  note?: string
  feeMethodKind: "zkapp-attest" | "sponsored" | "native"
}

/**
 * Withdraw-flow parked inputs. Recipient is an L1 EthAddress (lowercased hex
 * string), not an AztecAddress; the L2 burn → L1 redeem destination address
 * shape differs from sends.
 */
export interface ParkedWithdrawInputs {
  kind: "withdraw"
  /** L1 destination as 0x-prefixed lowercased hex string. */
  recipient: string
  amount: bigint
  tokenSymbol: string
  recipientAlias?: string
  feeMethodKind: "zkapp-attest" | "sponsored" | "native"
}

/**
 * Paylink-create parked inputs. Recipient-less for direct flavor; email
 * flavor carries the recipient email in `validationValue`. Token defaults to
 * single-asset today; `assetAddress` is omitted to keep the fingerprint stable when
 * multi-asset paylinks land later (extending this interface remains
 * back-compat as long as the new field is part of `computeInputFingerprint`).
 */
export interface ParkedPaylinkCreateInputs {
  kind: "paylink-create"
  flavor: "direct" | "email"
  amount: bigint
  expirationDays: number
  /** Email recipient when `flavor === "email"`; otherwise undefined. */
  validationValue?: string
  feeMethodKind: "zkapp-attest" | "sponsored" | "native"
}

/**
 * Status surface returned by `wallet.parkedProveStatus()`. The hook computes
 * `'mismatch'` externally via `matchesParkedProve` — the wallet itself never
 * knows the user's current input-screen state.
 */
export type ParkedProveStatusValue = "none" | "pending" | "ready" | "failed"

/** Suspend-current-prove return shape. */
export type SuspendCurrentProvePhase = "parked" | "too-late" | "no-active-prove"

/** Request-local-cancel return shape. */
export type RequestLocalCancelPhase =
  | "aborted-local"
  | "too-late"
  | "no-active-prove"
  | "suspended-no-op"

/**
 * Thrown by `sendTx` when `aztecNode.sendTx` succeeds but the subsequent
 * `persistPendingRecord` call fails. Carries the on-chain `txHash` so the
 * caller can surface a "Submitted; tracking failed" UX instead of a generic
 * "Send failed" — the tx is on-chain even though local tracking didn't land.
 */
export class SubmittedPendingRecordPersistError extends Error {
  override readonly name = "SubmittedPendingRecordPersistError"
  constructor(public readonly txHash: string, public override readonly cause: Error) {
    super(`Tx ${txHash} submitted but pending-record persist failed: ${cause.message}`)
  }
}

/**
 * Internal parked-prove slot. Single-flight — at most one alive at a
 * time. The fast-path in `sendTx` reads this; `withProvingScope`'s suspend
 * intercept writes it.
 */
interface ParkedProveSlot {
  /** sha256 over canonical(executionPayload ‖ feeOptions ‖ txNonce.toString()). */
  key: string
  /** sha256 over (kind ‖ flow-specific input fields ‖ feeMethodKind). */
  inputFingerprint: string
  /**
   * Original-flow kind of the parked tx — load-bearing for the parked
   * fast-path's `persistPendingRecord` write (so a parked withdraw resumes
   * with `kind: "withdraw"` on the pending record, not `"send"`). Set from
   * the registered ProvingOperationContext's `kind` at suspend time.
   */
  kind: OriginalFlowKind
  /** The in-flight or settled prove. Mirrors what the scope was awaiting. */
  promise: Promise<TxProvingResult>
  payload: ExecutionPayload
  feeOptions: FeeOptions
  txNonce: Fr
  /** Ties back to the registered ProvingOperationContext — used by the identity guard. */
  operationId: string
  /** Wall-clock at suspend — the AppState 'active' watchdog reads this. */
  suspendedAt: number
  status: ParkedProveStatusValue
  provenTx?: TxProvingResult
  error?: unknown
}

/**
 * Sentinel used internally by `withProvingScope` to signal that the scope
 * body returned because the user invoked `suspendCurrentProve` mid-prove
 * (rather than completing the prove). The outer `sendTx` recognizes this
 * by `instanceof ParkSentinel` and short-circuits to the parked return.
 */
class ParkSentinel {
  constructor(public readonly parkedProveKey: string) {}
}

/**
 * Canonical key returned by `buildSendRequest` for NO_FROM sends. They don't
 * park (a sponsored batch has no user fee leg to bump; cancel/speed-up rebuild
 * through the account entrypoint), so there's no key to match. It is not a
 * sha256 hex digest, so it never equals a real parked key and the parked
 * fast-path always falls through for NO_FROM. Wiring park/cancel for NO_FROM
 * later means deriving a real per-tx key for that leg instead of this.
 */
const NO_FROM_UNPARKED_KEY = "obsidion.cancel.canonicalKey.no-from.unparked"

/**
 * Discriminated branch added to `sendTx`'s public return shape ONLY when
 * the caller has invoked `suspendCurrentProve` mid-prove. Upstream callers
 * that never invoke suspend NEVER observe this branch, preserving the
 * `BaseWallet.sendTx` upstream contract.
 */
export interface ParkedSendReturn {
  status: "parked"
  parkedProveKey: string
}

/** Monotonically increasing counter for `operationId`s — survives hot reload. */
let _operationCounter = 0
const _nextOperationId = (kind: TxKind) => `${kind}_${++_operationCounter}_${Date.now()}`

/**
 * Public minter for `operationId`s. Exposed so the React-side `usePaymentFlow`
 * can pre-mint an op id at Confirm tap and pass it through `wallet.sendTx`'s
 * opts — the synth row carries the same id, allowing per-row stage-feed
 * correlation against `provingProgress` events.
 */
export function nextOperationId(kind: TxKind): string {
  return _nextOperationId(kind)
}

/**
 * Account-type tag for stub-class selection during kernelless simulation.
 *
 * Each registered account has one of these tags so `buildAccountOverrides`
 * can look up the right stub class id, and `createStubAccount` can
 * construct the matching stub entrypoint (alpha-specific for `'alpha'`,
 * `@aztec/accounts/stub/*` factories for the others).
 *
 * ECDSA `secp256k1` and `secp256r1` share the same stub class -- the
 * upstream `@aztec/accounts/stub/ecdsa` package is signature-scheme
 * agnostic because the stub's `is_valid` returns true unconditionally.
 */
export type AlphaAccountType = "alpha" | "schnorr" | "ecdsasecp256k1" | "ecdsasecp256r1"

/**
 * ObsidionWallet for the alpha (non-modular) account system.
 * No authenticator/recovery service registries -- auth is handled by AlphaAuthProvider.
 */
export class ObsidionWallet extends BaseWallet {
  public accounts: Map<string, Account> = new Map()
  /**
   * Merged under caller opts on every tx wait (sendTx, ProvenTx.send, ServiceBase). The product
   * wallet resolves at PROPOSED; test/backend wallets override to `{}` (aztec.js' CHECKPOINTED) —
   * sdk integration tests share anvil account #0 with the sandbox sequencer's L1 publisher, and
   * only checkpointed waits keep their L1 writes out of the publisher's in-flight window.
   */
  public readonly defaultWaitOpts: WaitOpts = DEFAULT_WAIT_OPTS
  /**
   * Parallel-keyed map: address string -> account type. Populated alongside
   * `accounts` via `addAccount`. Used by `buildAccountOverrides` and
   * `createStubAccount` to pick the right stub artifact + entrypoint
   * factory per address.
   *
   * Addresses not in this map default to `'alpha'` so the existing
   * ObsidionAccount registration paths (`createObsidionAccount`,
   * `getObsidionAccountWallet`) keep working without explicit type tags.
   * The test wallet's `createSchnorrAccount` / `createECDSAKAccount` /
   * `createECDSARAccount` flows call `addAccount` with the right tag.
   */
  public accountTypes: Map<string, AlphaAccountType> = new Map()
  public feeService: ClientFeeService | null = null

  /**
   * Override `BaseWallet.cancellableTransactions` to `true`. The
   * `ObsidionAccountEntrypoint` defensively forces `cancellable=false`
   * for the `isSetup=true` branch independently.
   */
  protected override cancellableTransactions = true

  /**
   * Persistent (or default in-memory) pending-tx store. The wallet
   * always has a working store and writes records adjacent to `node.sendTx`.
   * Mobile injects the front-core `PendingTxStore` (encrypted on-disk) at
   * construction; everyone else gets the in-memory default.
   *
   * `public readonly` rather than `private` so tests can introspect (e.g.
   * `wallet.pendingTxStore instanceof InMemoryPendingTxStore`) without
   * needing the wallet to expose a getter API. The store API itself is
   * the only legitimate mutation path.
   */
  public readonly pendingTxStore: IPendingTxStore

  /**
   * Optional `MasterKeyProvider`. Required by `proveCancel`, unused
   * elsewhere. Stored as `readonly` so tests and the eventual mobile
   * runtime adapter can inject a concrete impl at construction.
   */
  public readonly masterKeyProvider: MasterKeyProvider | undefined

  /**
   * Single parked-prove slot. Exactly one alive at a time —
   * a second `suspendCurrentProve` while alive throws `ParkedProveExists`.
   * The hook is responsible for `discardParkedProve` before parking a fresh
   * prove.
   */
  private parkedProve: ParkedProveSlot | undefined

  constructor(public pxe: PXE, public node: AztecNode, opts?: ObsidionWalletOptions) {
    super(pxe, node)
    this.pendingTxStore = opts?.pendingTxStore ?? new InMemoryPendingTxStore()
    this.masterKeyProvider = opts?.masterKeyProvider
  }

  /**
   * Set the fee service that decides which fee payment method to use.
   * When set, getDefaultSendOptions delegates to the FeeService
   * (SponsorZk default, Quote fallback) before falling through to
   * the default SPONSOR_FPC path.
   */
  setFeeService(service: ClientFeeService | null): void {
    this.feeService = service
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
    walletOpts?: ObsidionWalletOptions,
  ): Promise<ObsidionWallet> {
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      ...overridePXEConfig,
      // Hard invariant: this wallet's manual-sync / anchor-pin design owns the
      // sync cadence, so the PXE must NOT auto-sync. Forced LAST so it cannot
      // be leaked back to `true` by an `overridePXEConfig` that seeds from
      // `getPXEConfig()` (whose `autoSync` defaults to `true`) — which is what
      // silently defeated the design on mobile and left `proveTx` re-syncing
      // to the chain tip mid-send (anchor drift). A prior `autoSync:
      // overridePXEConfig?.autoSync ?? false` BEFORE the spread looked correct
      // but never fired, because the seeded value was always defined.
      autoSync: false,
    })
    const l1Contracts = await node.getL1ContractAddresses()
    const rollupAddress = l1Contracts.rollupAddress
    // Honor caller-provided dataDirectory (e.g. tests that want isolation);
    // default to the rollup-keyed path so prod restarts reuse the cache.
    pxeConfig.dataDirectory = pxeConfig.dataDirectory ?? `pxe-${rollupAddress}`

    const pxe = await createPXELazy(node, pxeConfig, options)
    return new ObsidionWallet(pxe, node, walletOpts)
  }

  /**
   * Wrap an externally-constructed PXE. No production code path uses this
   * today (every production wallet goes through `create`, which configures
   * `autoSync: false`); the only caller is the DI unit test suite, which
   * injects stub PXEs.
   *
   * A future caller injecting a REAL PXE should pass `autoSync: false`; an
   * auto-syncing PXE works but pays its internal sync on top of the wallet's
   * explicit one. Stubs used in tests must provide a no-op `sync()` when they
   * exercise wallet methods that sync.
   */
  static async createWithPXE(
    pxe: PXE,
    node: AztecNode,
    walletOpts?: ObsidionWalletOptions,
  ): Promise<ObsidionWallet> {
    return new ObsidionWallet(pxe, node, walletOpts)
  }

  protected addAccount(
    address: AztecAddress,
    account: Account,
    type: AlphaAccountType = "alpha",
  ): void {
    this.accounts.set(address.toString(), account)
    this.accountTypes.set(address.toString(), type)
  }

  protected async getAccountArtifact(): Promise<ContractArtifact> {
    return ContractService.getInstance().getArtifactForContract(this.getAccountContractName())
  }

  protected getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }

  protected async getContractManagerOptions(): Promise<AlphaContractManagerOptions> {
    return {
      artifact: await this.getAccountArtifact(),
      contractName: this.getAccountContractName(),
    }
  }

  protected createInitializationChecker() {
    return async (address: AztecAddress) => {
      const metadata = await this.getContractMetadata(address)
      return metadata.initializationStatus === ContractInitializationStatus.INITIALIZED
    }
  }

  async createObsidionAccount(
    secretKey: Fr,
    authProvider: AlphaAuthProvider,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    const { updateStatus } = options ?? {}
    updateStatus?.(`Crafting account...`)

    const accountContractManager = await ObsidionAccountContractManager.create(
      secretKey,
      await this.getContractManagerOptions(),
      true,
    )

    const obsidionAccount = new ObsidionAccount(
      await accountContractManager.getCompleteAddress(),
      accountContractManager,
      authProvider,
      await this.node.getNodeInfo(),
      this.createInitializationChecker(),
    )

    this.addAccount(accountContractManager.address, obsidionAccount)
    return obsidionAccount
  }

  /**
   * Derive the account's complete L2 address from a candidate MSK, with NO side
   * effects: no PXE registration (`register: false`), no `addAccount`, and no
   * shared promise cache. Used by recovery to verify a candidate MSK against the
   * stored address BEFORE committing it (`AlphaAuthService` R10 contract).
   *
   * Uses the same `ObsidionAccountContractManager` derivation and the instance's
   * own `getContractManagerOptions()` (so test wallets that override the account
   * artifact derive the same address `createObsidionAccount` would), guaranteeing
   * the create-time and recover-time addresses match. The address preimage is
   * `secretKey + artifact + DEFAULT_ACCOUNT_SALT + derived public keys` — it does
   * NOT depend on the auth provider, so only `secretKey` is needed.
   */
  public async deriveAccountAddress(secretKey: Fr): Promise<AztecAddress> {
    const accountContractManager = await ObsidionAccountContractManager.create(
      secretKey,
      await this.getContractManagerOptions(),
      false,
    )
    const completeAddress = await accountContractManager.getCompleteAddress()
    return completeAddress.address
  }

  /**
   * Ask the account a master key derives which of `pubkeyHexes` it has enabled, with no transaction.
   * Keys are only read on an initialized account: a key can only be enabled by setup, so nothing
   * else is worth asking. Setup is a private initializer, so the node answers whether it ran from
   * the instance alone; the account is registered in the PXE (the enabled-key check is keyed on its
   * own nullifier key) only past that, and never added to this wallet.
   */
  public async readAlphaKeyStatus(
    secretKey: Fr,
    pubkeyHexes: readonly string[],
  ): Promise<AlphaKeyStatus> {
    const manager = await ObsidionAccountContractManager.create(
      secretKey,
      await this.getContractManagerOptions(),
    )
    const { address, initializationHash } = await manager.getContractInstance()
    const setupNullifier = await computeSiloedPrivateInitializationNullifier(
      address,
      initializationHash,
    )
    if (!(await this.aztecNode.getNullifierMembershipWitness("latest", setupNullifier))) {
      return { initialized: false, enabled: [] }
    }
    await manager.registerAccount()
    const methods = Contract.at(address, manager.getContractArtifact(), this).methods
    const enabled: string[] = []
    for (const pubkeyHex of pubkeyHexes) {
      const sim = await methods.get_key_status!(await alphaKeyId(pubkeyHex)).simulate({
        from: address,
      })
      if (sim.result === true) enabled.push(pubkeyHex)
    }
    return { initialized: true, enabled }
  }

  private getObsidionAccountPromise: Promise<ObsidionAccount> | null = null

  public async getObsidionAccountWallet(
    secretKey: Fr,
    authProvider: AlphaAuthProvider,
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccount> {
    if (this.getObsidionAccountPromise) {
      return await this.getObsidionAccountPromise
    }

    this.getObsidionAccountPromise = (async () => {
      try {
        let accountContractManager: ObsidionAccountContractManager
        let compAddress: CompleteAddress
        const cmOptions = await this.getContractManagerOptions()

        if (options.completeAddress) {
          accountContractManager = await ObsidionAccountContractManager.createFromCompleteAddress(
            secretKey,
            options.completeAddress,
            cmOptions,
            options.register ?? false,
          )
          compAddress = options.completeAddress
        } else {
          accountContractManager = await ObsidionAccountContractManager.create(
            secretKey,
            cmOptions,
            options.register ?? false,
          )
          compAddress = await accountContractManager.getCompleteAddress()
        }

        const obsidionAccount = new ObsidionAccount(
          compAddress,
          accountContractManager,
          authProvider,
          await this.node.getNodeInfo(),
          this.createInitializationChecker(),
        )

        this.addAccount(accountContractManager.address, obsidionAccount)

        await new Promise((resolve) => setTimeout(resolve, 500))

        return obsidionAccount
      } catch (error) {
        this.getObsidionAccountPromise = null
        throw error
      }
    })()

    return await this.getObsidionAccountPromise
  }

  async getDefaultSendOptions(
    from: AztecAddress,
    options?: FeePaymentOptions,
  ): Promise<SendInteractionOptions> {
    // Fail closed before any side-effecting work (ContractService.getInstance,
    // getGasSettings), so a missing feeService surfaces as a typed error rather than a
    // generic initialization failure. The path this replaced fell through to constructing
    // ObsidionFeeJuicePaymentMethod(sponsorFPC_addr) — drainable on mainnet.
    if (!this.feeService) {
      throw new FeeUnavailableError("feeService-not-configured")
    }

    const contractService = ContractService.getInstance()
    const gas = options?.gasSettings || (await this.getGasSettings())

    // Sponsor-zk via FeeService. ClientFeeService produces typed FeeUnavailableError
    // directly — let it propagate, no catch here.
    const fpcAddress = await contractService.getContractAddress(
      getFPCContractName(FPCPaymentType.OBSIDION_FPC),
    )
    if (!fpcAddress) {
      throw new FeeUnavailableError("feeService-not-configured")
    }

    const paymentMethod = await this.feeService.getFeePaymentMethod(from, fpcAddress, gas)
    return { from, fee: { paymentMethod } }
  }

  // TODO: use this with the simulation results
  protected async getGasSettings(): Promise<GasSettings> {
    // Price against the actual block base fee (not just the min-fee floor) so the tx is
    // admitted rather than dropped as underpriced; see getBlockBaseMaxFees.
    const maxFeesPerGas = (await getBlockBaseMaxFees(this.node)).mul(FEE_MULTIPLIER)
    // v5 GasSettings.fallback requires explicit gasLimits — the network's
    // per-tx admission limit, advertised as node info txsLimits.gas.
    const { txsLimits } = await this.node.getNodeInfo()
    const settings = GasSettings.fallback({
      maxFeesPerGas,
      gasLimits: Gas.from(txsLimits.gas),
    })
    return settings
  }

  public async getAccountFromAddress(address: AztecAddress): Promise<Account> {
    const account = this.accounts.get(address?.toString() ?? "")
    if (!account) {
      throw new Error(`Account not found in wallet for address: ${address}`)
    }
    return account
  }

  public async getAccounts(): Promise<Aliased<AztecAddress>[]> {
    return Array.from(this.accounts.values()).map((account) => ({
      alias: account.getAddress().toString(),
      item: account.getAddress(),
    }))
  }

  /**
   * Simulates a tx through two paths in parallel and merges the results:
   *
   *   1. Leading public-static calls go directly to `simulateViaNode`,
   *      which builds a minimal tx via `generateSimulatedProvingResult`
   *      and dispatches to `node.simulatePublicCalls` -- no entrypoint
   *      construction, no private-side work, auto-batched by
   *      `MAX_ENQUEUED_CALLS_PER_CALL`.
   *
   *   2. The remaining calls (anything from the first non-public-static
   *      call onward) go through `simulateViaStubEntrypoint`, which builds
   *      a txRequest against the `ObsidionAccountAlphaSimulated` stub and
   *      asks PXE to simulate with a `currentContractClassId` override
   *      pointing at the stub's class. PXE's default `skipKernels: true`
   *      kicks in (overrides aren't compatible with `skipKernels: false`),
   *      so the simulation skips kernel proving entirely.
   *
   * `buildMergedSimulationResult` stitches the two return-value streams
   * back into original call order. Mirrors what upstream
   * `BaseWallet.simulateTx` does, but with our stub overrides layered onto
   * the private-side leg.
   *
   * The `executionPayload`'s `authWitnesses` flow through unchanged on the
   * stub leg -- our stub's `verify_private_authwit` returns
   * `IS_VALID_SELECTOR` unconditionally, so the witnesses don't need to be
   * real for simulation. Real proving still requires real witnesses.
   */
  override async simulateTx(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
  ): Promise<TxSimulationResultWithAppOffset> {
    // Manual PXE sync (see `create`): standalone simulations sync once on
    // entry — unless a send is in flight (anchor pin; see the manual-sync
    // section). `sendTx` does NOT route through this method — it calls
    // `simulateTxAssumingSynced` directly so its single top-of-send sync
    // covers pre-simulation, finalize, and proving against one anchor block.
    await this.syncPXEUnlessPinned()
    return this.simulateTxAssumingSynced(executionPayload, opts)
  }

  /**
   * `simulateTx` body without the entry sync. Callers must guarantee the PXE
   * synced recently enough for their purposes — today that is the public
   * `simulateTx` (syncs on entry) and `sendTx` (one sync covering its whole
   * pipeline).
   */
  private async simulateTxAssumingSynced(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
    forEstimation = false,
  ): Promise<TxSimulationResultWithAppOffset> {
    const feeOptions = await this.completeFeeOptions({
      from: opts.from,
      feePayer: executionPayload.feePayer,
      gasSettings: opts.fee?.gasSettings,
      forEstimation,
    })

    // The public-static fast path simulates with a concrete sender; NO_FROM
    // payloads (a single private FPC/deploy entrypoint call) have none and
    // nothing optimizable — route everything through the entrypoint sim.
    const { optimizableCalls, remainingCalls } =
      opts.from === NO_FROM
        ? { optimizableCalls: [], remainingCalls: executionPayload.calls }
        : extractOptimizablePublicStaticCalls(executionPayload)
    const remainingPayload: ExecutionPayload = {
      ...executionPayload,
      calls: remainingCalls,
    }

    // Match the upstream pattern: prefer PXE's synced header; fall back to
    // a fresh node header if PXE hasn't synced yet. The fallback matters
    // on cold-start where PXE was just constructed.
    const chainInfo = await this.getChainInfo()
    let blockHeader
    try {
      blockHeader = await this.pxe.getSyncedBlockHeader()
    } catch {
      // v5 removed node.getBlockHeader(); getBlockData carries the header.
      blockHeader = (await this.node.getBlockData("latest"))?.header
    }
    if (!blockHeader) {
      throw new Error("Could not resolve a block header for simulation")
    }

    const [optimizedResults, normalResult] = await Promise.all([
      optimizableCalls.length > 0
        ? simulateViaNode(
            this.node,
            optimizableCalls,
            // Empty optimizableCalls under NO_FROM (guard above) — never reached.
            opts.from as AztecAddress,
            chainInfo,
            feeOptions.gasSettings,
            blockHeader,
            opts.skipFeeEnforcement ?? true,
            this.getContractName.bind(this),
          )
        : Promise.resolve([]),
      remainingCalls.length > 0
        ? opts.from === NO_FROM
          ? // NO_FROM (FPC-sponsored batches, signerless deploys): upstream's
            // DefaultEntrypoint simulation — the stub override below re-points
            // the SENDER's account class, which doesn't exist here.
            this.simulateViaEntrypoint(remainingPayload, {
              from: opts.from,
              feeOptions,
              additionalScopes: opts.additionalScopes,
              skipTxValidation: opts.skipTxValidation ?? true,
              skipFeeEnforcement: opts.skipFeeEnforcement ?? true,
              sendMessagesAs: opts.sendMessagesAs,
            })
          : this.simulateViaStubEntrypoint(remainingPayload, {
              from: opts.from,
              feeOptions,
              additionalScopes: opts.additionalScopes,
              skipTxValidation: opts.skipTxValidation ?? true,
              skipFeeEnforcement: opts.skipFeeEnforcement ?? true,
              sendMessagesAs: opts.sendMessagesAs,
            })
        : Promise.resolve(null),
    ])

    return buildMergedSimulationResult(optimizedResults, normalResult)
  }

  /**
   * Builds a stub-account txRequest and runs `pxe.simulateTx` with a
   * `SimulationOverrides` re-pointing the user's account class to
   * `ObsidionAccountAlphaSimulated`. PXE defaults `skipKernels: true` --
   * we MUST NOT override that to `false` here because PXE explicitly
   * throws "Simulating with overridden contracts is not compatible with
   * kernel execution" when contracts overrides are non-empty.
   *
   * Returns a `TxSimulationResultWithAppOffset` so the upstream
   * `buildMergedSimulationResult` can re-slot the return values into
   * original call order alongside any public-static fast-path results.
   */
  protected async simulateViaStubEntrypoint(
    executionPayload: ExecutionPayload,
    opts: {
      from: AztecAddress
      feeOptions: FeeOptions
      additionalScopes?: AztecAddress[]
      skipTxValidation: boolean
      skipFeeEnforcement: boolean
      sendMessagesAs?: AztecAddress
    },
  ): Promise<TxSimulationResultWithAppOffset> {
    const {
      from,
      feeOptions,
      additionalScopes,
      skipTxValidation,
      skipFeeEnforcement,
      sendMessagesAs,
    } = opts

    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload

    const scopes = this.scopesFrom(from, additionalScopes ?? [], sendMessagesAs)
    const overrides = await this.buildAccountOverrides(scopes)

    // Drive `isSetup` from the real account's initialization status so an
    // alpha stub dispatches to `entrypoint_setup{,_with_intent}` for fresh
    // accounts and `entrypoint{,_with_intent}` for initialized ones --
    // matching what the real proven tx will use. Hardcoding `isSetup: false`
    // caused fresh alpha accounts' stub to dispatch to `entrypoint`, which
    // calls `assert_is_initialized_private`, which pushes a settled-nullifier
    // read request for an init nullifier not yet on chain.
    //
    // Schnorr / ECDSA stubs use `DefaultAccountEntrypoint` which has no
    // `isSetup` field, so the flag only matters on the alpha leg.
    const type = this.accountTypes.get(from.toString()) ?? "alpha"
    const realAccount = (await this.getAccountFromAddress(from)) as unknown as {
      getIsInitialized?: () => Promise<boolean>
    }
    const isInitialized = (await realAccount.getIsInitialized?.()) ?? true
    const isSetup = type === "alpha" && !isInitialized

    const stubAccount = await this.createStubAccount(from)
    const baseExecutionOptions = {
      txNonce: Fr.random(),
      cancellable: this.cancellableTransactions,
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }
    // The stub's alpha `entrypoint_setup{,_with_intent}` ignores the
    // pubkey bytes (just forwards them to `_enable_key` which writes to
    // an unused-by-the-stub slot), so all-zeros is safe and matches the
    // `StubAlphaAuthProvider`'s `getPubkeys()` return.
    const executionOptions =
      type === "alpha"
        ? {
            ...baseExecutionOptions,
            isSetup,
            setupParams: isSetup
              ? { pubkeyX: Buffer.alloc(32), pubkeyY: Buffer.alloc(32) }
              : undefined,
          }
        : baseExecutionOptions
    const txRequest = await stubAccount.createTxExecutionRequest(
      finalExecutionPayload,
      feeOptions.gasSettings,
      await this.getChainInfo(),
      executionOptions as DefaultAccountEntrypointOptions,
    )

    // No `skipKernels` here -- PXE defaults it to `true`. Passing `false`
    // with non-empty `overrides.contracts` triggers a hard PXE error.
    const result = await this.pxe.simulateTx(txRequest, {
      simulatePublic: true,
      skipTxValidation,
      skipFeeEnforcement,
      overrides,
      scopes,
      senderForTags: this.senderForTagsFrom(from, sendMessagesAs),
    })

    const appCallOffset = (feeExecutionPayload?.calls.length ?? 0) + 1
    return TxSimulationResultWithAppOffset.fromResultAndOffset(result, appCallOffset)
  }

  // ────────────────────────────────────────────────────────────────────────
  // Manual PXE sync discipline
  //
  // The PXE is constructed with `autoSync: false`, so block/note sync
  // happens strictly on demand, exactly where the wallet decides, instead of
  // inside every pxe.* operation. The sync points are:
  //   - `sendTx`: ONE sync covering pre-simulation + staged finalize +
  //     proving (previously three internal syncs for a TEE send).
  //   - `simulateTx` (standalone), and the read-path entry points below:
  //     same per-operation freshness callers had under auto-sync — EXCEPT
  //     while a send is in flight (see the anchor pin below).
  //   - prove paths outside `sendTx` (cancel, speed-up, test wallets) opt
  //     in via `proveTxWithProgress`'s `sync` flag.
  // There is no boot-time sync. The one operation that can legitimately run
  // before any consumer-driven sync — `updateContract`'s anchor read during
  // contract registration — syncs internally in the PXE.
  //
  // ANCHOR PIN: adopting a newer anchor block wipes the PXE's contract-sync
  // cache (`BlockSynchronizer.updateAnchorBlockHeader` →
  // `ContractSyncService.wipe()`), which forces the next execution to re-run
  // the full `sync_state` note-discovery pipeline — tens of seconds of
  // sequential node RPCs on a populated account. A background read syncing
  // mid-send (e.g. an app-became-active balance refresh between the send's
  // simulation job and its prove job) therefore makes witgen re-pay the
  // discovery the simulation just did, and re-opens the very
  // sim-vs-attestation anchor-drift window the single top-of-send sync
  // exists to close. So: while a send is in flight, the read-path entry
  // points SKIP their per-operation sync and execute against the pinned
  // anchor. The guarantee is "no anchor adoption mid-send", not read
  // ordering: a pinned read returns data at the send's anchor, at most one
  // send-duration stale — acceptable for every current read consumer
  // (balances, events, profiling), and largely what they got anyway since
  // the PXE's serial job queue delays their PXE legs behind the send's jobs.
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Depth of in-flight `sendTx` calls holding the anchor pin (depth rather
   * than a boolean purely as re-entrancy hygiene; sends are single-flight).
   * Guarded sync points consult it via {@link syncPXEUnlessPinned}.
   */
  private anchorPinDepth = 0

  /**
   * Per-operation entry sync for read paths: syncs the PXE unless a send is
   * in flight, in which case the read executes against the send's pinned
   * anchor (see the ANCHOR PIN note above).
   */
  private async syncPXEUnlessPinned(): Promise<void> {
    if (this.anchorPinDepth > 0) {
      return
    }
    await this.pxe.sync()
  }

  override async executeUtility(
    call: FunctionCall,
    opts: ExecuteUtilityOptions,
  ): Promise<UtilityExecutionResult> {
    await this.syncPXEUnlessPinned()
    return super.executeUtility(call, opts)
  }

  /**
   * Utility read against the PXE's current anchor, with no entry sync. For a caller that has just
   * paid a sync on this wallet (the transfer scan tick reads events, then the balance, on one
   * sync); a cold caller gets whatever anchor the last sync left.
   */
  executeUtilityAssumingSynced(
    call: FunctionCall,
    opts: ExecuteUtilityOptions,
  ): Promise<UtilityExecutionResult> {
    return super.executeUtility(call, opts)
  }

  /**
   * Read events and another projection after one sync. Concurrent wallet operations may advance
   * PXE, so validate the full header (including same-height reorgs) before returning either result.
   * A changed anchor rejects the snapshot; callers retry rather than publish mixed state.
   */
  async getPrivateEventsSnapshot<T, P>(
    eventDef: EventMetadataDefinition,
    eventFilter: PrivateEventFilter,
    readProjection: () => Promise<P>,
  ): Promise<{ events: PrivateEvent<T>[]; projection: P; anchorBlock: number }> {
    await this.syncPXEUnlessPinned()
    const before = await this.pxe.getSyncedBlockHeader()
    const beforeHash = (await before.hash()).toString()
    const events = await super.getPrivateEvents<T>(eventDef, eventFilter)
    const projection = await readProjection()
    const after = await this.pxe.getSyncedBlockHeader()
    if ((await after.hash()).toString() !== beforeHash) {
      throw new Error("PXE anchor changed during wallet snapshot; retry the read")
    }
    return { events, projection, anchorBlock: Number(before.globalVariables.blockNumber) }
  }

  override async getPrivateEvents<T>(
    eventDef: EventMetadataDefinition,
    eventFilter: PrivateEventFilter,
  ): Promise<PrivateEvent<T>[]> {
    await this.syncPXEUnlessPinned()
    return super.getPrivateEvents(eventDef, eventFilter)
  }

  override async profileTx(
    executionPayload: ExecutionPayload,
    opts: ProfileOptions,
  ): Promise<TxProfileResult> {
    await this.syncPXEUnlessPinned()
    return super.profileTx(executionPayload, opts)
  }

  /**
   * Override sendTx to drive provingProgress events at the wallet boundary
   * AND to plumb the cancel/speed-up concurrency model.
   *
   * Emit positions (intentional):
   *   - emitReset() at entry — clears stale state from a prior tx.
   *   - emitStageStart(Simulating) immediately before pxe.proveTx (inside proveTxWithProgress).
   *     Simulating complete + Witgen / Proving fire from BBRNPrivateKernelProver (mobile) or do
   *     not fire at all (backend/web — partial progression is intentional).
   *   - emitStageStart(Mining) AFTER provenTx.toTx() but BEFORE aztecNode.sendTx so the toast
   *     only flips to Mining when the wallet is about to actually submit.
   *
   * Three top-level branches:
   *   1. Parked-prove fast path: if a parked prove exists and the canonical
   *      submission key matches, reuse the parked promise — skip prove + scope.
   *   2. Parked-prove mismatch: discard the parked slot and fall through to (3).
   *   3. Normal path: open a `withProvingScope`, build/prove/submit, persist via
   *      `pendingTxStore.create` adjacent to `node.sendTx` (submit-then-write).
   *
   * Submit-then-write ordering: `node.sendTx` first, then
   * `pendingTxStore.create` on success. Submit-error path then has nothing to
   * remove — fewer crash-window failure modes than write-then-submit.
   */
  override async sendTx<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    opts: SendOptions<W> & {
      operationId?: string
      /**
       * Original-flow kind that originated this tx. Threaded through:
       *   - op-id minting (`nextOperationId(kind ?? "send")`)
       *   - `withProvingScope({ kind, ... })`
       *   - `persistPendingRecord({ kind, ... })`
       *   - `cancelled-local` outer-catch emission (`{ kind, ... }`)
       * Defaults to `"send"` for back-compat with existing call sites that
       * pre-date this option. Withdraw and paylink-create call sites pass
       * `kind: "withdraw"` and `kind: "paylink-create"` respectively.
       */
      kind?: OriginalFlowKind
      /**
       * Staged execution (see `stagedExecution.ts`): maps the kernelless
       * pre-simulation's result to the production payload that actually gets
       * proven and submitted. When present, the payload handed to `sendTx`
       * is treated as *preparatory* — it is simulated (one PXE pass: authwit
       * capture + gas estimation) but never proven; the finalizer's payload
       * replaces it for everything downstream (parked-prove keying, tx
       * request build, prove, persist). Gas limits become
       * `estimate(pre-sim) + finalize.gasDelta`, and the proven tx is
       * checked against them before submission.
       *
       * The oxide/TEE oxide-token dispatch (`buildTeeOperation`) is the
       * canonical producer; it threads this through
       * `BuildTeeOperationSendOpts` → `sendAndWait` → here.
       */
      finalize?: PayloadFinalizer
      /**
       * Lazy-start simulation gate. When supplied (the UI starts `sendTx`
       * speculatively at confirmation-modal mount), `sendTx` runs sync +
       * pre-simulation + staged TEE finalize + gas estimation + (zero-witness)
       * authwit capture — work that hits the node and uses the TEE signer but
       * produces NO passkey/user-account signature, NO proving scope, and NO
       * submit — then BLOCKS on this promise before any of those gated
       * operations (i.e. before `tryParkedFastPath`). Resolve to proceed into
       * `buildSendRequest` (passkey) → prove → submit; reject with an
       * AbortError (`makeAbortError`) to abort cleanly pre-sign — the rejection
       * rethrows as a prelude AbortError (`provingScopeEntered === false`, so
       * the outer catch emits no terminal state) and the `finally` releases the
       * anchor pin. Undefined for every existing caller — fully behavior-neutral
       * on that path (the gate block is skipped).
       */
      confirmGate?: Promise<unknown>
      /**
       * Cancel predicate — threaded the same way as `confirmGate` (service
       * `sendAndWait` bag → `ServiceBase.mergedSendOptions` → here). Read one
       * last time immediately before the passkey sign inside the entrypoint
       * (`ObsidionAccountEntrypoint.createTxExecutionRequest`) so an off-chain
       * cancel landing in the confirm→sign window aborts BEFORE the OS sheet
       * appears. Undefined for callers that don't wire cancellation.
       */
      isCancelled?: () => boolean
    },
  ): Promise<SendReturn<W>> {
    // Dedicated time-perf benchmark flag (docs/plans/2026-06-03-001). Read
    // BEFORE the entry sync below — the sync is the first phase the benchmark
    // times. Cheap env read; when off, every benchmark span / registry write
    // below is bypassed.
    const timingBench = readTimingBenchFlag()

    // Single-flight for the pin's whole lifetime. A second send that starts here re-selects the
    // notes the first is spending; the chain then rejects it with "Existing nullifier".
    // withProvingScope cannot close that window — it is entered only after sync, simulation,
    // finalize, and confirmGate.
    if (this.anchorPinDepth > 0) {
      const err = new Error("Another transaction is still in progress")
      err.name = "LocalProvingInFlight"
      throw err
    }

    // Anchor pin (see the manual-sync section): acquired BEFORE the entry
    // sync so there is no unpinned await window anywhere in the send — a
    // read entering during the entry sync is already gated. Released exactly
    // once per acquisition via `releaseAnchorPin` (idempotent closure) on
    // every exit path: entry-sync failure, NO_FROM delegate, the main
    // try's finally (success, park, throw, abort).
    this.anchorPinDepth++
    let pinReleased = false
    const releaseAnchorPin = (): void => {
      if (!pinReleased) {
        pinReleased = true
        this.anchorPinDepth--
      }
    }

    // Manual PXE sync (see `create`): THE sync point for the whole send.
    // With `autoSync: false`, the internal pre-simulation, the staged
    // finalize (TEE attestation), and proving all execute against the anchor
    // block this sync establishes — one PXE pass instead of the three the
    // auto-syncing PXE performed, and no window for note-selection drift
    // between what an external signer attests and what gets proven.
    //
    // Benchmark `sync` phase = this span (plus the ~0 residual the prove
    // stats still report). Held as a local until the post-submit prove-leg
    // contribution — it dies silently on the NO_FROM early return below and
    // is never written to the registry on its own.
    let entrySyncMs = 0
    try {
      const t_entrySync = timingBench ? benchNow() : 0
      await this.pxe.sync()
      entrySyncMs = timingBench ? benchNow() - t_entrySync : 0
    } catch (err) {
      releaseAnchorPin()
      throw err
    }

    // NO_FROM sends (FPC-sponsored batches — including staged TEE finalizes —
    // and signerless deploys like `createAdminAccount`) ride the SAME pipeline
    // below: `simulateTxAssumingSynced` and `buildSendRequest` both dispatch
    // to upstream's `DefaultEntrypoint` when `from === NO_FROM`, so the single
    // top-of-send sync, the staged `finalize`, gas-delta enforcement, and the
    // parked-prove machinery all apply uniformly. Pending-record persistence
    // is the one exception (see the persist site: no user fee leg to bump).

    const proveTxPerfLogs = readPerfLogFlag()
    // Single-simulation wall-clock, spanned at step 0 below and handed to the
    // registry's prove-leg contribution after submit.
    let simulationMs = 0
    let simFunctions: ReturnType<typeof extractSimFunctions>

    const buckets = proveTxPerfLogs ? new PerfBucketAccumulator() : null
    buckets?.subscribe()
    const t_total_start = Date.now()

    // Resolve the op id at the top of sendTx (outside withProvingScope)
    // so the AbortError catch below has it even after withProvingScope's
    // finally has cleared the registry context. The caller-supplied id (from
    // the React layer's `nextOperationId(<kind>)` mint) takes precedence so
    // the synth row's op id matches the wallet's emissions.
    //
    // default the auto-mint kind from `opts.kind ?? "send"` so
    // withdraw and paylink-create flows produce kind-prefixed op-ids when
    // they don't supply their own. Send call sites that omit `opts.kind` keep
    // the existing `send_*` shape — behaviorally inert for PR1.
    const flowKind: OriginalFlowKind = opts.kind ?? "send"
    const opId: string = opts.operationId ?? _nextOperationId(flowKind)
    // Prelude AbortErrors (before withProvingScope is entered) must
    // NOT emit a terminal-state — there's nothing to cancel. The flag is
    // flipped inside withProvingScope immediately after registerOperationContext.
    let provingScopeEntered = false

    try {
      // Inside the try so a throwing progress listener cannot leak the
      // anchor pin (emitReset invokes EventEmitter listeners synchronously).
      // Position is otherwise unchanged: nothing user-visible happens
      // between here and the old emit site.
      provingProgress.emitReset()

      // [LazySim debug] confirm whether the gate threaded UI→SDK and whether
      // it's truthy here (absence of the later "gate reached" log + this telling
      // us confirmGate=false ⇒ threading drop; confirmGate=true but no "gate
      // reached" ⇒ a pre-gate throw in sim/finalize).
      if (timingBench) {
        // [LazySim anchor-drift probe] Log the PXE's synced anchor block at
        // sim-start. Compared against the proven tx's anchor block (logged
        // post-witgen below): equal ⇒ the anchor held across sim→witgen (the
        // witgen note-discovery is a pre-existing backlog at the pinned
        // anchor); proven > sim ⇒ the anchor drifted mid-send (cache wipe →
        // re-validation). TEMPORARY diagnostic.
        let simAnchorBlock = "?"
        try {
          const h = await this.pxe.getSyncedBlockHeader()
          simAnchorBlock = h.globalVariables.blockNumber.toString()
        } catch {
          /* bench-only; ignore */
        }
        this.log.info(
          `[LazySim] sendTx entry op=${opId} confirmGate=${
            opts.confirmGate !== undefined
          } simAnchorBlock=${simAnchorBlock}`,
        )
      }

      // Always compute fee options first — both the parked-fast-path and the
      // normal path need them (the fast-path uses them only to compute the
      // candidate canonical key; the prove was done with the parked feeOptions).
      let feeOptions = await this.completeFeeOptions({
        from: opts.from,
        feePayer: executionPayload.feePayer,
        gasSettings: opts.fee?.gasSettings,
      })

      // ─── (0) Kernelless pre-simulation ──────────────────────────────────
      //
      // Routed through `wallet.simulateTx` so the upstream split-and-merge
      // takes care of (a) public-static fast-path, (b) stub-account
      // overrides on the entrypoint leg. The result drives two side-effects:
      //
      //   - `authWitnesses`: contract code emitted `CallAuthorizationRequest`s
      //     via `emit_offchain_effect` during simulation. We capture them and
      //     hand them back to the same payload so proving sees the witnesses
      //     it needs without the caller having to know about them.
      //
      //   - `gasSettings`: `getGasLimits(simResult)` gives us the EXACT gas
      //     the prove will consume. Replaces the prior `GasSettings.fallback`
      //     default that systematically over-allocated and starved
      //     SubscriptionFPC-style fee paths.
      //
      // Padding is intentionally `0` -- this wallet treats gas as
      // deterministic per call (the upstream estimator's output is exact for
      // given inputs). Caller-supplied `opts.fee.gasSettings.{gasLimits,
      // teardownGasLimits}` still wins -- only the simulation-derived limits
      // fill in where the caller left them blank.
      //
      // Position matters: the parked-fast-path's canonical key reads from
      // (effectivePayload, feeOptions, txNonce). The staged finalize, the
      // authwit appends to `effectivePayload.authWitnesses`, AND the gas
      // overwrite all happen BEFORE the fast-path check, so the candidate
      // key the fast-path computes matches the parked key (which was
      // computed post-simulation in the original sendTx call).
      const t_simulation = timingBench ? benchNow() : 0
      const simResult = await this.simulateTxAssumingSynced(
        executionPayload,
        {
          from: opts.from,
          additionalScopes: opts.additionalScopes,
          sendMessagesAs: opts.sendMessagesAs,
          skipTxValidation: true,
          skipFeeEnforcement: true,
          // Caller-declared limits bind the estimation pass too. Contracts that
          // assert on declared gas — every FPC's max-fee check — see the
          // estimation defaults otherwise, which are an order of magnitude above
          // any real tx and reject batches the real send would have paid for.
          fee: opts.fee,
        },
        // v5 removed the fee.estimateGas flag; simulate always returns gasUsed.
        // Flag the estimation pass so completeFeeOptions loosens gas for the sim.
        true,
      )
      if (timingBench) {
        simulationMs = benchNow() - t_simulation
        // Per-function sim breakdown (docs/plans/2026-06-04-001). Defensive:
        // benchmark capture must never throw into the send path.
        try {
          simFunctions = extractSimFunctions(simResult.stats?.timings)
        } catch {
          simFunctions = undefined
        }
      }

      const offchainEffects = collectOffchainEffects(simResult.privateExecutionResult)
      const capturedWitnesses = await Promise.all(
        offchainEffects.map(async (effect) => {
          try {
            const req = await CallAuthorizationRequest.fromFields(effect.data)
            return await this.createAuthWit(req.onBehalfOf, {
              consumer: effect.contractAddress,
              innerHash: req.innerHash,
            })
          } catch {
            // Non-authwit offchain effects (e.g. paylink ciphertext payloads)
            // also flow through `emit_offchain_effect`. `fromFields` rejects
            // those, and we silently ignore -- they're not our problem here.
            return undefined
          }
        }),
      )
      // ─── (0b) Staged finalize ───────────────────────────────────────────
      //
      // When the caller supplied a `finalize` hook (staged execution, see
      // `stagedExecution.ts`), the simulated payload was only preparatory:
      // hand the simulation result to the finalizer and prove the payload it
      // returns instead. Everything below this point (parked-prove keying,
      // suspend marker, tx request build, persist) operates on
      // `effectivePayload`.
      //
      // The finalizer runs OUTSIDE `withProvingScope` — a throw here (e.g. a
      // remote signer timeout) surfaces as a plain sendTx rejection, with no
      // proving-progress terminal state to emit.
      let effectivePayload = executionPayload
      let declaredDeltaGas = Gas.empty()
      if (opts.finalize) {
        const finalized = await opts.finalize(simResult)
        // Fee options were computed from the simulated payload's feePayer
        // and are not re-derived — a finalizer that changes the fee leg
        // would silently desync them. Fail closed on mismatch.
        const simFeePayer = executionPayload.feePayer
        const finalFeePayer = finalized.payload.feePayer
        const feePayerMatches =
          simFeePayer === undefined || finalFeePayer === undefined
            ? simFeePayer === finalFeePayer
            : simFeePayer.equals(finalFeePayer)
        if (!feePayerMatches) {
          throw new Error(
            `sendTx finalize: finalized payload feePayer (${
              finalFeePayer?.toString() ?? "none"
            }) ` + `differs from the simulated payload's (${simFeePayer?.toString() ?? "none"})`,
          )
        }
        effectivePayload = finalized.payload
        if (finalized.gasDelta) {
          const { daGas, l2Gas } = finalized.gasDelta
          // Sanity only — correctness is enforced by the kernel tail's
          // in-circuit `gasUsed <= gasLimits` assert and the pre-submission
          // guard below. A negative/NaN delta is a finalizer bug worth a
          // targeted error rather than a downstream Gas-arithmetic surprise.
          if (
            !Number.isSafeInteger(daGas) ||
            !Number.isSafeInteger(l2Gas) ||
            daGas < 0 ||
            l2Gas < 0
          ) {
            throw new Error(
              `sendTx finalize: invalid gasDelta (da=${daGas}, l2=${l2Gas}) — must be non-negative integers`,
            )
          }
          declaredDeltaGas = finalized.gasDelta
        }
      }

      // Dedupe by `requestHash` before appending. `sendTx` reuses the same
      // `ExecutionPayload` across the parked-prove fast path and any retry,
      // so re-running pre-simulation against an already-augmented payload
      // would double-add the same authwit. The duplicate would shift
      // `intentHashes` (different array → different `compute_intents_hash`
      // result) and de-sync the entrypoint ABI param from the capsule the
      // entrypoint installs, even with the capsule-displacement fix in
      // `ObsidionAccountEntrypoint.withEntrypointIntentCapsule`.
      //
      // On the staged path the witnesses were captured from the preparatory
      // payload's simulation but belong on the finalized payload — the op
      // calls that emitted the `CallAuthorizationRequest`s are identical in
      // both shapes (the finalizer only swaps capsules and appends calls).
      for (const aw of capturedWitnesses) {
        if (
          aw &&
          !effectivePayload.authWitnesses.some((existing) =>
            existing.requestHash.equals(aw.requestHash),
          )
        ) {
          effectivePayload.authWitnesses.push(aw)
        }
      }

      // Gas limits: simulation-derived exact estimate, plus the
      // finalizer-declared gas delta on the staged path (the finalized
      // payload's extra consumption — e.g. oxide `publish_da` private logs —
      // was not part of the simulation). Caller-supplied
      // `opts.fee.gasSettings.{gasLimits, teardownGasLimits}` still wins
      // wholesale — only the simulation-derived limits fill in where the
      // caller left them blank.
      // v5 getGasLimits takes (gasUsed, maxTxGasLimits, pad); the network's
      // per-tx admission ceiling comes from node info txsLimits.gas.
      const { txsLimits } = await this.node.getNodeInfo()
      const estimated = getGasLimits(simResult.gasUsed, Gas.from(txsLimits.gas), 0)
      const accurateGasSettings = GasSettings.from({
        ...feeOptions.gasSettings,
        gasLimits: opts.fee?.gasSettings?.gasLimits ?? estimated.gasLimits.add(declaredDeltaGas),
        teardownGasLimits: opts.fee?.gasSettings?.teardownGasLimits ?? estimated.teardownGasLimits,
      })
      feeOptions = { ...feeOptions, gasSettings: accurateGasSettings }

      // ─── Confirm gate (lazy-start simulation) ──────────────────────────
      // Everything above this point has NO passkey/user-account signature, NO
      // proving scope, and NO node submit — though it DOES hit the node
      // (pre-sim, fee options) and DOES use the TEE signer (staged finalize),
      // and builds zero-witness inner authwits (no passkey; see
      // ObsidionAccount.createAuthWit). When the UI started this send
      // speculatively at confirmation-modal mount, block here until the user
      // confirms. The gate rejects (AbortError) on dismiss/TTL/teardown; that
      // rethrows as a prelude AbortError (provingScopeEntered === false → no
      // terminal emit at the outer catch) and the finally releases the anchor
      // pin. Nothing below — parked fast path (entrypoint-signs + can submit),
      // buildSendRequest (passkey), prove, aztecNode.sendTx — runs until the
      // gate resolves. Absent for every existing caller → block skipped,
      // behavior unchanged.
      if (opts.confirmGate) {
        const t_gate = timingBench ? benchNow() : 0
        if (timingBench) {
          this.log.info(
            `[LazySim] gate reached op=${opId} preConfirmMs=${Math.round(
              entrySyncMs + simulationMs,
            )} (sync+sim; awaiting user confirm before sign/prove/submit)`,
          )
        }
        try {
          await opts.confirmGate
        } catch (gateErr) {
          if (timingBench) {
            this.log.info(
              `[LazySim] gate rejected op=${opId} gateWaitMs=${Math.round(
                benchNow() - t_gate,
              )} reason=${(gateErr as Error)?.name ?? "unknown"}`,
            )
          }
          throw gateErr
        }
        if (timingBench) {
          this.log.info(
            `[LazySim] gate resolved op=${opId} gateWaitMs=${Math.round(
              benchNow() - t_gate,
            )} — proceeding to sign/prove/submit`,
          )
        }
      }

      // ─── (1) Parked-prove fast path ─────────────────────────────────────
      const parkedFastPath = await this.tryParkedFastPath(effectivePayload, feeOptions, opts)
      if (parkedFastPath !== undefined) {
        return parkedFastPath as SendReturn<W>
      }

      // ─── (3) Normal path ────────────────────────────────────────────────
      const t_pre_prove_start = Date.now()
      const txNonce = Fr.random()
      const { txRequest, canonicalKey } = await this.buildSendRequest(
        effectivePayload,
        opts.from,
        feeOptions,
        txNonce,
        opts.isCancelled,
      )
      const pre_prove_ms = Date.now() - t_pre_prove_start

      const scopeResult = await this.withProvingScope(
        async (ctx) => {
          // Defensive abort check (top of scope body, after emitReset upstream).
          throwIfCancelled()

          // Kick off the prove WITHOUT awaiting — this gives `suspendCurrentProve`
          // a window to grab the unawaited promise via the pending-suspend marker.
          const provePromise = proveTxWithProgress(
            this.pxe,
            txRequest,
            {
              scopes: this.scopesFrom(opts.from, opts.additionalScopes ?? [], opts.sendMessagesAs),
              senderForTags: this.senderForTagsFrom(opts.from, opts.sendMessagesAs),
            },
            { perfLog: proveTxPerfLogs, logger: this.log },
          )
          // Pre-attach a guarded rejection handler on the bare promise so a
          // background failure after a discard cannot surface as
          // `unhandledrejection`. The actual await below (or the parked-slot's
          // own identity-guarded handler from `suspendCurrentProve`) is the
          // primary consumer; this is just the safety net for the orphan case.
          provePromise.catch(() => {})

          // Suspend coordination uses a deferred resolution: the pending-suspend
          // marker lets `suspendCurrentProve` (called from outside the scope)
          // (a) grab `provePromise` for the parked slot, AND (b) settle this
          // deferred so the scope returns a `ParkSentinel` immediately, without
          // waiting for the prove to finish. Without this, the scope would
          // block until the prove resolved before observing the suspend.
          let onSuspend!: (key: string) => void
          const suspendDeferred = new Promise<ParkSentinel>((resolve) => {
            onSuspend = (key: string) => resolve(new ParkSentinel(key))
          })
          this._pendingSuspendMarker = {
            operationId: ctx.operationId,
            promise: provePromise,
            payload: effectivePayload,
            feeOptions,
            txNonce,
            canonicalKey,
            alreadySubmitted: false,
            onSuspend,
          }

          let provenTx: TxProvingResult
          // Prove-side benchmark scalars, read+cached in-process BEFORE
          // `toTx()` so a benchmarked sample never depends on post-prove
          // transforms; contributed to the registry after a successful submit.
          let benchProveScalars: ReturnType<typeof extractProveTimings> = null
          try {
            // Race: whichever happens first wins.
            //   - prove resolves → continue to submit + persist below
            //   - prove rejects  → throw (caught by outer catch)
            //   - suspend fires  → return ParkSentinel (and prove keeps running)
            const winner = await Promise.race([provePromise, suspendDeferred])

            if (winner instanceof ParkSentinel) {
              return winner
            }

            // Belt-and-suspenders against a microtask race: the user's
            // `suspendCurrentProve` may have set `this.parkedProve` after
            // `Promise.race` already locked in `provenTx`. If a parked slot
            // for OUR operationId now exists, honor it — return ParkSentinel
            // and let the parked slot own the eventual submit on retap.
            const slot = this.parkedProve
            if (slot && slot.operationId === ctx.operationId) {
              return new ParkSentinel(slot.key)
            }

            provenTx = winner
            // Defensive: extraction must never throw into the send path — a
            // malformed/unexpected stats shape degrades to `null` (incomplete).
            if (timingBench) {
              try {
                benchProveScalars = extractProveTimings(provenTx.stats?.timings)
              } catch {
                benchProveScalars = null
              }
            }
          } finally {
            // Clear the marker; the prove outcome is decided. Submit + persist
            // below run after the marker is cleared so suspendCurrentProve sees
            // the post-prove ctx.submitStarted flag instead.
            if (this._pendingSuspendMarker?.operationId === ctx.operationId) {
              this._pendingSuspendMarker = undefined
            }
          }

          // ─── Post-prove submit + persist (now inside the scope) ───
          // Moving submit + persist INSIDE the proving scope means `ctx` is
          // still registered with `provingProgress` while the wallet talks
          // to the node and writes the pending record. That keeps the
          // `submitStarted` flag-flip below reachable to `requestLocalCancel`
          // for the in-flow modal-mounted Cancel UX — without this shape,
          // the scope's finally would have already cleared the context and
          // a tap during submit would land as `'no-active-prove'` instead of
          // the correct `'too-late'`.

          // Pre-submission gas guard: the proven tail's metered gas must fit
          // the limits frozen at estimation time (simulation estimate plus
          // any priced finalize deltas). The sequencer would reject an
          // over-limit tx anyway — failing here is free and the typed error
          // says whether to suspect the finalizer's declaration or
          // estimation drift.
          assertProvenGasWithinLimits(
            provenTx.publicInputs.gasUsed,
            feeOptions.gasSettings.gasLimits,
            opts.finalize
              ? "Staged send: the finalizer's gasDelta likely under-declares what the finalized payload consumes."
              : "The simulation-derived estimate diverged from proving (PXE state may have changed between the two).",
          )

          if (timingBench) {
            // [LazySim anchor-drift probe] Proven tx's anchor block vs the LIVE
            // chain tip at prove time. With autoSync:false the anchor is frozen
            // at the entry sync, so simAnchorBlock===provenAnchorBlock is
            // GUARANTEED regardless of whether a block arrived — equal anchors
            // alone can't prove the pin held. `chainTip` is the independent
            // witness (a node RPC read; does NOT sync/adopt an anchor):
            //   chainTip  > provenAnchorBlock (===simAnchorBlock) ⇒ a block
            //     landed during the window and the pin HELD against it ⇒ fix
            //     demonstrably works.
            //   chainTip === provenAnchorBlock ⇒ no block crossed this window ⇒
            //     inconclusive, re-run. TEMPORARY diagnostic.
            let chainTip = "?"
            try {
              chainTip = (await this.aztecNode.getBlockNumber()).toString()
            } catch {
              /* bench-only; ignore */
            }
            this.log.info(
              `[LazySim] proven anchor op=${opId} provenAnchorBlock=${provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.blockNumber.toString()} chainTip=${chainTip}`,
            )

            // [LazySim nullifier-collision probe] The tx's emitted nullifiers,
            // in protocol order. Index 0 is the nonce-generator nullifier
            // poseidon2([tx_nonce]) — fresh `Fr.random()` per run, so it
            // ALWAYS differs across runs. The remaining entries are the
            // `destroy_note` spent-balance-note nullifiers — a deterministic
            // function of the SELECTED note's content (not the anchor). The
            // "Invalid tx: Existing nullifier" hypothesis: two back-to-back
            // sends re-select the same un-mined-spent note, so a FAILING run's
            // spent-note nullifier MATCHES the prior successful run's while the
            // index-0 entry differs. Diff this line across consecutive runs to
            // confirm same-note re-selection. TEMPORARY diagnostic.
            try {
              const nullifiers = provenTx.publicInputs
                .getNonEmptyNullifiers()
                .map((n) => n.toString())
              this.log.info(
                `[LazySim] proven nullifiers op=${opId} count=${
                  nullifiers.length
                } [${nullifiers.join(", ")}]`,
              )
            } catch {
              /* bench-only; ignore */
            }
          }

          const offchainOutput = extractOffchainOutput(
            provenTx.getOffchainEffects(),
            provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp,
          )
          const tx = await provenTx.toTx()
          const txHash = tx.getTxHash()
          if (await this.aztecNode.getTxEffect(txHash)) {
            throw new Error(`A settled tx with equal hash ${txHash.toString()} exists.`)
          }

          // Final abort seam. After this point, `requestLocalCancel`
          // returns 'too-late' — we are committed to submitting.
          throwIfCancelled()

          // flag submit-started BEFORE `aztecNode.sendTx` so a tap during
          // submit + persist lands as `requestLocalCancel → 'too-late'` rather
          // than `'aborted-local'`. The flag is read by `requestLocalCancel`
          // and `suspendCurrentProve` to gate the late-window guard. The
          // wallet's submit code below has no `throwIfCancelled` between
          // `sendTx` and `persistPendingRecord`; the abort signal would be
          // ignored if fired here, so we make the cancel call return without
          // firing it at all.
          ctx.submitStarted = true

          // pass op id so the new
          // `TxLifecycleService.subscribeToProvingProgress` bridge can map this
          // event to the synth row's queueId and flip `detailedStatus = MINING`
          // synchronously, BEFORE `aztecNode.sendTx` runs. That gives the cancel
          // router a clean pre-/post-submit boundary on the in-memory tracker.
          //
          // Also pass the real `txHash` (computed client-side from the proven
          // tx, available here BEFORE submit). The bridge writes it onto the
          // synth row so the post-submit cancel router can use the real hash
          // immediately — without waiting for `usePaymentFlow.then` to call
          // `patchTxHashForQueue` after `sendToken` returns (which only fires
          // post-mining via ServiceBase.sendAndWait, by which point on-chain
          // RBF is already too late).
          provingProgress.emitStageStart(ProvingStage.Mining, opId, txHash.toString())
          this.log.debug(`Sending transaction ${txHash}`)

          await this.aztecNode.sendTx(tx).catch((err) => {
            throw this.contextualizeError(err, inspect(tx))
          })
          this.log.info(`Sent transaction ${txHash}`)

          // Benchmark prove-leg contribution — ONLY after a successful
          // submit, so a tx that proved but failed to submit never finalizes a
          // sample. Sits BEFORE the persist below intentionally: a
          // persist-error rep is still on-chain, so its sample is real.
          // Gated on staged sends with a CALLER-supplied operationId,
          // symmetric with the finalizer's `contributeTee` gate — an unstaged
          // send has no TEE leg to pair with, and a wallet-minted id is
          // invisible to the finalizer; contributing either would only mint a
          // never-finalizable orphan. `sync` = the entry `pxe.sync()` span plus
          // the residual prove-stats sync; `incomplete` when prove stats were
          // absent (never zeros-as-data). The registry auto-finalizes once
          // the TEE leg (finalizer) also reports.
          if (timingBench && opts.finalize && opts.operationId) {
            benchmarkRegistry.contributeProve(opId, {
              flow: flowKind,
              sync: entrySyncMs + (benchProveScalars?.sync ?? 0),
              simulation: simulationMs,
              userWitgen: benchProveScalars?.userWitgen ?? 0,
              kernelWitgen: benchProveScalars?.kernelWitgen ?? 0,
              proving: benchProveScalars?.proving ?? 0,
              unaccounted: benchProveScalars?.unaccounted ?? 0,
              incomplete: benchProveScalars === null,
              simFunctions,
            })
          }

          // Submit-then-write: persist the record adjacent to a successful
          // submit. Wrap the persist failure in a typed error so the caller
          // can discriminate "submitted but tracking failed" from generic
          // non-AbortErrors. The tx is on-chain regardless; UX should reflect
          // that rather than mis-classifying it as a generic send failure.
          // NO_FROM txs skip tracking: cancel/speed-up build their
          // replacement through the ACCOUNT entrypoint, and a sponsored batch
          // has no user fee leg to bump.
          if (opts.from !== NO_FROM) {
            try {
              // TODO(paylink self-tag): record drops opts.sendMessagesAs, so a
              // later speed-up re-tags (creator → paylink). See the speedup prove.
              await this.persistPendingRecord({
                txHash: txHash.toString(),
                txNonce,
                from: opts.from,
                executionPayload: effectivePayload,
                feeOptions,
                kind: flowKind,
                kernelExpirationTimestamp: provenTx.publicInputs.expirationTimestamp,
              })
            } catch (persistErr) {
              throw new SubmittedPendingRecordPersistError(
                txHash.toString(),
                persistErr instanceof Error ? persistErr : new Error(String(persistErr)),
              )
            }
          }

          return { txHash, offchainOutput }
        },
        flowKind,
        {
          operationId: opId,
          onScopeEntered: () => {
            provingScopeEntered = true
          },
        },
      )

      // If the scope returned a park sentinel, return the parked branch.
      if (scopeResult instanceof ParkSentinel) {
        return {
          status: "parked",
          parkedProveKey: scopeResult.parkedProveKey,
        } as unknown as SendReturn<W>
      }

      const { txHash, offchainOutput } = scopeResult

      if (proveTxPerfLogs && buckets) {
        const { sim, witgen, prove } = buckets.snapshot()
        const t_total_ms = Date.now() - t_total_start
        this.log.info(
          `[Perf][ProveTx] pre_prove=${pre_prove_ms}ms sim=${sim}ms witgen=${witgen}ms prove=${prove}ms total=${t_total_ms}ms`,
        )
      }

      if (opts.wait === NO_WAIT) {
        return { txHash, ...offchainOutput } as SendReturn<W>
      }

      const waitOpts = typeof opts.wait === "object" ? opts.wait : undefined
      const receipt = await waitForTx(this.aztecNode, txHash, {
        ...this.defaultWaitOpts,
        ...waitOpts,
      })
      provingProgress.emitStageComplete(ProvingStage.Mining, opId)

      if (receipt.isMined() && receipt.debugLogs?.length) {
        await displayDebugLogs(receipt.debugLogs, this.getContractName.bind(this))
      }

      return { receipt, ...offchainOutput } as SendReturn<W>
    } catch (err) {
      // Gate the `cancelled-local` emit on `provingScopeEntered`. An
      // AbortError thrown from the prelude (before `withProvingScope` registered
      // a context) has nothing to terminalize — emit nothing, just rethrow.
      // Generic errors always reset.
      if ((err as Error)?.name === "AbortError") {
        if (provingScopeEntered) {
          provingProgress.emitTerminalState({
            state: "cancelled-local",
            kind: flowKind,
            operationId: opId,
          })
        }
      } else {
        provingProgress.emitReset()
      }
      throw err
    } finally {
      // Release the anchor pin on every exit (success, park, throw, abort).
      // Note this also covers a `wait`-ful caller's `waitForTx` stretch —
      // acceptable: mobile flows send NO_WAIT and return right after submit.
      releaseAnchorPin()
      buckets?.unsubscribe()
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // Cancel + suspend/resume primitives
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Run `fn` inside a fresh `ProvingOperationContext` registered on the
   * proving-progress singleton. Throws `LocalProvingInFlight` (re-thrown
   * unchanged from the registry) if a context is already active — the
   * single-flight invariant for local proves.
   *
   * The `finally` clears the context UNLESS the scope ended via
   * `suspendCurrentProve` — in that case the context stays registered for
   * the parked-prove lifetime so cross-nonce activity-row Cancel/Speed Up
   * is correctly disabled. The context is cleared in the parked
   * fast-path's own `finally` or in `discardParkedProve`.
   */
  public async withProvingScope<T>(
    fn: (ctx: ProvingOperationContext) => Promise<T>,
    kind: TxKind,
    opts?: { operationId?: string; onScopeEntered?: () => void },
  ): Promise<T> {
    const ctx: ProvingOperationContext = {
      abortController: new AbortController(),
      // Caller-supplied op id (synth-row correlation) takes precedence so
      // the React layer's pre-minted id matches what `provingProgress` sees
      // throughout the lifecycle. Without this, the React side would have
      // had to capture the id post-hoc — but `withProvingScope` is invoked
      // INSIDE `sendTx`, after the React caller has already returned.
      operationId: opts?.operationId ?? _nextOperationId(kind),
      kind,
      state: "active",
      submitStarted: false,
    }
    provingProgress.registerOperationContext(ctx)
    // Ordering: set the scope-entered marker
    // immediately after the registry write and before invoking `fn(ctx)`.
    // This way the outer `sendTx` catch's `provingScopeEntered` flag is true
    // for ANY AbortError that fires from inside the body OR from the
    // registered-context-but-not-yet-running window — both are legitimately
    // scope-entered. Prelude AbortErrors (before this point) do not emit a
    // terminal-state.
    opts?.onScopeEntered?.()
    try {
      return await fn(ctx)
    } finally {
      // Suspend leaves `state === 'suspended'` and the parked slot owns the
      // context for cleanup. Anything else (success, error, abort) clears.
      const live = provingProgress.getCurrentOperationContext()
      if (live && live.operationId === ctx.operationId && live.state !== "suspended") {
        provingProgress.clearOperationContext()
      }
    }
  }

  /**
   * Build and prove a Cancel transaction for an in-flight original tx.
   *
   * Single-arg public surface: the SDK reads the persisted `PendingTxRecord`
   * for `originalTxHash` from `this.pendingTxStore` internally. Callers do
   * NOT pass encoded args — the wallet owns the read + decode + prove.
   *
   * Submission is the caller's responsibility (`TxLifecycleService.startRace`
   * lifecycle service). This method only reads, probes, and proves.
   *
   * Flow:
   *  1. Read the record. Reject `Error('NoPendingTxRecord')` if missing —
   *     UI surfaces "this payment is too old to cancel".
   *  2. **Pre-mine probe (skip-only-on-positive-mined).** Wrap
   *     `aztecNode.getTxReceipt` in try/catch. ONLY positive `isMined() === true`
   *     evidence skips. RPC errors, undefined receipts, dropped status, and
   *     unknown-tx shapes ALL proceed to prove.
   *     The immediate-Cancel UX (`CANCEL_VISIBLE_THRESHOLD_MS = 0`) means
   *     the node may not yet have observed the original — those tx-not-found
   *     errors must NOT block the cancel.
   *  3. Bump the original `feeOptions` by 2.5x (auto). Mirrors
   *     `ObsidionFeeJuicePaymentMethod` — clones gas + fees, scales,
   *     ceiling-rounds via `GasFees.mul`.
   *  4. Resolve ovsk + tsk via the injected `MasterKeyProvider`.
   *  5. Build the `entrypoint_cancel` request via `buildCancelTxRequest`.
   *  6. Run inside `withProvingScope(..., 'cancel')` — registers a fresh
   *     `ProvingOperationContext` of kind `'cancel'`, throws
   *     `LocalProvingInFlight` if a regular `sendTx` is mid-prove.
   *  7. Return `{ provenCancelTx, cancelTxHash }`. The caller submits.
   */
  public async proveCancel(
    originalTxHash: string,
  ): Promise<{ skipped: "already-mined" } | { provenCancelTx: ProvenTx; cancelTxHash: string }> {
    // (1) Read the persisted record. The store's `get` returns `undefined`
    // for both "never stored" and "TTL-expired" — both are user-visible as
    // "too old to cancel".
    const record = await this.pendingTxStore.get(originalTxHash)
    if (!record) {
      throw new Error("NoPendingTxRecord")
    }

    // (2) Pre-mine probe — skip-only-on-positive-mined.
    try {
      const receipt = await this.aztecNode.getTxReceipt(originalTxHash as any)
      if (receipt?.isMined?.() === true) {
        return { skipped: "already-mined" }
      }
      // Any other shape (undefined, DROPPED, PENDING, etc.) → fall through
      // to prove-and-submit. The cancel race rules will sort out DROPPED
      // via polling owned by TxLifecycleService.
    } catch {
      // RPC error, transient network, "tx not found in mempool yet" / unknown-tx
      // shapes — all proceed to prove. The error-shape catalog pins the
      // exact strings; we treat ALL throws as "not mined yet, continue".
    }

    // (3) Bump fee 2.5x. Deep-clone gasSettings via `GasSettings.from` so
    // the bumped instance carries the same gas-limits + teardown shape as
    // the original — only the fee dimensions change. `GasFees.mul(2.5)`
    // ceiling-rounds internally so we don't have to.
    const CANCEL_FEE_MULTIPLIER = 2.5
    const originalFee = record.feeOptions
    // Mempool replace-by-fee gates on `priorityFee = min(maxFee, maxPriority)`
    // (see @aztec p2p/tx_pool/priority.ts). If the original tx had empty
    // priority fees, simply scaling them keeps the bumped tx's priority at 0
    // and the replacement is rejected with "Minimum required fee: 1, got: 0".
    // Pin the bumped priority to the bumped max so the cancel actually wins.
    const bumpedMaxFees = originalFee.gasSettings.maxFeesPerGas.mul(CANCEL_FEE_MULTIPLIER)
    const bumpedGasSettings = GasSettings.from({
      gasLimits: originalFee.gasSettings.gasLimits,
      teardownGasLimits: originalFee.gasSettings.teardownGasLimits,
      maxFeesPerGas: bumpedMaxFees,
      maxPriorityFeesPerGas: originalFee.gasSettings.maxPriorityFeesPerGas.isEmpty()
        ? bumpedMaxFees
        : originalFee.gasSettings.maxPriorityFeesPerGas.mul(CANCEL_FEE_MULTIPLIER),
    })
    const bumpedFee: FeeOptions = {
      ...originalFee,
      gasSettings: bumpedGasSettings,
    }

    // (4) Resolve ovsk + tsk. Without a provider, the cancel cannot
    // authenticate. Mobile injects this; the in-memory default does not —
    // tests inject a fake provider explicitly.
    if (!this.masterKeyProvider) {
      throw new Error("MasterKeyProviderRequired")
    }
    const ovsk = await this.masterKeyProvider.getOvsk()
    const tsk = await this.masterKeyProvider.getTsk()

    // (5) Build the `entrypoint_cancel` request. Pass the persisted
    // `feeSetupCall` so the cancel circuit gets the same FPC fee call the
    // original tx used — `bumpedFee.walletFeePaymentMethod` is undefined
    // here because the runtime instance was dropped at encode time.
    const chainInfo = await this.getChainInfo()
    const txRequest = await buildCancelTxRequest({
      from: record.from,
      txNonce: record.txNonce,
      fee: bumpedFee,
      feeSetupCall: record.feeSetupCall,
      masterKey: { ovsk, tsk },
      chainInfo,
    })

    // (6) Prove inside a fresh kind:'cancel' scope. This is where
    // `LocalProvingInFlight` surfaces if a regular send is mid-prove.
    const txProvingResult = await this.withProvingScope(async () => {
      return await proveTxWithProgress(
        this.pxe,
        txRequest,
        {
          scopes: this.scopesFrom(record.from, [], undefined),
          // Cancel emits no balance note, so no sendMessagesAs override (unlike
          // the paylink self-tag on create) — it would be a no-op here.
          senderForTags: this.senderForTagsFrom(record.from),
        },
        // Out-of-sendTx prove path: owns its sync (manual-sync discipline).
        { sync: true },
      )
    }, "cancel")

    // (7) Wrap into a ProvenTx and return. The caller (TxLifecycleService /
    // activity-row hook) owns the actual `node.sendTx` submission.
    const tx = await txProvingResult.toTx()
    const provenCancelTx = new ProvenTx(
      this.aztecNode,
      tx,
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
      this.defaultWaitOpts,
    )
    return {
      provenCancelTx,
      cancelTxHash: tx.getTxHash().toString(),
    }
  }

  // Tested SDK primitive that may support a future in-app auto-retry feature.
  // Not user-facing in alpha (no mobile-UI caller post-PR; the activity-row
  // Speed Up affordance was removed). Exercised by
  // packages/sdk/test/obsidion-wallet/speedup-tx-request.test.ts and
  // packages/sdk/test/testnet/speedup-tx.testnet.test.ts.
  /**
   * Build and prove a Speed Up transaction for an in-flight original tx.
   *
   * Two-arg public surface — the SDK reads the persisted `PendingTxRecord`
   * for `originalTxHash` from `this.pendingTxStore` internally and rebuilds
   * the request from the live `ExecutionPayload` + `FeeOptions` on the record.
   *
   * Speed Up uses the SAME existing `entrypoint` path with the SAME app
   * payload as the original; only the fee multiplier and the resulting tx
   * hash change. The `tx_nonce` is reused so on-chain Noir's
   * `push_tx_nullifier_if_cancellable` produces the SAME nullifier — the
   * node mempool collision keeps only the higher-fee tx.
   *
   * Submission is the caller's responsibility (`TxLifecycleService.startRace`
   * lifecycle service). This method only reads, probes, and proves.
   *
   * Flow:
   *  1. Read the record. Reject `Error('NoPendingTxRecord')` if missing.
   *  2. **Pre-mine probe (skip-only-on-positive-mined).** Same try/catch
   *     semantics as `proveCancel`: only `receipt?.isMined() === true` skips.
   *  3. Validate `multiplier ∈ {1.5, 2, 3}` at runtime.
   *  4. Bump the original `feeOptions` by `multiplier`. Reuses the same
   *     ceiling-rounded `GasFees.mul` as `proveCancel`.
   *  5. Build the speed-up request via `buildSpeedUpTxRequest` — same
   *     entrypoint path, same payload, original `tx_nonce`, `cancellable=true`.
   *  6. Run inside `withProvingScope(..., 'speedup')` — registers a fresh
   *     `ProvingOperationContext` of kind `'speedup'`, throws
   *     `LocalProvingInFlight` if any other prove is in flight.
   *  7. Return `{ provenSpeedUpTx, speedUpTxHash }`. The caller submits.
   */
  public async proveSpeedUp(
    originalTxHash: string,
    multiplier: 1.5 | 2 | 3,
  ): Promise<{ skipped: "already-mined" } | { provenSpeedUpTx: ProvenTx; speedUpTxHash: string }> {
    // Runtime multiplier validation — TS narrowing is not load-bearing at
    // runtime since callers may pass through `as any`.
    if (multiplier !== 1.5 && multiplier !== 2 && multiplier !== 3) {
      throw new Error(
        `InvalidMultiplier: proveSpeedUp expects 1.5, 2, or 3; got ${String(multiplier)}`,
      )
    }

    // (1) Read the persisted record.
    const record = await this.pendingTxStore.get(originalTxHash)
    if (!record) {
      throw new Error("NoPendingTxRecord")
    }

    // (2) Pre-mine probe — skip-only-on-positive-mined.
    try {
      const receipt = await this.aztecNode.getTxReceipt(originalTxHash as any)
      if (receipt?.isMined?.() === true) {
        return { skipped: "already-mined" }
      }
    } catch {
      // RPC error / unknown-tx / transient — proceed to prove.
    }

    // (3) Bump fee by user-picked multiplier. Mirrors `proveCancel`'s
    // ceiling-rounded `GasFees.mul` semantics — fee must be monotonically
    // larger to win the mempool race.
    const originalFee = record.feeOptions
    // See proveCancel above: empty priority on the bumped settings means the
    // mempool sees priority=0 and rejects the replacement with "Minimum
    // required fee: 1, got: 0". Pin priority to the bumped max when original
    // priority is empty.
    const bumpedMaxFees = originalFee.gasSettings.maxFeesPerGas.mul(multiplier)
    const bumpedGasSettings = GasSettings.from({
      gasLimits: originalFee.gasSettings.gasLimits,
      teardownGasLimits: originalFee.gasSettings.teardownGasLimits,
      maxFeesPerGas: bumpedMaxFees,
      maxPriorityFeesPerGas: originalFee.gasSettings.maxPriorityFeesPerGas.isEmpty()
        ? bumpedMaxFees
        : originalFee.gasSettings.maxPriorityFeesPerGas.mul(multiplier),
    })
    const bumpedFee: FeeOptions = {
      ...originalFee,
      gasSettings: bumpedGasSettings,
    }

    // (4) Build the speed-up request — same entrypoint, same payload,
    // original tx_nonce. Pass the persisted `feeSetupCall` so the FPC
    // fee call is reconstituted after the runtime `walletFeePaymentMethod`
    // is dropped on encrypted-store decode (sibling of the cancel
    // unsatisfied-constraint fix).
    const txRequest = await this.buildSpeedUpTxRequest(
      record.from,
      record.txNonce,
      record.executionPayload,
      bumpedFee,
      record.feeSetupCall,
    )

    // (5) Prove inside a fresh kind:'speedup' scope. `LocalProvingInFlight`
    // surfaces if any other local prove is mid-flight.
    const txProvingResult = await this.withProvingScope(async () => {
      return await proveTxWithProgress(
        this.pxe,
        txRequest,
        {
          scopes: this.scopesFrom(record.from, [], undefined),
          // TODO(paylink self-tag): a paylink-create speed-up re-tags
          // (creator → paylink) — record carries no sendMessagesAs and no
          // paylink scope. Harmless today (speed-up UI-unreachable). Fix needs
          // sendMessagesAs + additionalScopes on PendingTxRecord.
          senderForTags: this.senderForTagsFrom(record.from),
        },
        // Out-of-sendTx prove path: owns its sync (manual-sync discipline).
        { sync: true },
      )
    }, "speedup")

    // (6) Wrap into a ProvenTx and return.
    const tx = await txProvingResult.toTx()
    const provenSpeedUpTx = new ProvenTx(
      this.aztecNode,
      tx,
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
      this.defaultWaitOpts,
    )
    return {
      provenSpeedUpTx,
      speedUpTxHash: tx.getTxHash().toString(),
    }
  }

  // Tested SDK primitive paired with proveSpeedUp; kept for the same
  // future auto-retry use case. See note above proveSpeedUp.
  /**
   * Private helper that mirrors upstream's
   * `createTxExecutionRequestFromPayloadAndFee` internals but accepts an
   * explicit `txNonce` (so we can reuse the original) and forces
   * `cancellable: true` (so the on-chain nullifier path runs).
   *
   * Pure builder — no PXE/node IO of its own beyond `getChainInfo` and
   * `getAccountFromAddress`. Takes LIVE `ExecutionPayload` + `FeeOptions`;
   * the caller (`proveSpeedUp`) is responsible for any decode/rebuild from
   * the persisted record.
   */
  private async buildSpeedUpTxRequest(
    from: AztecAddress,
    originalTxNonce: Fr,
    originalExecutionPayload: ExecutionPayload,
    bumpedFeeOptions: FeeOptions,
    /* multiplier captured by caller; not used here — fee is already bumped */
    persistedFeeSetupCall?: FunctionCall,
  ): Promise<TxExecutionRequest> {
    // Prefer the live runtime path (legacy callers/tests pass a fresh
    // FeeOptions with `walletFeePaymentMethod` attached). On the mobile /
    // encrypted-store path `walletFeePaymentMethod` is dropped on encode
    // and we read the persisted payload directly.
    //
    // Speed-up is structurally different from cancel here: the cancel
    // circuit takes `feeSetupCall` as a separate arg and reconstructs the
    // entrypoint internally (no merge). Speed-up reuses the ORIGINAL
    // entrypoint, so it has to feed `createTxExecutionRequest` an
    // ExecutionPayload that already carries the FPC fee call.
    //
    // `persistPendingRecord` (this file, ~line 1681) stores the
    // POST-MERGE payload — i.e. `record.executionPayload.calls[0]` is
    // already the fee call and `record.executionPayload.feePayer` is the
    // FPC address. So when we have no live `walletFeePaymentMethod`, the
    // RIGHT thing to do is reuse `originalExecutionPayload` AS-IS — the
    // bumped gas settings flow through the second arg of
    // `createTxExecutionRequest` independently of the payload calls.
    //
    // The previous fall-back built a synthetic `ExecutionPayload` from
    // `persistedFeeSetupCall` and set `feePayer = from` (the user's
    // account), then merged. That broke twice: (a) duplicated the fee
    // call already present in `originalExecutionPayload`, and (b) gave
    // the merge two distinct fee payers (user vs FPC) which throws
    // "Cannot merge execution payloads with different fee payers".
    //
    // Detect the persisted-already-has-fee-call shape via the same
    // heuristic `persistPendingRecord` uses: `feePayer` is set AND
    // `calls[0].to` equals it. When true, skip the synthetic merge.
    const originalFirstCall = originalExecutionPayload.calls?.[0]
    const originalFeePayer = originalExecutionPayload.feePayer
    const persistedAlreadyHasFeeCall =
      originalFeePayer !== undefined &&
      originalFirstCall !== undefined &&
      originalFirstCall.to.equals(originalFeePayer)

    let feeExecutionPayload: ExecutionPayload | undefined =
      await bumpedFeeOptions.walletFeePaymentMethod?.getExecutionPayload()
    if (!feeExecutionPayload && persistedFeeSetupCall && !persistedAlreadyHasFeeCall) {
      // Legacy path: persisted payload is user-only (no fee call merged
      // in). Reconstruct a synthetic fee payload, inheriting the FPC
      // address from the original payload's feePayer when present so the
      // merge sees a single consistent fee payer. Falls back to `from`
      // only when the original had no feePayer at all.
      feeExecutionPayload = new ExecutionPayload(
        [persistedFeeSetupCall],
        [],
        [],
        [],
        originalFeePayer ?? from,
      )
    }
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, originalExecutionPayload])
      : originalExecutionPayload
    const chainInfo = await this.getChainInfo()
    const fromAccount = await this.getAccountFromAddress(from)
    const executionOptions: DefaultAccountEntrypointOptions = {
      txNonce: originalTxNonce,
      cancellable: true,
      feePaymentMethodOptions:
        bumpedFeeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }
    return await fromAccount.createTxExecutionRequest(
      finalExecutionPayload,
      bumpedFeeOptions.gasSettings,
      chainInfo,
      executionOptions,
    )
  }

  /**
   * Hard-abort of the active local prove. Used by the in-flow modal Cancel
   * UX (send/withdraw/paylink-create) to abort proving when the user changes
   * their mind. The wallet's submit + persist runs inside `withProvingScope`
   * so `ctx.submitStarted` is observable here — taps during submit return
   * `'too-late'` rather than firing a no-op abort signal.
   *
   * Branches by `ctx.state` and `ctx.submitStarted`:
   *   - no context             → `'no-active-prove'`
   *   - `'suspended'`          → DO NOT abort (the user intentionally parked
   *                              the prove; hard-abort would kill it).
   *                              Returns `'suspended-no-op'`.
   *   - `'active'`, `submitStarted=true` → return `'too-late'` without firing
   *                              abort. The wallet's submit code does not
   *                              consult the signal between `aztecNode.sendTx`
   *                              and `persistPendingRecord`, so firing it here
   *                              would not stop the tx; returning `'too-late'`
   *                              tells the caller to skip the storage CANCELLED
   *                              writeback (the row would mis-classify a
   *                              submitted tx).
   *   - `'active'`, `submitStarted=false` → fire abort, return `'aborted-local'`
   *
   * Callers that want to detect the late race are
   * expected to sense it via the `terminal-state: cancelled-local` event
   * NOT firing combined with sendTx resolving normally.
   */
  public requestLocalCancel(): { phase: RequestLocalCancelPhase } {
    const ctx = provingProgress.getCurrentOperationContext()
    if (!ctx) return { phase: "no-active-prove" }
    if (ctx.state === "suspended") return { phase: "suspended-no-op" }
    // if submit is already in flight (post-prove inside `withProvingScope`,
    // between `aztecNode.sendTx` and `persistPendingRecord`), refuse the abort.
    // Firing the signal here is a no-op because the wallet's submit code does
    // not check it between sendTx and persist; the tx is on-chain or about to
    // be. Returning 'too-late' tells the in-flow `cancel()` callback to skip
    // the storage CANCELLED writeback so we don't mis-classify a submitted tx.
    // Mirrors `suspendCurrentProve`'s existing `submitStarted` guard.
    if (ctx.submitStarted) return { phase: "too-late" }
    // 'active' — fire abort.
    provingProgress.emitCancelRequested(ctx.operationId)
    ctx.abortController.abort()
    return { phase: "aborted-local" }
  }

  /**
   * Suspend the in-flight prove without aborting it. Returns immediately
   * to the caller via a parked-prove return shape; the prove continues running
   * in the background and lands on `this.parkedProve` for retap reuse.
   *
   * - `'parked'`         → success, prove parked
   * - `'too-late'`       → we are past `node.sendTx` (no longer suspendable)
   * - `'no-active-prove'`→ no scope is active
   *
   * Throws `Error('ParkedProveExists')` if a prior parked prove is still alive
   * — callers must call `discardParkedProve` first.
   */
  public suspendCurrentProve(opts: { inputFingerprint: string }): {
    phase: SuspendCurrentProvePhase
  } {
    const ctx = provingProgress.getCurrentOperationContext()
    if (!ctx) return { phase: "no-active-prove" }

    // The pending-suspension marker is keyed off the slot itself; if a slot
    // already exists from a prior suspend, refuse the second.
    if (this.parkedProve !== undefined) {
      throw new Error("ParkedProveExists")
    }

    // The wallet's `sendTx` populates the slot's `promise`/`payload`/`feeOptions`/`txNonce`
    // via the suspend-intercept seam in `withProvingScope` (the body checks
    // `this.parkedProve` AFTER `proveTxWithProgress` returns). To enable that,
    // the wallet stores a "pending suspend marker" here and the scope body
    // promotes it to a full slot once the prove resolves.
    //
    // Implementation: we read back the current scope's invariants from the
    // pending-marker slot the scope body wrote BEFORE calling `proveTx`.
    // See `prepareParkedSlot` below.
    if (ctx.submitStarted) {
      // Past `node.sendTx` already — too late to suspend. The flag is on
      // the operation context (H4) so a stale prior scope cannot stomp it.
      return { phase: "too-late" }
    }

    const pending = this._pendingSuspendMarker
    if (!pending || pending.operationId !== ctx.operationId) {
      // The scope hasn't reached the seam yet (e.g. we're still in the
      // pre-prove fee/request build), or the scope already produced a result
      // and cleared the marker. Suspend can't be honored from here because
      // we don't yet have (or no longer have) a `Promise<TxProvingResult>` to
      // capture. The scope body's `throwIfCancelled` at entry will still let
      // a `requestLocalCancel` propagate; but suspend at this stage is a no-op.
      return { phase: "no-active-prove" }
    }

    const owningOperationId = ctx.operationId
    // Defense-in-depth: parked-prove slots are only meaningful for original
    // flow kinds — replacement-leg races (`cancel` / `speedup`) never suspend
    // for user re-tap. If the registered context is a replacement leg, refuse
    // to park rather than persisting an ill-formed slot.
    if (ctx.kind === "cancel" || ctx.kind === "speedup") {
      return { phase: "no-active-prove" }
    }
    const owningKind: OriginalFlowKind = ctx.kind
    this.parkedProve = {
      key: pending.canonicalKey,
      inputFingerprint: opts.inputFingerprint,
      kind: owningKind,
      promise: pending.promise,
      payload: pending.payload,
      feeOptions: pending.feeOptions,
      txNonce: pending.txNonce,
      operationId: owningOperationId,
      suspendedAt: Date.now(),
      status: "pending",
    }
    // Identity-guarded callbacks. Both branches must be
    // attached so a rejecting orphaned promise does not surface as
    // `unhandledrejection`. The guard checks the slot's identity by
    // `operationId` — if the slot was discarded or replaced, the callback
    // exits silently.
    pending.promise.then(
      (provenTx) => {
        const slot = this.parkedProve
        if (!slot || slot.operationId !== owningOperationId) return
        slot.status = "ready"
        slot.provenTx = provenTx
        provingProgress.emitParkedProveStatus("ready")
      },
      (error) => {
        const slot = this.parkedProve
        if (!slot || slot.operationId !== owningOperationId) return
        slot.status = "failed"
        slot.error = error
        provingProgress.emitParkedProveStatus("failed")
      },
    )
    // Flip the registered context to 'suspended' so a stray `requestLocalCancel`
    // returns `'suspended-no-op'` instead of hard-aborting the parked prove.
    provingProgress.setOperationContextState("suspended")

    // Settle the scope's deferred so the in-flight `sendTx` returns
    // immediately with `{ status: 'parked', parkedProveKey }` — without
    // waiting for the prove to finish. The prove keeps running and lands on
    // the parked slot via the identity-guarded `.then` above.
    pending.onSuspend(pending.canonicalKey)

    return { phase: "parked" }
  }

  /**
   * Walk-away cleanup. Idempotent. Clears the parked slot AND the
   * registered operation context, then emits `parked-prove-status: 'none'`.
   *
   * The orphaned in-flight prove (if still running) finishes silently — its
   * `.then(...)` callbacks identity-check against the captured
   * `owningOperationId`, see the slot is gone, and no-op. The captured
   * rejection handler also no-ops, preventing `unhandledrejection`.
   */
  public discardParkedProve(): void {
    if (this.parkedProve === undefined) return
    this.parkedProve = undefined
    provingProgress.clearOperationContext()
    provingProgress.emitParkedProveStatus("none")
  }

  /**
   * Synchronous getter — `'mismatch'` is NEVER returned by this method.
   * The hook computes mismatch externally via `matchesParkedProve`.
   */
  public parkedProveStatus(): ParkedProveStatusValue {
    return this.parkedProve?.status ?? "none"
  }

  /**
   * Pure, allocation-free check. Hashes the user's
   * logical inputs and compares against the parked slot's `inputFingerprint`.
   * Does NOT recompute `feeOptions`, `executionPayload`, or any contract
   * lookup. Safe to call on every render.
   */
  public matchesParkedProve(currentInputs: ParkedProveInputs): boolean {
    if (this.parkedProve === undefined) return false
    return (
      ObsidionWallet.computeInputFingerprint(currentInputs) === this.parkedProve.inputFingerprint
    )
  }

  /**
   * Force the parked slot into 'failed'. Used by the
   * resume watchdog when AppState 'active' AND the parked prove has been
   * pending too long (iOS suspended the JS thread and silently killed it).
   * No-op if no parked slot or already terminal.
   */
  public markParkedProveFailed(reason: string): void {
    const slot = this.parkedProve
    if (!slot) return
    if (slot.status !== "pending") return
    slot.status = "failed"
    slot.error = new Error(reason)
    provingProgress.emitParkedProveStatus("failed")
  }

  /**
   * Pure helper for the input-screen UI to compute its candidate fingerprint
   * the same way the wallet does. Exposed so a consumer can store an
   * `inputFingerprint` on its own state at Confirm time and pass it to
   * `suspendCurrentProve`.
   *
   * Per-kind serialization: each variant's tagged object includes the `kind`
   * discriminator first, so two flows with otherwise-identical numeric inputs
   * produce distinct fingerprints. Cross-flow false positives (a parked
   * withdraw matching a re-tap on send) are structurally impossible.
   */
  public static computeInputFingerprint(inputs: ParkedProveInputs): string {
    // Domain-tagged JSON is sufficient — these values are bounded and the
    // SHA-256 cost is negligible. Address `.toString()` is the canonical
    // hex form; bigint serialization via `String(amount)` is stable.
    const tagged: Record<string, string | number> = {
      _tag: "obsidion.cancel.inputFingerprint.v1",
      kind: inputs.kind,
      feeMethodKind: inputs.feeMethodKind,
    }
    switch (inputs.kind) {
      case "send":
        tagged.recipient = inputs.recipient.toString()
        tagged.amount = String(inputs.amount)
        tagged.asset = inputs.assetAddress.toString()
        tagged.note = inputs.note ?? ""
        break
      case "withdraw":
        tagged.recipient = inputs.recipient.toLowerCase()
        tagged.amount = String(inputs.amount)
        tagged.tokenSymbol = inputs.tokenSymbol
        tagged.recipientAlias = inputs.recipientAlias ?? ""
        break
      case "paylink-create":
        tagged.flavor = inputs.flavor
        tagged.amount = String(inputs.amount)
        tagged.expirationDays = inputs.expirationDays
        tagged.validationValue = inputs.validationValue ?? ""
        break
    }
    return sha256(Buffer.from(JSON.stringify(tagged), "utf8")).toString("hex")
  }

  // ────────────────────────────────────────────────────────────────────────
  // sendTx helpers
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Pending-suspend marker the scope body writes BEFORE awaiting `proveTx`,
   * so `suspendCurrentProve` (driven from outside the scope) has access to
   * the in-flight `Promise<TxProvingResult>` plus the build inputs needed
   * for the canonical key. Cleared in the scope body's `finally` after the
   * scope's outcome is decided.
   *
   * Future contributor: this is NOT a parked-prove slot — it lives only for
   * the lifetime of the scope. The actual parked slot is `this.parkedProve`,
   * created from this marker by `suspendCurrentProve`.
   */
  /**
   * (H4 cancel-tx review): the prior `_submitStarted` instance flag was
   * promoted onto `ProvingOperationContext.submitStarted` so it is
   * scope-scoped rather than wallet-instance-scoped. A stale prior scope
   * finishing concurrently with a fresh scope can no longer stomp the
   * flag, and `suspendCurrentProve` reads `ctx.submitStarted` directly.
   */

  private _pendingSuspendMarker:
    | {
        operationId: string
        promise: Promise<TxProvingResult>
        payload: ExecutionPayload
        feeOptions: FeeOptions
        txNonce: Fr
        canonicalKey: string
        alreadySubmitted: boolean
        /**
         * Settles the scope's deferred so the scope returns a `ParkSentinel`
         * immediately on suspend, without waiting for the prove to finish.
         */
        onSuspend: (parkedKey: string) => void
      }
    | undefined

  /**
   * Top-of-`sendTx` parked-fast-path branch. If a key match: drains
   * the parked promise and submits via `node.sendTx` + persists. ALWAYS
   * clears the parked slot AND operation context in `finally` — even on
   * submit error. Returns the public send result on
   * the success branch; returns `undefined` to signal the caller should
   * fall through to the normal path (no parked OR mismatch).
   */
  private async tryParkedFastPath<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    feeOptions: FeeOptions,
    // Accept the extended sendTx opts type: the bare `SendOptions<W>` from
    // upstream doesn't include the obsidion-specific `kind` / `operationId`
    // extensions; tighten the param type to match the public `sendTx`
    // signature.
    opts: SendOptions<W> & {
      operationId?: string
      kind?: OriginalFlowKind
      isCancelled?: () => boolean
    },
  ): Promise<SendReturn<W> | undefined> {
    if (this.parkedProve === undefined) return undefined

    // A failed parked prove cannot be reused — discard it and fall through
    // so the normal path starts a fresh prove. Test: "Suspend → background
    // prove fails → re-tap should NOT silently re-await the failed promise."
    if (this.parkedProve.status === "failed") {
      this.discardParkedProve()
      return undefined
    }

    // Compute the candidate canonical key using the parked txNonce so a
    // match implies all other inputs also match.
    const slotUnderCheck = this.parkedProve
    let parkedKeyCheck: { txRequest: TxExecutionRequest; canonicalKey: string }
    try {
      parkedKeyCheck = await this.buildSendRequest(
        executionPayload,
        opts.from,
        feeOptions,
        slotUnderCheck.txNonce,
        opts.isCancelled,
      )
    } catch (err) {
      // The key-check signs a passkey and runs BEFORE the reuse try/finally
      // below, so ANY throw here — the new cancel guard, a transient node error,
      // or a dismissed retap sheet — strands the parked slot AND its
      // still-registered *suspended* proving context. `registerOperationContext`
      // rejects any existing context, so that leak hard-throws
      // `LocalProvingInFlight` on the next cancel/speed-up with no self-heal.
      // Discarding clears both; the cost is at most one lost parked prove (a
      // fresh sign/prove — mild and self-healing). Identity-guarded so a slot
      // swapped in during the await is left alone.
      if (this.parkedProve === slotUnderCheck) {
        this.discardParkedProve()
      }
      throw err
    }
    const currentKey = parkedKeyCheck.canonicalKey

    if (currentKey !== this.parkedProve.key) {
      // Mismatch → discard parked, fall through to normal path.
      this.discardParkedProve()
      return undefined
    }

    // Key match → reuse the parked prove. Wrap the entire submit in
    // try/finally so the parked slot AND operation context are ALWAYS
    // cleared on every exit path (success, prove-promise rejection,
    // pendingTxStore.create failure, node.sendTx failure).
    const parked = this.parkedProve
    provingProgress.setOperationContextState("active")
    // The original suspended scope's context is still registered; promote it
    // back to active and reuse its `submitStarted` flag (H4: scope-scoped,
    // not wallet-instance-scoped). If the context is missing for any reason
    // (defensive — should not happen because suspend leaves it registered),
    // we still proceed without the suspend-veto guard.
    const submitCtx = provingProgress.getCurrentOperationContext()
    try {
      const provenTx = await parked.promise
      // Same pre-submission gas guard as the normal path — a parked prove
      // was suspended before it ever reached the submit seam, so this is
      // its first (and only) chance to be checked against the limits it
      // was proven with.
      assertProvenGasWithinLimits(
        provenTx.publicInputs.gasUsed,
        parked.feeOptions.gasSettings.gasLimits,
        "Parked prove: gas limits came from the original sendTx's estimation (plus any finalize deltas).",
      )
      const offchainOutput = extractOffchainOutput(
        provenTx.getOffchainEffects(),
        provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp,
      )
      const tx = await provenTx.toTx()
      const txHash = tx.getTxHash()

      // Parked-prove resume: carry the original scope's op id forward so the
      // synth row's bridge keeps tracking the same lifecycle through the
      // park → resume → submit transition. Also pass the real `txHash`
      // (computed from the parked proven tx) so the bridge patches the
      // synth row's hash atomically with the MINING write — same reason
      // as the normal-path emit at line ~739: the post-submit cancel
      // router needs the real hash before `usePaymentFlow.then`'s late
      // `patchTxHashForQueue` can land.
      provingProgress.emitStageStart(ProvingStage.Mining, submitCtx?.operationId, txHash.toString())
      if (submitCtx) submitCtx.submitStarted = true
      try {
        try {
          await this.aztecNode.sendTx(tx).catch((err) => {
            throw this.contextualizeError(err, inspect(tx))
          })
        } catch (sendErr) {
          if (submitCtx) submitCtx.submitStarted = false
          throw sendErr
        }

        // Persist after successful submit. C6: keep submitStarted true
        // across persist so the suspend-veto window stays closed.
        // persist with the parked slot's stored `kind` so a
        // resumed withdraw / paylink-create writes the correct flow kind on
        // the pending record — not a hardcoded "send".
        // wrap parked-fast-path persist failures as
        // `SubmittedPendingRecordPersistError` for parity with
        // the normal-path scope above. Without this, a parked-prove-resume
        // whose `aztecNode.sendTx` succeeded but persist failed surfaces a
        // generic error to the caller, missing the typed-error
        // discriminator that drives the "Submitted; tracking failed —
        // View in Activity" failure-kind UX in usePaymentFlow.
        try {
          // TODO(paylink self-tag): same gap as the normal-path persist —
          // ParkedProveSlot carries no sendMessagesAs, so a speed-up of a
          // resumed paylink-create re-tags (creator → paylink).
          await this.persistPendingRecord({
            txHash: txHash.toString(),
            txNonce: parked.txNonce,
            from: opts.from === NO_FROM ? AztecAddress.ZERO : opts.from,
            executionPayload: parked.payload,
            feeOptions: parked.feeOptions,
            kind: parked.kind,
            kernelExpirationTimestamp: provenTx.publicInputs.expirationTimestamp,
          })
        } catch (persistErr) {
          throw new SubmittedPendingRecordPersistError(
            txHash.toString(),
            persistErr instanceof Error ? persistErr : new Error(String(persistErr)),
          )
        }
      } finally {
        if (submitCtx) submitCtx.submitStarted = false
      }

      if (opts.wait === NO_WAIT) {
        return { txHash, ...offchainOutput } as SendReturn<W>
      }

      const waitOpts = typeof opts.wait === "object" ? opts.wait : undefined
      const receipt = await waitForTx(this.aztecNode, txHash, {
        ...this.defaultWaitOpts,
        ...waitOpts,
      })
      provingProgress.emitStageComplete(ProvingStage.Mining, submitCtx?.operationId)
      if (receipt.isMined() && receipt.debugLogs?.length) {
        await displayDebugLogs(receipt.debugLogs, this.getContractName.bind(this))
      }
      return { receipt, ...offchainOutput } as SendReturn<W>
    } finally {
      // ALWAYS clear, success or failure. Without this,
      // a failed parked-fast-path leaks the slot AND the operation context,
      // and the next `wallet.sendTx` falsely sees `LocalProvingInFlight`.
      this.parkedProve = undefined
      provingProgress.clearOperationContext()
    }
  }

  /**
   * Single shared helper that BOTH the parked-fast-path canonical-key check
   * AND the inside-scope normal-path tx build use.
   *
   * NO_FROM (FPC-sponsored batches, signerless deploys) delegates to upstream's
   * `BaseWallet.createTxExecutionRequestFromPayloadAndFee` — no account means no
   * txNonce/cancellable/fee-method entrypoint options and no park/cancel leg, so
   * there's nothing to add over upstream's DefaultEntrypoint dispatch. The
   * account path can't delegate: upstream hard-codes `txNonce: Fr.random()` with
   * no override, and the parked-fast-path needs to pin an explicit `txNonce` to
   * match a canonical key — so it mirrors upstream's internals with `txNonce`
   * (and the pre-sign `isCancelled` guard) threaded through.
   *
   * Returns the canonical submission `key` so the parked-fast-path does not
   * need to know the encoding — there's exactly ONE source of truth for the
   * encoding (this method) and changing it here updates both the key match
   * AND the actual `txRequest`. NO_FROM returns the unparked sentinel; see
   * `NO_FROM_UNPARKED_KEY`.
   *
   * Future contributor: the account canonical key uses `jsonStringify`
   * (foundation's BigInt/Buffer-aware variant) over a domain-tagged envelope of
   * (encodedExecutionPayload, encodedFeeOptions, txNonce.toString()). It is
   * NOT consensus-critical — it's only used for parked-prove reuse — so
   * encoding stability across SDK versions is sufficient. Do not migrate to
   * a Zod schema-based encode without checking that all member types remain
   * round-trippable through their `.schema`.
   */
  private async buildSendRequest(
    executionPayload: ExecutionPayload,
    from: AztecAddress | typeof NO_FROM,
    feeOptions: FeeOptions,
    txNonce: Fr,
    isCancelled?: () => boolean,
  ): Promise<{ txRequest: TxExecutionRequest; canonicalKey: string }> {
    if (from === NO_FROM) {
      const txRequest = await super.createTxExecutionRequestFromPayloadAndFee(
        executionPayload,
        NO_FROM,
        feeOptions,
      )
      return { txRequest, canonicalKey: NO_FROM_UNPARKED_KEY }
    }

    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload
    const chainInfo = await this.getChainInfo()

    const fromAccount = await this.getAccountFromAddress(from)
    // `isCancelled` rides `executionOptions` as a runtime field (base
    // `Account.createTxExecutionRequest` is typed `DefaultAccountEntrypointOptions`,
    // which doesn't declare it); the concrete `ObsidionAccountEntrypoint` reads it
    // via the extended `AlphaEntrypointOptions` for the pre-sign guard. It is NOT
    // part of the canonical key (that envelope excludes `executionOptions`), so the
    // parked-key match stays stable.
    const executionOptions: DefaultAccountEntrypointOptions & { isCancelled?: () => boolean } = {
      txNonce,
      cancellable: this.cancellableTransactions,
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
      isCancelled,
    }
    const txRequest = await fromAccount.createTxExecutionRequest(
      finalExecutionPayload,
      feeOptions.gasSettings,
      chainInfo,
      executionOptions,
    )

    // Canonical key. Domain-tagged JSON of the encoded inputs is sufficient —
    // see method docstring. Any future contributor changing the wire shape
    // automatically updates both the parked-key match AND the `txRequest`
    // construction because both flow through this one helper.
    const canonicalEnvelope = {
      _tag: "obsidion.cancel.canonicalKey.v1",
      executionPayload: finalExecutionPayload,
      feeOptions,
      txNonce: txNonce.toString(),
    }
    const canonicalKey = sha256(Buffer.from(jsonStringify(canonicalEnvelope), "utf8")).toString(
      "hex",
    )

    return { txRequest, canonicalKey }
  }

  /**
   * Per-tx expiry. `expiresAtMs` is anchored to the proven kernel
   * `expirationTimestamp` (UInt64 seconds) and capped at the 24h
   * `MAX_TX_LIFETIME_MS` ceiling. The kernel value mirrors what the Aztec
   * sequencer enforces — once it lapses the tx is dead on chain, so the
   * pending record (and its Cancel/Speed-Up affordance) must hide too.
   *
   * If the caller cannot supply a kernel expiration (zero / undefined /
   * absurdly large), fall back to the ceiling so the record still gets
   * passively evicted.
   */
  private async persistPendingRecord(params: {
    txHash: string
    txNonce: Fr
    from: AztecAddress
    executionPayload: ExecutionPayload
    feeOptions: FeeOptions
    kind: TxKind
    /** Kernel `expirationTimestamp`, UInt64 seconds since epoch (bigint). */
    kernelExpirationTimestamp?: bigint
  }): Promise<void> {
    const submittedAt = Date.now()
    const MAX_TX_LIFETIME_MS = 24 * 60 * 60 * 1000
    const ceilingMs = submittedAt + MAX_TX_LIFETIME_MS

    let expiresAtMs = ceilingMs
    const kernelSeconds = params.kernelExpirationTimestamp
    if (kernelSeconds !== undefined && kernelSeconds > 0n) {
      // Convert UInt64 seconds → ms. Guard against a pathologically large
      // kernel value by capping at the lifetime ceiling.
      const kernelMs = Number(kernelSeconds) * 1000
      if (Number.isFinite(kernelMs) && kernelMs > 0) {
        expiresAtMs = Math.min(kernelMs, ceilingMs)
      }
    }

    // Snapshot the FPC fee setup `FunctionCall` from the executionPayload.
    // Upstream contract `.send(opts)` (see aztec.js
    // `contract_function_interaction.ts:101`) calls
    // `opts.fee.paymentMethod.getExecutionPayload()` and merges that into
    // `executionPayload` BEFORE handing it to `wallet.sendTx`, so the FPC
    // fee call is always `executionPayload.calls[0]` whenever a fee
    // payment method was used. Meanwhile `feeOptions.walletFeePaymentMethod`
    // is `undefined` (upstream `BaseWallet.completeFeeOptions` always
    // returns `undefined` there) — that's why our prior snapshot path
    // never captured anything in production / test mode.
    //
    // Heuristic for distinguishing the fee call from a normal app call:
    // the fee call's target is the FPC contract (whose address equals
    // `executionPayload.feePayer` for FPC-paid txs). When `feePayer` is
    // unset OR doesn't match call[0].to, we leave `feeSetupCall` as
    // undefined (legacy / no-FPC tx; cancel falls into the EMPTY
    // sentinel exactly like before).
    let feeSetupCall: FunctionCall | undefined
    const firstCall = params.executionPayload.calls?.[0]
    const feePayer = params.executionPayload.feePayer
    if (firstCall && feePayer && firstCall.to.equals(feePayer)) {
      feeSetupCall = firstCall
    }

    const record: PendingTxRecord = {
      txHash: params.txHash,
      txNonce: params.txNonce,
      from: params.from,
      executionPayload: params.executionPayload,
      feeOptions: params.feeOptions,
      expiresAtMs,
      submittedAt,
      kind: params.kind,
      feeSetupCall,
    }
    await this.pendingTxStore.create(record)
  }

  // ────────────────────────────────────────────────────────────────────────
  // Kernelless-simulation stub infrastructure
  //
  // For each registered account, the wallet replaces its contract class
  // with a stub class in `SimulationOverrides` so PXE dispatches the
  // entrypoint selector against a stripped-validation stub. Combined with
  // the PXE default `skipKernels: true`, this lets us simulate without
  // running the signature verification circuit -- saving the bulk of
  // pre-prove work and producing accurate gas estimates.
  //
  // Three stub artifacts are registered up front (lazily on first
  // simulation request):
  //   - `'alpha'` -- our `ObsidionAccountAlphaSimulated` (mirrors alpha
  //     production's private side-effects modulo WebAuthn / master-key
  //     verification).
  //   - `'schnorr'` -- upstream's `StubSchnorrAccountContract` from
  //     `@aztec/accounts/stub/schnorr`.
  //   - `'ecdsasecp256k1'` / `'ecdsasecp256r1'` -- upstream's
  //     `StubEcdsaAccountContract`, shared across both curves.
  //
  // `buildAccountOverrides` looks up each address's tagged type from
  // `accountTypes` and chooses the matching stub artifact + class id.
  // `createStubAccount` returns a `BaseAccount`-shaped object with the
  // appropriate stub entrypoint baked in.
  //
  // See `packages/contracts/contracts/alpha/alpha_account_simulated/` for
  // the Noir source of the alpha stub.
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Cached stub class ids, keyed by `AlphaAccountType`. Populated by
   * `initStubClasses`; empty until the first simulation request.
   */
  private stubClassIds: Map<AlphaAccountType, Fr> = new Map()

  /**
   * Cached stub artifacts, keyed by `AlphaAccountType`. Populated by
   * `initStubClasses` alongside the class ids; both lookups share the
   * same lifecycle so we keep them as parallel maps.
   */
  private stubArtifacts: Map<AlphaAccountType, ContractArtifact> = new Map()

  /**
   * Single-flight init promise. Without this, concurrent first
   * simulations would each call `pxe.registerContractClass` for all four
   * types -- PXE dedupes by class hash but the round-trips are wasted.
   */
  private stubClassesInitPromise: Promise<void> | undefined

  /**
   * Registers the three stub artifacts (alpha, schnorr, ecdsa) with PXE
   * and caches their class ids. Idempotent: subsequent calls short-circuit
   * via `stubClassesInitPromise`. Safe to call concurrently.
   *
   * Called lazily from `buildAccountOverrides` so the constructors /
   * `create*` paths don't need to become async, and tests that never
   * exercise simulation skip the registration entirely.
   */
  protected async initStubClasses(): Promise<void> {
    if (this.stubClassIds.size > 0) return
    if (this.stubClassesInitPromise) return this.stubClassesInitPromise

    this.stubClassesInitPromise = (async () => {
      // Alpha (and alpha-test) share the same simulated artifact -- the
      // test variant only differs from production in signature scheme
      // (K256 vs WebAuthn), which the stub strips out anyway.
      const alphaArtifact = await getSimulatedAlphaAccountArtifact()
      await this.pxe.registerContractClass(alphaArtifact)
      const { id: alphaId } = await getContractClassFromArtifact(alphaArtifact)
      this.stubArtifacts.set("alpha", alphaArtifact)
      this.stubClassIds.set("alpha", alphaId)

      // Schnorr stub (upstream).
      const schnorrArtifact = await getStubSchnorrAccountContractArtifact()
      await this.pxe.registerContractClass(schnorrArtifact)
      const { id: schnorrId } = await getContractClassFromArtifact(schnorrArtifact)
      this.stubArtifacts.set("schnorr", schnorrArtifact)
      this.stubClassIds.set("schnorr", schnorrId)

      // ECDSA stub (upstream) -- one artifact covers both K and R curves
      // because the stub's `is_valid` returns true unconditionally and
      // doesn't care about the curve.
      const ecdsaArtifact = await getStubEcdsaAccountContractArtifact()
      await this.pxe.registerContractClass(ecdsaArtifact)
      const { id: ecdsaId } = await getContractClassFromArtifact(ecdsaArtifact)
      this.stubArtifacts.set("ecdsasecp256k1", ecdsaArtifact)
      this.stubArtifacts.set("ecdsasecp256r1", ecdsaArtifact)
      this.stubClassIds.set("ecdsasecp256k1", ecdsaId)
      this.stubClassIds.set("ecdsasecp256r1", ecdsaId)
    })()

    try {
      await this.stubClassesInitPromise
    } catch (err) {
      // Clear the promise so the next caller retries; otherwise a
      // transient PXE failure poisons the cache forever.
      this.stubClassesInitPromise = undefined
      throw err
    }
  }

  /**
   * Builds a `SimulationOverrides` whose `contracts` map re-points each
   * given account address to its type-matching stub class. PXE dispatches
   * the entrypoint selector against the stub's ABI for these addresses;
   * everything else (the contracts the entrypoint invokes downstream --
   * tokens, FPCs, paylink, etc.) runs against its real class.
   *
   * Only addresses we've explicitly tagged via `addAccount` get an
   * override. The `scopes` array passed in here also includes
   * non-account addresses (e.g. paylink contracts pulled in via
   * `additionalScopes` for authwit flows); installing an account-stub
   * override on a contract whose class lacks the alpha entrypoint
   * selectors would surface as "Function with selector ... not found in
   * stub artifact" mid-simulation. Skipping unknown addresses keeps the
   * override scoped to the accounts that actually need it.
   *
   * Addresses not yet known to PXE (no `getContractInstance` record) are
   * also skipped silently -- in the first-tx setup flow the wallet kicks
   * off a simulation before the production class has been registered for
   * the user's instance, and the simulation should still proceed.
   */
  protected async buildAccountOverrides(addresses: AztecAddress[]): Promise<SimulationOverrides> {
    if (addresses.length === 0) {
      return new SimulationOverrides({})
    }

    await this.initStubClasses()
    const contracts: ContractOverrides = {}

    for (const address of addresses) {
      const type = this.accountTypes.get(address.toString())
      if (!type) continue
      const instance = await this.pxe.getContractInstance(address)
      if (!instance) continue
      const stubClassId = this.stubClassIds.get(type)
      const stubArtifact = this.stubArtifacts.get(type)
      if (!stubClassId || !stubArtifact) continue
      contracts[address.toString()] = {
        instance: {
          ...instance,
          currentContractClassId: stubClassId,
        },
      }
    }

    // v5 SimulationOverrides takes an options bag `{ contracts, publicStorage }`,
    // not the contracts map directly.
    return new SimulationOverrides({ contracts })
  }

  /**
   * Constructs the right stub `Account` for the given address, based on
   * its tagged type. For `'alpha'`, wraps an `ObsidionAccountEntrypoint`
   * plugged into a no-op `StubAlphaAuthProvider` as a `BaseAccount`. For
   * `'schnorr'` and `'ecdsa*'`, defers to the upstream
   * `@aztec/accounts/stub/*` factories which return ready-made
   * `BaseAccount`s with `DefaultAccountEntrypoint` + `StubAuthWitnessProvider`.
   *
   * Returning a uniform `BaseAccount` keeps the caller in `simulateViaStubEntrypoint`
   * agnostic -- it just calls `stub.createTxExecutionRequest(...)`.
   */
  protected async createStubAccount(from: AztecAddress): Promise<BaseAccount> {
    const realAccount = await this.getAccountFromAddress(from)
    const completeAddress = realAccount.getCompleteAddress()
    const type = this.accountTypes.get(from.toString()) ?? "alpha"

    if (type === "alpha") {
      // `ObsidionAccountEntrypoint`'s constructor takes raw chainId/version
      // numbers (matching the canonical call site in `ObsidionAccount.ts`).
      const nodeInfo = await this.node.getNodeInfo()
      const stubAuth = new StubAlphaAuthProvider()
      const entrypoint = new ObsidionAccountEntrypoint(
        from,
        stubAuth,
        nodeInfo.l1ChainId,
        nodeInfo.rollupVersion,
      )
      return new BaseAccount(entrypoint, stubAuth, completeAddress)
    }
    if (type === "schnorr") {
      return createStubSchnorrAccount(completeAddress)
    }
    // ecdsasecp256k1 / ecdsasecp256r1 share the same upstream stub
    return createStubEcdsaAccount(completeAddress)
  }
}
