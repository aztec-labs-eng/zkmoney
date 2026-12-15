// The user's Vault calls. A call that moves tokens goes through the wallet's TEE flow as an `outerCall`
// operation, as a paylink escrow does. A Vault is a real L2 contract: nothing here fakes a chain.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { SpendMetadataResolver } from "../../oxide/index.js"
import { type MethodOptions, ServiceBase } from "../../services/ServiceBase.js"
import { buildOperationCall } from "../../services/paylink/claim/paylinkClaimSubmit.js"
import { buildTeeOperation } from "../../services/tee/teeOperation.js"
import { cardHashOf } from "./keys.js"
import { centsToBaseUnits } from "./money.js"
import type { CardProgramConfig, WithdrawalGrant } from "./types.js"
import { type CardArtifacts, type VaultHandle, vaultConstructorArgs, vaultSpendMetadata } from "./vault.js"

/** The user's account, as far as Vault calls need it. `ObsidionAccount` fits, and so does a test account. */
export type CardAccount = {
  getAddress(): AztecAddress
  makeSpendMetadataResolver(): Promise<SpendMetadataResolver>
}

export type CardVaultDeps = {
  wallet: ObsidionWallet
  teeSigner: RegisteredTeeSigner
  account: CardAccount
  artifacts: CardArtifacts
  /** The Oxide token contract, with its immutables stored: `TokenService.getTokenContract()`. */
  tokenContract(): Promise<Contract>
}

export type VaultSendOptions = Pick<MethodOptions, "operationId" | "kind" | "confirmGate">

/** The meta of a token transfer. The token contract does not read it. */
const NO_META = Array.from({ length: 7 }, () => Fr.ZERO)

/** Sends the user's Vault calls. A Vault is a real L2 contract: nothing here fakes a chain. */
export class CardVaultService extends ServiceBase {
  constructor(private readonly deps: CardVaultDeps) {
    super(deps.wallet, deps.teeSigner)
  }

  /**
   * What the wallet needs before any Vault call. Each user Vault function that reads the CardRegistry does so in
   * private, so the wallet registers the registry contract.
   */
  async registerProgram(config: CardProgramConfig, registry: ContractArtifact): Promise<void> {
    const { wallet } = this.deps
    const address = AztecAddress.fromStringUnsafe(config.registry)
    const instance = await wallet.node.getContract(address)
    if (!instance) {
      throw new Error(
        `The node has no contract at ${address}. The card program is not deployed on this chain.`,
      )
    }
    await wallet.registerContract(instance, registry)
    // A settle leaves the Vault's change note tagged by the settler. Without this, the PXE does not find it, and
    // the user cannot see or spend the rest of the Vault (platform fact: register the Card System as a sender).
    if (config.settler) await wallet.registerSender(AztecAddress.fromStringUnsafe(config.settler))
  }

  /** Registers the Vault and its Pocket in this PXE with their secret keys, so the PXE reads their notes. */
  async register(handle: VaultHandle): Promise<{ vault: Contract; pocket: Contract }> {
    const { wallet, artifacts } = this.deps
    await wallet.registerContract(handle.instance, artifacts.vault, handle.secrets.secretKey)
    await wallet.registerContract(
      handle.pocket.instance,
      artifacts.pocket,
      handle.secrets.pocketSecretKey,
    )
    return {
      vault: Contract.at(handle.address, artifacts.vault, wallet),
      pocket: Contract.at(handle.pocket.address, artifacts.pocket, wallet),
    }
  }

  /** Whether a private constructor ran on this chain. It leaves only its init nullifier. */
  private async isInitialized(instance: ContractInstanceWithAddress): Promise<boolean> {
    const nullifier = await computeSiloedPrivateInitializationNullifier(
      instance.address,
      instance.initializationHash,
    )
    const leaves = await this.deps.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      [nullifier],
    )
    return leaves.some((leaf) => leaf?.data !== undefined)
  }

  isDeployed(handle: VaultHandle): Promise<boolean> {
    return this.isInitialized(handle.instance)
  }

  isPocketDeployed(handle: VaultHandle): Promise<boolean> {
    return this.isInitialized(handle.pocket.instance)
  }

  /** The Vault's token balance in base units. It is 0 for a Vault that holds nothing or does not exist. */
  async balanceOf(handle: VaultHandle): Promise<bigint> {
    await this.register(handle)
    const token = await this.deps.tokenContract()
    const user = this.deps.account.getAddress()
    const result = await token.methods.balance_of!(handle.address).simulate({
      from: user,
      additionalScopes: [handle.address],
    } as never)
    return BigInt((result as { result: { toString(): string } }).result.toString())
  }

  /** Reads a utility function of the Vault. */
  private async view<T>(handle: VaultHandle, method: string, ...args: unknown[]): Promise<T> {
    const { vault } = await this.register(handle)
    const result = await vault.methods[method]!(...args).simulate({
      from: this.deps.account.getAddress(),
      additionalScopes: [handle.address],
    } as never)
    return (result as { result: T }).result
  }

  /** Whether the owner already set the Pocket. A Vault without a Pocket fails the read. */
  async hasPocket(handle: VaultHandle): Promise<boolean> {
    try {
      const pocket = await this.view<{ toString(): string }>(handle, "get_pocket")
      return pocket.toString() === handle.pocket.address.toString()
    } catch {
      return false
    }
  }

  async hasCard(handle: VaultHandle, cardId: string): Promise<boolean> {
    return this.view<boolean>(handle, "has_card", await cardHashOf(cardId))
  }

  /** Deploys the Vault. The constructor is private, so there is no class or instance publication. */
  async deploy(handle: VaultHandle): Promise<void> {
    await this.deployInstance(handle, this.deps.artifacts.vault, vaultConstructorArgs(handle.params), {
      address: handle.address,
      publicKeys: handle.instance.publicKeys,
      salt: handle.secrets.salt,
    })
  }

  async deployPocket(handle: VaultHandle): Promise<void> {
    await this.deployInstance(
      handle,
      this.deps.artifacts.pocket,
      [handle.address, handle.params.token, handle.params.batcher],
      {
        address: handle.pocket.address,
        publicKeys: handle.pocket.instance.publicKeys,
        salt: handle.secrets.pocketSalt,
      },
    )
  }

  private async deployInstance(
    handle: VaultHandle,
    artifact: ContractArtifact,
    args: unknown[],
    target: { address: AztecAddress; publicKeys: ContractInstanceWithAddress["publicKeys"]; salt: Fr },
  ) {
    const { wallet, account } = this.deps
    await this.register(handle)
    const sendOptions = await this.getSendOptions(account.getAddress())
    await Contract.deploy(wallet, artifact, args, "constructor", {
      publicKeys: target.publicKeys,
      salt: target.salt,
      deployer: AztecAddress.ZERO,
    } as never).send({
      ...sendOptions,
      additionalScopes: [target.address],
      // The Vault has public functions (its exit list), so its instance must be published. aztec.js skips a class
      // that is already published. The Pocket has none, so it stays private.
      skipClassPublication: artifact.name !== "Vault",
      skipInstancePublication: artifact.name !== "Vault",
      universalDeploy: true,
    } as never)
  }

  /** Sets the Credit Pocket of the Vault. It works once. */
  setPocket(handle: VaultHandle, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) => vault.methods.set_pocket!(handle.secrets.ownerSecret, handle.pocket.address),
      o,
    )
  }

  /** Attaches the card to the Vault: the Vault stores the hash of the provider card ID. */
  async addCard(handle: VaultHandle, cardId: string, o?: VaultSendOptions) {
    const hash = await cardHashOf(cardId)
    return this.send(
      handle,
      (vault) => vault.methods.add_card!(handle.secrets.ownerSecret, hash),
      o,
    )
  }

  /** Sets the caps. `perTx` and `perDay` are USD cents. They apply after the change delay. */
  setCaps(handle: VaultHandle, caps: { perTx: bigint; perDay: bigint }, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) =>
        vault.methods.set_caps!(
          handle.secrets.ownerSecret,
          centsToBaseUnits(caps.perTx),
          centsToBaseUnits(caps.perDay),
        ),
      o,
    )
  }

  /** The fast withdrawal: the co-signer's grant, sent before its expiry. */
  withdraw(handle: VaultHandle, grant: WithdrawalGrant, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) =>
        vault.methods.fast_withdraw!(
          handle.secrets.ownerSecret,
          AztecAddress.fromStringUnsafe(grant.to),
          centsToBaseUnits(BigInt(grant.amount)),
          Fr.fromString(grant.nonce),
          BigInt(grant.expiry),
          grant.signature.map((limb) => Fr.fromString(limb)),
          NO_META,
        ),
      o,
    )
  }

  /** Step 1 of the independent withdrawal. No Labs service takes part. `amount` is USD cents. */
  requestExit(handle: VaultHandle, amount: bigint, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) => vault.methods.request_exit!(handle.secrets.ownerSecret, centsToBaseUnits(amount)),
      o,
    )
  }

  /** Ends the open independent withdrawal without paying the rest. */
  closeExit(handle: VaultHandle, o?: VaultSendOptions) {
    return this.send(handle, (vault) => vault.methods.close_exit!(handle.secrets.ownerSecret), o)
  }

  /** Step 2, after the exit delay. `amount` is USD cents. */
  completeExit(handle: VaultHandle, amount: bigint, to: AztecAddress, o?: VaultSendOptions) {
    return this.send(
      handle,
      (vault) =>
        vault.methods.payout_exit!(
          handle.secrets.ownerSecret,
          to,
          centsToBaseUnits(amount),
          NO_META,
        ),
      o,
    )
  }

  private async send(
    handle: VaultHandle,
    call: (vault: Contract) => ReturnType<Contract["methods"][string]>,
    options?: VaultSendOptions,
  ): Promise<{ txHash: string }> {
    const { wallet, account } = this.deps
    const { vault } = await this.register(handle)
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
