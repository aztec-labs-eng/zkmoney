import type { Account } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { CompleteAddress, computePartialAddress } from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import type { ObsidionWallet, TxHashCallback } from "../obsidion/ObsidionWallet.js"
import type { Operation } from "../oxide/index.js"
import { ServiceBase, type MethodOptions } from "../services/ServiceBase.js"
import { registerPaylinkContractWithKeys } from "../services/paylink/escrow/paylinkKeys.js"
import type { TokenService } from "../services/token/TokenService.js"
import { ACCOUNT_MAX_CALLS, buildTeeOperation } from "../services/tee/teeOperation.js"
import { CardVaultContract, CardVaultContractArtifact } from "./CardVault.js"
import { recoverMessage, signLimbs } from "./cardCrypto.js"
import type { VaultPlan } from "./vaultPlan.js"

/** The most `withdraw` or `exit` calls one transaction holds: the entrypoint also runs `publish_da` and the fee call. */
export const MAX_VAULT_CALLS_PER_TX = ACCOUNT_MAX_CALLS - 2

/** One co-signed chunk of a fast withdrawal, as `POST /v1/withdrawals` returns it. */
export interface WithdrawChunk {
  amountUnits: bigint
  nonce: string
  expiry: bigint
  /** The four limbs of the co-signer's Schnorr signature. */
  signature: string[]
}

/** What the wallet reads from a Vault with its own keys. Amounts are base units of the token. */
export interface VaultChainState {
  tokensUnits: bigint
  creditUnits: bigint
  controller: string
  pendingController: string
  controllerApplyAt: bigint
  card: string
  perTxnUnits: bigint
  perDayUnits: bigint
  pendingPerTxnUnits: bigint
  pendingPerDayUnits: bigint
  capsApplyAt: bigint
  exitUnits: bigint
  exitApplyAt: bigint
}

export interface CardTxResult {
  txHash: string
}

/** `onTxHash` runs with the proven tx's hash before the node takes the tx, so the flow can save it first. */
type VaultOptions = MethodOptions<{ onTxHash?: TxHashCallback }>

/**
 * The wallet's calls to a Card Vault. A call that moves tokens out of the Vault rides the same TEE
 * choreography as a paylink claim: the Vault is the outer contract, and its nested token transfer
 * is what the enclave signs. A deposit is the wallet's ordinary token send to the Vault address.
 */
export class CardVaultService extends ServiceBase {
  constructor(
    wallet: ObsidionWallet,
    private readonly account: Account,
    private readonly tokenService: TokenService,
    teeSigner: RegisteredTeeSigner | undefined,
    /** What the enclave needs to sign a spend of the account's own notes (a deposit). Default: the account's. */
    private readonly accountSpendMetadata?: SpendMetadataResolver,
  ) {
    super(wallet, teeSigner)
  }

  private get from(): AztecAddress {
    return this.account.getAddress()
  }

  private contract(plan: VaultPlan) {
    return CardVaultContract.at(AztecAddress.fromStringUnsafe(plan.address), this.wallet)
  }

  /** Gives this PXE the Vault's keys and its note senders, so it can read and spend the Vault's notes. */
  async register(plan: VaultPlan, senders: string[] = []): Promise<void> {
    const { instance, keys } = plan
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact: CardVaultContractArtifact,
      keyMaterial: {
        publicKeys: instance.publicKeys,
        secretKey: keys.vaultSecretKey,
        fallbackKeyHash: instance.publicKeys.fbpkMHash,
      },
    })
    // The Vault reads the co-signer key from the Program Registry in a private call, so this PXE needs that
    // contract. It is public: the node has its instance. (Found by the zkmoney-card e2e run 5.)
    const registryAddress = AztecAddress.fromStringUnsafe(plan.program.registry)
    const registryInstance = await this.wallet.node.getContract(registryAddress)
    if (!registryInstance) throw new Error(`card: the node has no Program Registry at ${plan.program.registry}`)
    const { ProgramRegistryContractArtifact } = await import("./ProgramRegistry.js")
    await this.wallet.registerContract(registryInstance, ProgramRegistryContractArtifact)
    // The Vault tags its own notes, and the settlement operator tags the notes it makes in a `settle`.
    for (const sender of [plan.address, ...senders]) {
      await this.wallet.registerSender(AztecAddress.fromStringUnsafe(sender))
    }
  }

  /**
   * Whether the Vault's constructor ran on chain: its private initialization nullifier is in the
   * nullifier tree. The wallet's own metadata read answers `unknown` for an instance the PXE does not
   * hold, so this reads the node with the plan's instance. A failed read throws.
   */
  async isDeployed(plan: VaultPlan): Promise<boolean> {
    const nullifier = await computeSiloedPrivateInitializationNullifier(
      plan.instance.address,
      plan.instance.initializationHash,
    )
    // A failed read throws: it must not read as "no Vault", or the screen would offer a second set-up.
    return (await this.wallet.node.getNullifierMembershipWitness("latest", nullifier)) !== undefined
  }

  /**
   * Deploys the Vault privately from the account, which becomes its controller. The class and the
   * instance stay unpublished: only the account and the Card System hold the instance.
   */
  async deploy(plan: VaultPlan, options?: VaultOptions): Promise<CardTxResult> {
    const { program, keys } = plan
    const deployment = CardVaultContract.deploy(
      this.wallet,
      AztecAddress.fromStringUnsafe(program.token),
      AztecAddress.fromStringUnsafe(program.settlementAccount),
      AztecAddress.fromStringUnsafe(program.registry),
      program.rateCap,
      program.userChangeDelay,
      program.exitDelay,
      keys.recoveryPk.x,
      keys.recoveryPk.y,
      keys.apiPk.x,
      keys.apiPk.y,
      program.perTxnCap,
      program.perDayCap,
      { salt: keys.salt, publicKeys: plan.instance.publicKeys, universalDeploy: true },
    )
    const sendOptions = await this.getSendOptions(this.from, options)
    const sent = await deployment.send({
      ...sendOptions,
      additionalScopes: [AztecAddress.fromStringUnsafe(plan.address)],
      skipClassPublication: true,
      skipInstancePublication: true,
      operationId: options?.operationId,
      kind: options?.kind,
      confirmGate: options?.confirmGate,
      onTxHash: options?.onTxHash,
    } as Parameters<typeof deployment.send>[0])
    return { txHash: sent.receipt.txHash.toString() }
  }

  /** Reads the Vault's notes and its token balance. Needs `register` first. */
  async readState(plan: VaultPlan): Promise<VaultChainState> {
    const vault = AztecAddress.fromStringUnsafe(plan.address)
    const scopes = { from: this.from, additionalScopes: [vault] }
    const stateRead = await this.contract(plan).methods.get_state().simulate(scopes)
    const token = await this.tokenService.getTokenContract()
    const balanceRead = await token.methods.balance_of!(vault).simulate(scopes)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the struct is the Noir `VaultState`
    const s = stateRead.result as any
    const text = (x: { toString(): string }) => x.toString()
    return {
      tokensUnits: BigInt(balanceRead.result.toString()),
      creditUnits: BigInt(s.credit.amount),
      controller: text(s.control.controller),
      pendingController: text(s.control.pending_controller),
      controllerApplyAt: BigInt(s.control.controller_apply_at),
      card: new Fr(BigInt(s.control.card)).toString(),
      perTxnUnits: BigInt(s.caps.per_txn),
      perDayUnits: BigInt(s.caps.per_day),
      pendingPerTxnUnits: BigInt(s.caps.pending_per_txn),
      pendingPerDayUnits: BigInt(s.caps.pending_per_day),
      capsApplyAt: BigInt(s.caps.apply_at),
      exitUnits: BigInt(s.exit_request.amount),
      exitApplyAt: BigInt(s.exit_request.apply_at),
    }
  }

  /** A plain token transfer from the account to the Vault address. */
  async fund(
    plan: VaultPlan,
    amountUnits: bigint,
    options: VaultOptions & Parameters<TokenService["sendToken"]>[2],
  ) {
    const base = await this.getSendOptions(this.from, options)
    const resolveSpendMetadata =
      options?.resolveSpendMetadata ??
      this.accountSpendMetadata ??
      (this.account instanceof ObsidionAccount
        ? await this.account.makeSpendMetadataResolver()
        : undefined)
    const sent = await this.tokenService.sendToken(
      AztecAddress.fromStringUnsafe(plan.address),
      amountUnits.toString(),
      {
        ...options,
        resolveSpendMetadata,
        useRawAmount: true,
        sendOptions: { ...base, onTxHash: options?.onTxHash } as typeof base,
      },
    )
    return { txHash: (await sent.txPromise).txHash } satisfies CardTxResult
  }

  setCard(plan: VaultPlan, commitment: Fr, options?: VaultOptions) {
    return this.plain(plan, (v) => v.methods.set_card(commitment), options)
  }

  requestCaps(plan: VaultPlan, perTxnUnits: bigint, perDayUnits: bigint, options?: VaultOptions) {
    return this.plain(plan, (v) => v.methods.request_caps(perTxnUnits, perDayUnits), options)
  }

  requestController(plan: VaultPlan, newController: string, options?: VaultOptions) {
    return this.plain(
      plan,
      (v) => v.methods.request_controller(AztecAddress.fromStringUnsafe(newController)),
      options,
    )
  }

  requestExit(plan: VaultPlan, amountUnits: bigint, options?: VaultOptions) {
    return this.plain(plan, (v) => v.methods.request_exit(amountUnits), options)
  }

  cancelExit(plan: VaultPlan, options?: VaultOptions) {
    return this.plain(plan, (v) => v.methods.cancel_exit(), options)
  }

  /**
   * Changes the controller with the recovery key, from whichever account sends it. The new
   * controller applies after the Vault's change delay.
   */
  async recover(plan: VaultPlan, newController: string, nonce: Fr, options?: VaultOptions) {
    const message = await recoverMessage(
      Fr.fromHexString(plan.address),
      Fr.fromHexString(newController),
      nonce,
    )
    const signature = await signLimbs(plan.keys.recoveryKey, message)
    return this.plain(
      plan,
      (v) => v.methods.recover(AztecAddress.fromStringUnsafe(newController), nonce, signature),
      options,
    )
  }

  /** Sends the co-signed chunks, at most {@link MAX_VAULT_CALLS_PER_TX} to a transaction. */
  async withdraw(plan: VaultPlan, chunks: WithdrawChunk[], options?: VaultOptions): Promise<CardTxResult[]> {
    const calls = chunks.map(
      (c) => (v: ReturnType<CardVaultService["contract"]>) =>
        v.methods.withdraw(c.amountUnits, Fr.fromHexString(c.nonce), c.expiry, c.signature.map((l) => Fr.fromHexString(l))),
    )
    return this.moving(plan, calls, options)
  }

  /** Pays out an independent withdrawal after its delay, one `exit` call per amount. */
  async exit(plan: VaultPlan, amountsUnits: bigint[], options?: VaultOptions): Promise<CardTxResult[]> {
    return this.moving(
      plan,
      amountsUnits.map((a) => (v: ReturnType<CardVaultService["contract"]>) => v.methods.exit(a)),
      options,
    )
  }

  private async plain(
    plan: VaultPlan,
    make: (v: ReturnType<CardVaultService["contract"]>) => ContractFunctionInteraction,
    options?: VaultOptions,
  ): Promise<CardTxResult> {
    const sendOptions = {
      ...(await this.getSendOptions(this.from, options)),
      additionalScopes: [AztecAddress.fromStringUnsafe(plan.address)],
      onTxHash: options?.onTxHash,
    }
    const sent = this.sendAndWait(
      async () => ({ interaction: make(this.contract(plan)) }),
      ({ txHash }) => ({ txHash }),
      { ...options, sendOptions },
    )
    return sent.txPromise
  }

  private async moving(
    plan: VaultPlan,
    calls: ((v: ReturnType<CardVaultService["contract"]>) => ContractFunctionInteraction)[],
    options?: VaultOptions,
  ): Promise<CardTxResult[]> {
    const results: CardTxResult[] = []
    for (let i = 0; i < calls.length; i += MAX_VAULT_CALLS_PER_TX) {
      const batch = calls.slice(i, i + MAX_VAULT_CALLS_PER_TX)
      results.push(await this.sendTokenBatch(plan, batch, options))
    }
    return results
  }

  private async sendTokenBatch(
    plan: VaultPlan,
    batch: ((v: ReturnType<CardVaultService["contract"]>) => ContractFunctionInteraction)[],
    options?: VaultOptions,
  ): Promise<CardTxResult> {
    const vault = AztecAddress.fromStringUnsafe(plan.address)
    const sendOptions = {
      ...(await this.getSendOptions(this.from, options)),
      additionalScopes: [vault],
      onTxHash: options?.onTxHash,
    }
    const tokenContract = await this.tokenService.getTokenContract()
    const contract = this.contract(plan)
    const sent = this.sendAndWait(
      async () => {
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod: sendOptions.fee?.paymentMethod,
            operationId: options?.operationId,
            benchmarkFlow: options?.kind,
          },
          this.from,
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations: batch.map((make) => ({
              kind: "outerCall" as const,
              interaction: make(contract),
              additionalScopes: [vault],
            })),
            buildOperationCall: outerCall,
            resolveSpendMetadata: vaultSpendMetadataResolver(plan),
          },
        )
        return { interaction: batchCall, sendOpts }
      },
      ({ txHash }) => ({ txHash }),
      { ...options, sendOptions },
    )
    return sent.txPromise
  }
}

/** Adds the TEE capsules to a Vault call. The call's nested token transfer is what the enclave signs. */
function outerCall(op: Operation, capsules: Capsule[]): ContractFunctionInteraction {
  if (op.kind !== "outerCall") {
    throw new Error(`CardVaultService: unexpected operation kind "${op.kind}"; only Vault calls are sent here`)
  }
  return op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
}

/**
 * The enclave needs the owner's address preimage and nullifier hiding key to sign the spend of a
 * note. The only owner here is the Vault, whose keys derive from its secret key.
 */
export function vaultSpendMetadataResolver(plan: VaultPlan): SpendMetadataResolver {
  return async (nullified) => {
    if (!nullified.owner.equals(plan.instance.address)) {
      throw new Error(
        `Vault spend metadata: a call nullified a note of ${nullified.owner.toString()}, and only the Vault ${plan.address} is supported`,
      )
    }
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage: await CompleteAddress.create(
        plan.instance.address,
        plan.instance.publicKeys,
        await computePartialAddress(plan.instance),
      ),
      masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(plan.keys.vaultSecretKey),
    }
  }
}
