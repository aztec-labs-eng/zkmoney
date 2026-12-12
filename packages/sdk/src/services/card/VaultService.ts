/**
 * The L2 calls of the card Vault from the user's side: deploy, claim, the profile, the co-signed withdrawal and the
 * independent exit. The Vault owns Oxide token notes under its own keys, so each call that moves its tokens runs as an
 * `outerCall` through the TEE two-pass flow (`buildTeeOperation`), as a paylink claim does. This ports
 * `packages/vault-client/src/index.ts` of the card repository.
 *
 * Every method reads the account that signs from the constructor. A method that sends returns the transaction hash after
 * the transaction is mined.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract, NO_WAIT, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr, type GrumpkinScalar } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import type { Account } from "@aztec-labs/aztec.js/account"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import {
  CompleteAddress,
  computePartialAddress,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { loadContractArtifact, type NoirCompiledContract } from "@aztec-labs/aztec.js/abi"
import type { SpendMetadata } from "@oxide/oxide-client/token_operations_collector.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { ServiceBase, type MethodOptions } from "../ServiceBase.js"
import { buildTeeOperation } from "../tee/teeOperation.js"
import type { Operation } from "../../oxide/index.js"
import { TESTNET_TIMEOUT } from "../../utils/constants.js"
import { waitForTx } from "../../utils/waitForTx.js"
import type { TokenService } from "../token/TokenService.js"

/** The token contract reads no `meta` element of these calls. The length is that of the Oxide token. */
export const VAULT_META = Array.from({ length: 7 }, () => Fr.ZERO)
/** `complete_exit` pays at most this many chunks in one call. */
export const EXIT_CHUNKS = 4

/** The program values that every Vault of a network shares. With a Vault's keys they give its address. */
export interface VaultNetwork {
  token: AztecAddress
  settlement: AztecAddress
  operator: AztecAddress
  cosignerRegistry: AztecAddress
  /** Base units per UTC day. */
  debitLimit: bigint
}

/** What a Vault's address and constructor need of its user. */
export interface VaultKeyMaterial {
  secretKey: Fr
  deploySalt: Fr
  recoveryKey: { x: Fr; y: Fr }
}

export interface VaultSlot {
  current: Fr
  scheduled: Fr
  appliesAt: bigint
}

export interface VaultSlots {
  controller: VaultSlot
  profile: VaultSlot
  exit: VaultSlot
}

export interface VaultCosignature {
  amount: bigint
  expiry: bigint
  nonce: Fr
  /** The 4 Schnorr limbs. */
  signature: Fr[]
}

const loadVaultArtifact = async (): Promise<ContractArtifact> =>
  loadContractArtifact(
    (await import("./artifacts/vault.js")).default as unknown as NoirCompiledContract,
  )

const loadRegistryArtifact = async (): Promise<ContractArtifact> =>
  loadContractArtifact(
    (await import("./artifacts/cosignerRegistry.js")).default as unknown as NoirCompiledContract,
  )

function slotOf(value: unknown): VaultSlot {
  const [current, scheduled, appliesAt] = value as [bigint, bigint, bigint]
  return { current: new Fr(current), scheduled: new Fr(scheduled), appliesAt: BigInt(appliesAt) }
}

/** The options of a Vault call. `onTxHash` hears the hash as soon as the node has the transaction. */
export type VaultCallOptions = MethodOptions<{ onTxHash?: (txHash: string) => void }>

export class VaultService extends ServiceBase {
  private readonly spend = new Map<string, { preimage: CompleteAddress; hidingKey: GrumpkinScalar }>()
  private artifact: Promise<ContractArtifact> | undefined

  constructor(
    wallet: ObsidionWallet,
    teeSigner: RegisteredTeeSigner,
    private readonly deps: {
      account: Account
      tokenService: Pick<TokenService, "getTokenContract">
      network: VaultNetwork
    },
  ) {
    super(wallet, teeSigner)
  }

  private get account(): AztecAddress {
    return this.deps.account.getAddress()
  }

  private vaultArtifact(): Promise<ContractArtifact> {
    return (this.artifact ??= loadVaultArtifact())
  }

  private async config(keys: VaultKeyMaterial) {
    const { network } = this.deps
    return {
      token: network.token,
      settlement: network.settlement,
      operator: network.operator,
      cosigner_registry: network.cosignerRegistry,
      recovery_key_x: keys.recoveryKey.x,
      recovery_key_y: keys.recoveryKey.y,
      debit_limit: network.debitLimit,
    }
  }

  private async deployment(keys: VaultKeyMaterial) {
    const { publicKeys } = await deriveKeys(keys.secretKey)
    return Contract.deploy(
      this.wallet,
      await this.vaultArtifact(),
      [await this.config(keys)],
      "constructor",
      { salt: keys.deploySalt, publicKeys, universalDeploy: true },
    )
  }

  /** The Vault's instance and address, deployed or not. A new device checks it on the node. */
  async predict(keys: VaultKeyMaterial): Promise<ContractInstanceWithAddress> {
    return (await this.deployment(keys)).getInstance()
  }

  /** Whether the node knows a contract at `address`. */
  async exists(address: AztecAddress): Promise<boolean> {
    return (await this.wallet.node.getContract(address)) !== undefined
  }

  /**
   * Gives the user's PXE the Vault's keys, so that it reads and spends the Vault's notes. The Card System's operator tags
   * the Vault's change notes, so the PXE learns it as a sender. Also learns the Co-signer Registry, which `withdraw`
   * calls.
   */
  async register(instance: ContractInstanceWithAddress, keys: VaultKeyMaterial): Promise<void> {
    const artifact = await this.vaultArtifact()
    await this.wallet.registerContract(instance, artifact, keys.secretKey)
    const derived = await deriveKeys(keys.secretKey)
    this.spend.set(instance.address.toString(), {
      preimage: await CompleteAddress.fromPublicKeysAndPartialAddress(
        instance.publicKeys,
        await computePartialAddress(instance),
      ),
      hidingKey: derived.masterNullifierHidingSecretKey,
    })
    await this.wallet.registerSender(this.account, "card vault owner")
    await this.wallet.registerSender(this.deps.network.operator, "card operator")
    const registry = await this.wallet.node.getContract(this.deps.network.cosignerRegistry)
    if (registry) await this.wallet.registerContract(registry, await loadRegistryArtifact())
  }

  private async vault(address: AztecAddress): Promise<Contract> {
    return Contract.at(address, await this.vaultArtifact(), this.wallet)
  }

  /** Sends a call that moves no tokens, as the account, and waits for it. */
  private async sendPlain(
    interaction: ContractFunctionInteraction,
    options?: VaultCallOptions,
  ): Promise<{ txHash: string }> {
    const sendOptions = await this.getSendOptions(this.account, options)
    const sent = this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash }) => ({ txHash }),
      { ...options, sendOptions: { ...sendOptions, from: this.account } },
    )
    void sent.txHash.then(options?.onTxHash, () => undefined)
    return sent.txPromise
  }

  /** Deploys the Vault (a universal deploy: any account may send it). */
  async deploy(keys: VaultKeyMaterial, options?: VaultCallOptions): Promise<{ txHash: string }> {
    const deployment = await this.deployment(keys)
    const sendOptions = await this.getSendOptions(this.account, options)
    const { txHash } = await deployment.send({ ...sendOptions, from: this.account, wait: NO_WAIT })
    options?.onTxHash?.(txHash.toString())
    await waitForTx(
      this.wallet.node,
      txHash,
      { ...this.wallet.defaultWaitOpts, timeout: TESTNET_TIMEOUT },
      this.wallet.pace,
    )
    return { txHash: txHash.toString() }
  }

  /** The user's account takes the Vault. The recovery key signed `claim_message`. */
  async claim(
    vault: AztecAddress,
    controller: Fr,
    recoverySignature: Fr[],
    options?: VaultCallOptions,
  ) {
    const contract = await this.vault(vault)
    return this.sendPlain(contract.methods.claim!(controller, recoverySignature), options)
  }

  async initProfile(vault: AztecAddress, controllerSalt: Fr, profile: Fr, options?: VaultCallOptions) {
    const contract = await this.vault(vault)
    return this.sendPlain(contract.methods.init_profile!(controllerSalt, profile), options)
  }

  async setProfile(vault: AztecAddress, controllerSalt: Fr, profile: Fr, options?: VaultCallOptions) {
    const contract = await this.vault(vault)
    return this.sendPlain(contract.methods.set_profile!(controllerSalt, profile), options)
  }

  async requestExit(vault: AztecAddress, controllerSalt: Fr, exit: Fr, options?: VaultCallOptions) {
    const contract = await this.vault(vault)
    return this.sendPlain(contract.methods.request_exit!(controllerSalt, exit), options)
  }

  /** Anyone may send it: the recovery key signed `recover_message`. */
  async recover(
    vault: AztecAddress,
    controller: Fr,
    nonce: Fr,
    recoverySignature: Fr[],
    options?: VaultCallOptions,
  ) {
    const contract = await this.vault(vault)
    return this.sendPlain(contract.methods.recover!(controller, nonce, recoverySignature), options)
  }

  /** `withdraw` moves the Vault's tokens to the account, so it runs through the TEE two-pass flow. */
  async withdraw(
    vault: AztecAddress,
    controllerSalt: Fr,
    cosignature: VaultCosignature,
    options?: VaultCallOptions,
  ) {
    const contract = await this.vault(vault)
    return this.sendVaultOperation(
      vault,
      contract.methods.withdraw!(
        cosignature.amount,
        controllerSalt,
        cosignature.expiry,
        cosignature.nonce,
        cosignature.signature,
        VAULT_META,
      ),
      options,
    )
  }

  /** Pays up to `EXIT_CHUNKS` chunks of a requested exit. Each chunk is at most the token's note cap. */
  async completeExit(
    vault: AztecAddress,
    controllerSalt: Fr,
    exit: { amount: bigint; nonce: Fr; exitSalt: Fr },
    chunks: bigint[],
    options?: VaultCallOptions,
  ) {
    if (chunks.length > EXIT_CHUNKS) throw new Error(`complete_exit pays at most ${EXIT_CHUNKS} chunks.`)
    const padded = [...chunks, 0n, 0n, 0n, 0n].slice(0, EXIT_CHUNKS)
    const contract = await this.vault(vault)
    return this.sendVaultOperation(
      vault,
      contract.methods.complete_exit!(
        controllerSalt,
        exit.amount,
        exit.nonce,
        exit.exitSalt,
        padded,
        VAULT_META,
      ),
      options,
    )
  }

  private async sendVaultOperation(
    vault: AztecAddress,
    interaction: ContractFunctionInteraction,
    options?: VaultCallOptions,
  ): Promise<{ txHash: string }> {
    const spend = this.spend.get(vault.toString())
    if (!spend)
      throw new Error("The Vault is not registered in this wallet. Call `register` before a call that moves its tokens.")
    const sendOptions = await this.getSendOptions(this.account, options)
    const tokenContract = await this.deps.tokenService.getTokenContract()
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
          this.account,
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations: [{ kind: "outerCall", interaction, additionalScopes: [vault] } as Operation],
            buildOperationCall: (op, capsules) => {
              if (op.kind !== "outerCall")
                throw new Error(`The Vault flow builds outerCall operations only, not "${op.kind}".`)
              return op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
            },
            // The Vault owns each note that the call spends.
            resolveSpendMetadata: async (nullified) => {
              if (!nullified.owner.equals(vault))
                throw new Error(`The call spent a note of ${nullified.owner}, and only the Vault ${vault} is allowed.`)
              return {
                creationTxHash: nullified.creationTxHash,
                ownerAddressPreimage: spend.preimage,
                masterNullifierHidingKey: spend.hidingKey,
              } as SpendMetadata
            },
            additionalScopes: [vault],
          },
        )
        return { interaction: batchCall, sendOpts }
      },
      ({ txHash }) => ({ txHash }),
      { ...options, sendOptions: { ...sendOptions, from: this.account, additionalScopes: [vault] } },
    )
    void sent.txHash.then(options?.onTxHash, () => undefined)
    return sent.txPromise
  }

  /** The Vault's public state: any wallet that holds the Vault's contract reads it. */
  async readSlots(vault: AztecAddress): Promise<VaultSlots> {
    const contract = await this.vault(vault)
    const read = async (name: "get_controller" | "get_profile" | "get_exit") => {
      const { result } = await contract.methods[name]!().simulate({ from: this.account })
      return slotOf(result)
    }
    return {
      controller: await read("get_controller"),
      profile: await read("get_profile"),
      exit: await read("get_exit"),
    }
  }
}
