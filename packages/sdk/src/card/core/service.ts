// The user's Vault calls. A call that moves tokens goes through the wallet's TEE flow as an `outerCall`
// operation, as a paylink escrow does. A Vault is a real L2 contract: nothing here fakes a chain.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { SpendMetadataResolver } from "../../oxide/index.js"
import { type MethodOptions, ServiceBase } from "../../services/ServiceBase.js"
import { buildOperationCall } from "../../services/paylink/claim/paylinkClaimSubmit.js"
import { buildTeeOperation } from "../../services/tee/teeOperation.js"
import { cardCommitmentOf } from "./keys.js"
import { centsToBaseUnits } from "./money.js"
import type { CardProgramConfig, WithdrawalGrant } from "./types.js"
import { constructorArg, type VaultHandle, vaultSpendMetadata } from "./vault.js"

/** The user's account, as far as Vault calls need it. `ObsidionAccount` fits, and so does a test account. */
export type CardAccount = {
  getAddress(): AztecAddress
  makeSpendMetadataResolver(): Promise<SpendMetadataResolver>
}

export type CardVaultDeps = {
  wallet: ObsidionWallet
  teeSigner: RegisteredTeeSigner
  account: CardAccount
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

  /**
   * What the wallet needs before any Vault call. Each user Vault function reads the SettlementRegistry, so the
   * wallet registers it. The wallet also registers the settler account as a note sender. Without that, the wallet
   * does not find the Vault notes that settlements and credits make, and it sees too low a balance.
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
    await wallet.registerSender(AztecAddress.fromStringUnsafe(config.settlerAccount))
  }

  /** Registers the Vault in this PXE with its secret key, so the PXE reads its notes and makes its nullifiers. */
  async register(handle: VaultHandle): Promise<Contract> {
    const { wallet, artifact } = this.deps
    await wallet.registerContract(handle.instance, artifact, handle.secrets.secretKey)
    return Contract.at(handle.address, artifact, wallet)
  }

  /** Whether the Vault's constructor ran on this chain. The private constructor leaves only its init nullifier. */
  async isDeployed(handle: VaultHandle): Promise<boolean> {
    const nullifier = await computeSiloedPrivateInitializationNullifier(
      handle.address,
      handle.instance.initializationHash,
    )
    const leaves = await this.deps.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      [nullifier],
    )
    return leaves.some((leaf) => leaf?.data !== undefined)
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

  /** Deploys the Vault. The constructor is private, so there is no class or instance publication. */
  async deploy(handle: VaultHandle): Promise<void> {
    const { wallet, artifact, account } = this.deps
    await this.register(handle)
    const { publicKeys } = handle.instance
    const sendOptions = await this.getSendOptions(account.getAddress())
    await Contract.deploy(wallet, artifact, [constructorArg(handle.params)], "constructor", {
      publicKeys,
      salt: handle.secrets.salt,
      universalDeploy: true,
    } as never).send({
      ...sendOptions,
      additionalScopes: [handle.address],
      skipClassPublication: true,
      skipInstancePublication: true,
    } as never)
  }

  /** Records the card in the Vault. The Settler checks this note before it registers the Vault. */
  async addCard(
    handle: VaultHandle,
    card: { cardId: string; cardSalt: Fr; accountId: Fr },
    o?: VaultSendOptions,
  ) {
    const commitment = await cardCommitmentOf({
      provider: "rain",
      cardId: card.cardId,
      accountKeyHash: card.accountId,
      salt: card.cardSalt,
    })
    return this.send(
      handle,
      (vault) => vault.methods.add_card!(commitment, handle.secrets.ownerSecret),
      o,
      false,
    )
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
      false,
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
      false,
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
    /** False for a call that moves no token (`add_card`, `set_caps`, `request_exit`): it needs no TEE signature. */
    movesToken = true,
  ): Promise<{ txHash: string }> {
    const { wallet, account } = this.deps
    const vault = await this.register(handle)
    const user = account.getAddress()
    if (!movesToken) {
      const sendOptions = await this.getSendOptions(user, options)
      const plain = this.sendAndWait(
        async () => ({ interaction: call(vault) }),
        (result) => result,
        {
          ...options,
          sendOptions: { ...sendOptions, additionalScopes: [handle.address] },
          silent: true,
        },
      )
      const { txHash } = await plain.txPromise
      return { txHash }
    }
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
