// The user's Vault: its address, deployment, registration in the PXE, and each call the wallet sends to it. A Vault
// call that moves tokens goes through the wallet's TEE flow as an `outerCall` operation, as a paylink escrow does.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Contract, getContractInstanceFromInstantiationParams } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  CompleteAddress,
  computePartialAddress,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { SpendMetadataResolver } from "../../oxide/index.js"
import { type MethodOptions, ServiceBase } from "../../services/ServiceBase.js"
import { buildOperationCall } from "../../services/paylink/claim/paylinkClaimSubmit.js"
import { buildTeeOperation } from "../../services/tee/teeOperation.js"
import { cardCommitmentOf, vaultSecretsOf, type VaultSecrets } from "./keys.js"
import { centsToBaseUnits } from "./money.js"
import type { VaultRegistration, WithdrawalGrant } from "./types.js"

/** The Vault constructor arguments. They fix the address. */
export type VaultParams = {
  ownerHash: Fr
  token: AztecAddress
  batcher: AztecAddress
  registry: AztecAddress
  rateCap: bigint
  maxTransfer: bigint
  exitDelay: bigint
  requestWindow: bigint
}

/** `VaultParams` as the JSON that the config and the registration carry: bigints as decimals, fields as hex. */
export type VaultParamsWire = {
  ownerHash: string
  token: string
  batcher: string
  registry: string
  rateCap: string
  maxTransfer: string
  exitDelay: string
  requestWindow: string
}

/** The program constants of a Vault, which the config gives and which do not depend on the user. */
export type VaultConstants = Omit<VaultParams, "ownerHash">
export type VaultConstantsWire = Omit<VaultParamsWire, "ownerHash">

export function vaultConstantsFromWire(wire: VaultConstantsWire): VaultConstants {
  return {
    token: AztecAddress.fromStringUnsafe(wire.token),
    batcher: AztecAddress.fromStringUnsafe(wire.batcher),
    registry: AztecAddress.fromStringUnsafe(wire.registry),
    rateCap: BigInt(wire.rateCap),
    maxTransfer: BigInt(wire.maxTransfer),
    exitDelay: BigInt(wire.exitDelay),
    requestWindow: BigInt(wire.requestWindow),
  }
}

export function vaultParamsToWire(params: VaultParams): VaultParamsWire {
  return {
    ownerHash: params.ownerHash.toString(),
    token: params.token.toString(),
    batcher: params.batcher.toString(),
    registry: params.registry.toString(),
    rateCap: params.rateCap.toString(),
    maxTransfer: params.maxTransfer.toString(),
    exitDelay: params.exitDelay.toString(),
    requestWindow: params.requestWindow.toString(),
  }
}

function constructorArg(p: VaultParams) {
  return {
    owner_hash: p.ownerHash,
    token: p.token,
    batcher: p.batcher,
    registry: p.registry,
    rate_cap: p.rateCap,
    max_transfer: p.maxTransfer,
    exit_delay: p.exitDelay,
    request_window: p.requestWindow,
  }
}

/**
 * The Vault instance is a function of its secret, salt and params only: it has no deployer. The wallet finds a
 * Vault from the account secret alone.
 */
export async function vaultInstanceOf(
  artifact: ContractArtifact,
  params: VaultParams,
  secretKey: Fr,
  salt: Fr,
): Promise<ContractInstanceWithAddress> {
  const { publicKeys } = await deriveKeys(secretKey)
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: [constructorArg(params)],
    constructorArtifact: "constructor",
    salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
}

/** Vault `index` of an account, ready to use: its secrets, instance and parameters. */
export type VaultHandle = {
  index: number
  secrets: VaultSecrets
  params: VaultParams
  instance: ContractInstanceWithAddress
  address: AztecAddress
}

export async function vaultHandleOf(
  artifact: ContractArtifact,
  constants: VaultConstants,
  msk: Fr,
  index: number,
): Promise<VaultHandle> {
  const secrets = await vaultSecretsOf(msk, index)
  const params: VaultParams = { ...constants, ownerHash: secrets.ownerHash }
  const instance = await vaultInstanceOf(artifact, params, secrets.secretKey, secrets.salt)
  return { index, secrets, params, instance, address: instance.address }
}

/** What the Settler needs to rebuild the Vault address and read its notes. It never gets the owner secret. */
export async function vaultRegistrationOf(
  handle: VaultHandle,
  card: { cardId: string; cardSalt: Fr },
): Promise<VaultRegistration> {
  const keys = await deriveKeys(handle.secrets.secretKey)
  return {
    vault: handle.address.toString(),
    params: vaultParamsToWire(handle.params),
    salt: handle.secrets.salt.toString(),
    privacyKeys: {
      nhk: keys.masterNullifierHidingSecretKey.toString(),
      ivsk: keys.masterIncomingViewingSecretKey.toString(),
      ovsk: keys.masterOutgoingViewingSecretKey.toString(),
      tsk: keys.masterTaggingSecretKey.toString(),
      msgPk: keys.masterMessageSigningPublicKey.toString(),
      fbPk: keys.masterFallbackPublicKey.toString(),
    },
    cardId: card.cardId,
    cardSalt: card.cardSalt.toString(),
  }
}

/** The spend metadata of notes that the Vault owns, which the TEE needs to sign a spend of them. */
async function vaultSpendMetadata(handle: VaultHandle) {
  const keys = await deriveKeys(handle.secrets.secretKey)
  return {
    ownerAddressPreimage: await CompleteAddress.fromPublicKeysAndPartialAddress(
      handle.instance.publicKeys,
      await computePartialAddress(handle.instance),
    ),
    masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
  }
}

export type CardVaultDeps = {
  wallet: ObsidionWallet
  teeSigner: RegisteredTeeSigner
  account: ObsidionAccount
  artifact: ContractArtifact
  /** The Oxide token contract, with its immutables stored: `TokenService.getTokenContract()`. */
  tokenContract(): Promise<Contract>
}

export type VaultSendOptions = Pick<MethodOptions, "operationId" | "kind" | "confirmGate">

/** Sends the user's Vault calls. A Vault is a real L2 contract: nothing here fakes a chain. */
export class CardVaultService extends ServiceBase {
  constructor(private readonly deps: CardVaultDeps) {
    super(deps.wallet, deps.teeSigner)
  }

  /** Registers the Vault in this PXE with its secret key, so the PXE reads its notes and makes its nullifiers. */
  async register(handle: VaultHandle): Promise<Contract> {
    const { wallet, artifact } = this.deps
    await wallet.registerContract(handle.instance, artifact, handle.secrets.secretKey)
    return Contract.at(handle.address, artifact, wallet)
  }

  /** The Vault's token balance in base units. It is 0 for a Vault that holds nothing or does not exist. */
  async balanceOf(handle: VaultHandle): Promise<bigint> {
    await this.register(handle)
    const token = await this.deps.tokenContract()
    const user = this.deps.account.getAddress()
    const result = await token.methods
      .balance_of!(handle.address)
      .simulate({ from: user, additionalScopes: [handle.address] } as never)
    return BigInt((result as { result: { toString(): string } }).result.toString())
  }

  /** Deploys the Vault. The constructor is private, so there is no class or instance publication. */
  async deploy(handle: VaultHandle): Promise<void> {
    const { wallet, artifact, account } = this.deps
    await this.register(handle)
    const { publicKeys } = handle.instance
    const sendOptions = await this.getSendOptions(account.getAddress())
    await Contract.deploy(wallet, artifact, [constructorArg(handle.params)], "constructor", {
      publicKeys,
      salt: handle.secrets.salt,
      deployer: AztecAddress.ZERO,
    } as never).send({
      ...sendOptions,
      additionalScopes: [handle.address],
      skipClassPublication: true,
      skipInstancePublication: true,
      universalDeploy: true,
    } as never)
  }

  /** Records the card in the Vault. The Settler checks this note before it registers the Vault. */
  async addCard(handle: VaultHandle, card: { cardId: string; cardSalt: Fr; accountId: Fr }, o?: VaultSendOptions) {
    const commitment = await cardCommitmentOf({
      provider: "rain",
      cardId: card.cardId,
      accountKeyHash: card.accountId,
      salt: card.cardSalt,
    })
    return this.send(handle, (vault) => vault.methods.add_card!(commitment, handle.secrets.ownerSecret), o)
  }

  /** Sets the caps. `perTx` and `perDay` are USD cents. They apply after the change delay. */
  setCaps(handle: VaultHandle, caps: { perTx: bigint; perDay: bigint }, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) =>
        vault.methods.set_caps!(
          centsToBaseUnits(caps.perTx),
          centsToBaseUnits(caps.perDay),
          handle.secrets.ownerSecret,
        ),
      o,
    )
  }

  /** The fast withdrawal: the Ledger API's co-signed grant, sent before its expiry. */
  withdraw(handle: VaultHandle, grant: WithdrawalGrant, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) =>
        vault.methods.withdraw!(
          BigInt(grant.amountBaseUnits),
          AztecAddress.fromStringUnsafe(grant.to),
          Fr.fromString(grant.nonce),
          BigInt(grant.expiry),
          grant.signature.map((limb) => Fr.fromString(limb)),
          handle.secrets.ownerSecret,
        ),
      o,
    )
  }

  /** Step 1 of the independent withdrawal. No Labs service takes part. `amount` is USD cents. */
  requestExit(handle: VaultHandle, amount: bigint, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) => vault.methods.request_exit!(centsToBaseUnits(amount), handle.secrets.ownerSecret),
      o,
    )
  }

  /** Step 2, after the exit delay. `amount` is USD cents. */
  completeExit(handle: VaultHandle, amount: bigint, to: AztecAddress, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) =>
        vault.methods.complete_exit!(centsToBaseUnits(amount), to, handle.secrets.ownerSecret),
      o,
    )
  }

  private async send(
    handle: VaultHandle,
    call: (vault: Contract) => ReturnType<Contract["methods"][string]>,
    options?: VaultSendOptions,
  ): Promise<{ txHash: string }> {
    const { wallet, account } = this.deps
    const vault = await this.register(handle)
    const user = account.getAddress()
    const [tokenContract, userResolver, vaultMetadata, sendOptions] = await Promise.all([
      this.deps.tokenContract(),
      account.makeSpendMetadataResolver(),
      vaultSpendMetadata(handle),
      this.getSendOptions(user, options),
    ])
    const resolveSpendMetadata: SpendMetadataResolver = (nullified) =>
      nullified.owner.equals(handle.address)
        ? Promise.resolve({ creationTxHash: nullified.creationTxHash, ...vaultMetadata })
        : userResolver(nullified)
    const { batchCall, sendOpts } = await buildTeeOperation(
      { wallet, node: wallet.node, paymentMethod: sendOptions.fee?.paymentMethod },
      user,
      {
        tokenContract,
        signer: this.getTeeSigner(),
        operations: [
          { kind: "outerCall", interaction: call(vault), additionalScopes: [handle.address] },
        ],
        buildOperationCall,
        resolveSpendMetadata,
      },
    )
    const sent = this.sendAndWait(
      async () => ({ interaction: batchCall, sendOpts }),
      (result) => result,
      { ...options, sendOptions, silent: true },
    )
    const { txHash } = await sent.txPromise
    return { txHash }
  }
}
