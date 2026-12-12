/**
 * The account's card Vault on L2: its address, its PXE registration, and its owner calls. The Vault holds Oxide token
 * notes under its own address, so a call that moves them runs the TEE two-pass flow as an `outerCall` operation, with
 * the Vault's keys as the spend metadata (the same shape as a paylink escrow).
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Contract, type SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import {
  computePartialAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { deriveKeys, deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { Point } from "@aztec-labs/foundation/curves/grumpkin"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { getCardVaultArtifact } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { type MethodOptions, ServiceBase } from "../ServiceBase.js"
import { buildTeeOperation } from "../tee/teeOperation.js"
import { buildOperationCall } from "../paylink/claim/paylinkClaimSubmit.js"
import { resolveFeePaymentMethod } from "../helpers/feeResolution.js"
import type { CardVaultKeys } from "./cardKeys.js"
import type { Cosignature } from "./cardSystemClient.js"

/** The Card System's public parameters that every Vault's config names. */
export interface CardProgramConfig {
  cosigner: Point
  payer: AztecAddress
  settlement: AztecAddress
  token: AztecAddress
  /** The Vault limit: the most `pay` moves in one UTC day, in token units. */
  dailyPayCap: bigint
}

export function cardVaultConfigArg(
  keys: CardVaultKeys,
  cardKeyHash: Fr,
  program: CardProgramConfig,
) {
  return {
    owner_hash: keys.ownerHash,
    card_key_hash: cardKeyHash,
    cosigner_x: program.cosigner.x,
    cosigner_y: program.cosigner.y,
    payer: program.payer,
    settlement: program.settlement,
    token: program.token,
    daily_pay_cap: program.dailyPayCap,
  }
}

export interface CardVault {
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
  keys: CardVaultKeys
}

/** The Vault's address is a function of the account secret and the program config, with no deployer in it. */
export async function cardVaultOf(
  keys: CardVaultKeys,
  cardKeyHash: Fr,
  program: CardProgramConfig,
): Promise<CardVault> {
  const artifact = await getCardVaultArtifact()
  const { publicKeys } = await deriveKeys(keys.vaultSecret)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: [cardVaultConfigArg(keys, cardKeyHash, program)],
    salt: keys.salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
  return { instance, artifact, keys }
}

/** The fields the Card System's Vault Manager needs: privacy keys (no secret key) and the deployment parameters. */
export async function cardVaultRegistration(
  vault: CardVault,
  cardKeyHash: Fr,
  program: CardProgramConfig,
  sender: AztecAddress,
) {
  const keys = await deriveKeys(vault.keys.vaultSecret)
  return {
    vault: vault.instance.address.toString(),
    salt: vault.keys.salt.toString(),
    publicKeys: keys.publicKeys.toString(),
    config: {
      ownerHash: vault.keys.ownerHash.toString(),
      cardKeyHash: cardKeyHash.toString(),
      cosigner: program.cosigner.toString(),
      payer: program.payer.toString(),
      settlement: program.settlement.toString(),
      token: program.token.toString(),
      dailyPayCap: program.dailyPayCap.toString(),
    },
    privacyKeys: {
      masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey.toString(),
      masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey.toString(),
      masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey.toString(),
      masterTaggingSecretKey: keys.masterTaggingSecretKey.toString(),
      masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey.toString(),
      masterFallbackPublicKey: keys.masterFallbackPublicKey.toString(),
    },
    sender: sender.toString(),
  }
}

/** Spend metadata for the Vault's own notes. Any other owner goes to `fallback` (the account's own resolver). */
export function cardVaultSpendMetadata(
  vault: CardVault,
  fallback?: SpendMetadataResolver,
): SpendMetadataResolver {
  return async (nullified) => {
    if (!nullified.owner.equals(vault.instance.address)) {
      if (fallback) return fallback(nullified)
      throw new Error(
        `[cardVaultSpendMetadata] unexpected note owner ${nullified.owner.toString()}`,
      )
    }
    if (nullified.creationTxHash.equals(TxHash.zero())) {
      throw new Error("[cardVaultSpendMetadata] the Vault note has no creation tx yet")
    }
    const { publicKeys } = await deriveKeys(vault.keys.vaultSecret)
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage: await CompleteAddress.create(
        vault.instance.address,
        publicKeys,
        await computePartialAddress(vault.instance),
      ),
      masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(vault.keys.vaultSecret),
    }
  }
}

export class CardVaultService extends ServiceBase {
  private readonly vault: CardVault
  private readonly account: AztecAddress
  private readonly program: CardProgramConfig

  constructor(
    wallet: ObsidionWallet,
    account: AztecAddress,
    vault: CardVault,
    program: CardProgramConfig,
    teeSigner?: RegisteredTeeSigner,
  ) {
    super(wallet, teeSigner)
    this.vault = vault
    this.account = account
    this.program = program
  }

  get address(): AztecAddress {
    return this.vault.instance.address
  }

  /** Puts the Vault in this PXE with its secret key, and names the senders whose notes reach it. */
  async register(): Promise<Contract> {
    const { instance, artifact, keys } = this.vault
    await this.wallet.registerContract(instance, artifact, keys.vaultSecret)
    // Card System payments leave change notes that the payer tags (platform fact).
    await this.wallet.registerSender(this.program.payer, "card-payer")
    await this.wallet.registerSender(instance.address, "card-vault")
    return Contract.at(instance.address, artifact, this.wallet)
  }

  /** True when the Vault's initialization nullifier is on chain. */
  async isDeployed(): Promise<boolean> {
    const metadata = await this.wallet
      .getContractMetadata(this.vault.instance.address)
      .catch(() => undefined)
    return metadata?.initializationStatus === "INITIALIZED"
  }

  private async sendOptions(): Promise<SendInteractionOptions> {
    const base = await this.wallet.getDefaultSendOptions(this.account)
    return {
      ...base,
      from: this.account,
      additionalScopes: [...(base?.additionalScopes ?? []), this.vault.instance.address],
    }
  }

  /** Deploys the Vault privately. No class or instance publication: every function is private. */
  async deploy(cardKeyHash: Fr): Promise<TxReceipt> {
    const { artifact, keys } = this.vault
    const { publicKeys } = await deriveKeys(keys.vaultSecret)
    const deployment = Contract.deploy(
      this.wallet,
      artifact,
      [cardVaultConfigArg(keys, cardKeyHash, this.program)],
      undefined,
      {
        publicKeys,
        universalDeploy: true,
        salt: keys.salt,
      },
    )
    const { receipt } = await deployment.send({
      ...(await this.sendOptions()),
      skipClassPublication: true,
      skipInstancePublication: true,
    })
    return receipt
  }

  async registerCard(cardRef: Fr): Promise<TxReceipt> {
    const contract = await this.register()
    const { receipt } = await contract.methods
      .register_card(this.vault.keys.ownerSecret, cardRef)
      .send(await this.sendOptions())
    return receipt
  }

  /** Records an independent withdrawal request. No Labs service takes part; it pays out after 42 days. */
  async requestExit(amount: bigint, recipient: AztecAddress, id: Fr): Promise<TxReceipt> {
    const contract = await this.register()
    const { receipt } = await contract.methods
      .request_exit(this.vault.keys.ownerSecret, amount, recipient, id)
      .send(await this.sendOptions())
    return receipt
  }

  /** Sends a co-signed withdrawal: the Vault's notes move, so it runs the TEE flow. */
  withdrawCosigned(
    cosigned: Cosignature,
    recipient: AztecAddress,
    tokenContract: Contract,
    fallback?: SpendMetadataResolver,
    options?: MethodOptions,
  ) {
    return this.moveVaultNotes(
      async (contract) =>
        contract.methods.withdraw_cosigned(
          this.vault.keys.ownerSecret,
          BigInt(cosigned.amountUnits),
          recipient,
          Fr.fromString(cosigned.nonce),
          BigInt(cosigned.expiry),
          cosigned.signature.map((limb) => Fr.fromString(limb)),
        ),
      tokenContract,
      fallback,
      options,
    )
  }

  /** Completes an exit request after its delay (part of it, when the amount exceeds one transfer). */
  completeExit(
    id: Fr,
    amount: bigint,
    tokenContract: Contract,
    fallback?: SpendMetadataResolver,
    options?: MethodOptions,
  ) {
    return this.moveVaultNotes(
      async (contract) => contract.methods.complete_exit(this.vault.keys.ownerSecret, id, amount),
      tokenContract,
      fallback,
      options,
    )
  }

  private async moveVaultNotes(
    interactionOf: (contract: Contract) => Promise<ReturnType<Contract["methods"][string]>>,
    tokenContract: Contract,
    fallback: SpendMetadataResolver | undefined,
    options?: MethodOptions,
  ) {
    const initFn = async () => {
      const contract = await this.register()
      const interaction = await interactionOf(contract)
      const paymentMethod = await resolveFeePaymentMethod(
        options,
        undefined,
        this.wallet,
        this.account,
      )
      const { batchCall, sendOpts } = await buildTeeOperation(
        { wallet: this.wallet, node: this.wallet.node, paymentMethod },
        this.account,
        {
          tokenContract,
          signer: this.getTeeSigner(),
          operations: [
            { kind: "outerCall", interaction, additionalScopes: [this.vault.instance.address] },
          ],
          buildOperationCall,
          resolveSpendMetadata: cardVaultSpendMetadata(this.vault, fallback),
        },
      )
      return { interaction: batchCall, sendOpts }
    }
    const sendOptions = options?.sendOptions ?? (await this.sendOptions())
    return this.sendAndWait(initFn, ({ txHash, receipt }) => ({ txHash, receipt }), {
      ...options,
      sendOptions,
    }).txPromise
  }
}
