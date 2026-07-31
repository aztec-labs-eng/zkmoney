import {
  CompleteAddress,
  ContractInstanceWithAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import {
  computeAddressSecret,
  deriveKeys,
  deriveMasterIncomingViewingSecretKey,
} from "@aztec/stdlib/keys"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import {
  ContractService,
  ContractName,
  AccountArtifactDriftError,
  DEFAULT_CONTRACTS,
  EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID,
} from "@obsidion/contracts"
import type {
  ClaimantMetadata,
  ClaimantMetadataResolver,
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

export const DEFAULT_ACCOUNT_SALT = new Fr(1n)

/**
 * Fail loud if the bundled production account artifact's class id has drifted
 * from the pinned value. Account addresses are derived from the class id, so a
 * build whose account bytecode differs from the canonical pinned version derives
 * a different address than accounts were created at, silently stranding funds.
 * Only the production `obsidionAccountAlpha` is pinned; the test/simulated
 * variants legitimately have their own class ids and are skipped. The CI drift
 * sentinel enforces this at build time; this is the runtime net.
 */
export async function assertAccountArtifactPinned(
  artifact: ContractArtifact,
  contractName: ContractName,
): Promise<void> {
  if (contractName !== DEFAULT_CONTRACTS.obsidionAccountAlpha) return
  const classId = (await getContractClassFromArtifact(artifact)).id.toString()
  if (classId !== EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID) {
    throw new AccountArtifactDriftError(
      `Bundled obsidionAccountAlpha class id ${classId} does not match the pinned ` +
        `${EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID}. This build's account bytecode differs from the ` +
        `canonical version accounts were created with; deriving an address from it would strand funds. ` +
        `Install the matching wallet version.`,
    )
  }
}

export interface AlphaContractManagerOptions {
  artifact: ContractArtifact
  contractName: ContractName
}

/**
 * Contract manager for ObsidionAccountAlpha.
 * Accepts an injected ContractArtifact and contractName, enabling the same
 * class to serve both production (WebAuthn) and test (K256) variants.
 * Uses ContractService for PXE registration.
 */
export class ObsidionAccountContractManager {
  private contractService: ContractService = ContractService.getInstance()
  private contractRegistration: Promise<void> | null = null
  private instance: ContractInstanceWithAddress | null = null
  private completeAddress: CompleteAddress | null = null
  private readonly secretKey: Fr
  private readonly artifact: ContractArtifact
  private readonly contractName: ContractName

  public static async create(
    secretKey: Fr,
    options: AlphaContractManagerOptions,
    register: boolean = false,
  ) {
    const manager = new ObsidionAccountContractManager(secretKey, options)
    // Fail loud on account-bytecode drift before deriving an address from it.
    await assertAccountArtifactPinned(manager.artifact, manager.contractName)
    await manager.getContractInstance()

    if (register) {
      // Do NOT swallow: a drift (stored address != derived) must surface as
      // AccountArtifactDriftError via ensureContractRegistered so the boot path
      // routes to recovery instead of presenting a silently-broken account.
      manager.contractRegistration = manager.registerAccount()
    }

    return manager
  }

  public static async createFromCompleteAddress(
    secretKey: Fr,
    completeAddress: CompleteAddress,
    options: AlphaContractManagerOptions,
    register: boolean = false,
  ) {
    const manager = new ObsidionAccountContractManager(secretKey, options)
    manager.completeAddress = completeAddress
    // Fail loud on account-bytecode drift before deriving an address from it.
    await assertAccountArtifactPinned(manager.artifact, manager.contractName)

    const contractClass = await getContractClassFromArtifact(manager.artifact)

    manager.instance = {
      version: 2,
      salt: DEFAULT_ACCOUNT_SALT,
      deployer: AztecAddress.ZERO,
      currentContractClassId: contractClass.id,
      originalContractClassId: contractClass.id,
      initializationHash: Fr.ZERO,
      // v5 folds immutables into address derivation; accounts carry none.
      immutablesHash: Fr.ZERO,
      publicKeys: completeAddress.publicKeys,
      address: completeAddress.address,
    }

    if (register) {
      // Do NOT swallow (see create()): drift must surface via ensureContractRegistered.
      manager.contractRegistration = manager.registerAccount()
    }

    return manager
  }

  private constructor(secretKey: Fr, options: AlphaContractManagerOptions) {
    this.secretKey = secretKey
    this.artifact = options.artifact
    this.contractName = options.contractName
  }

  get address(): AztecAddress {
    if (!this.instance) {
      throw new Error("Instance not yet computed. Call getContractInstance() first.")
    }
    return this.instance.address
  }

  getContractArtifact(): ContractArtifact {
    return this.artifact
  }

  async getContractInstance(): Promise<ContractInstanceWithAddress> {
    if (this.instance) return this.instance

    this.instance = await getContractInstanceFromInstantiationParams(this.artifact, {
      salt: DEFAULT_ACCOUNT_SALT,
      publicKeys: (await deriveKeys(this.secretKey)).publicKeys,
    })
    return this.instance
  }

  async getCompleteAddress(): Promise<CompleteAddress> {
    if (this.completeAddress) return this.completeAddress

    const instance = await this.getContractInstance()
    this.completeAddress = await CompleteAddress.fromSecretKeyAndInstance(this.secretKey, instance)
    return this.completeAddress
  }

  public async ensureContractRegistered(): Promise<void> {
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }

  public async getEncryptionSecret() {
    return computeAddressSecret(
      await (await this.getCompleteAddress()).getPreaddress(),
      deriveMasterIncomingViewingSecretKey(this.secretKey),
    )
  }

  /**
   * Raw master tagging public key point. v5 `PublicKeys` carries only the
   * domain-separated hash, so consumers that need the point (tag attestation,
   * app-attest enrollment) re-derive it from the account secret here.
   */
  public async getMasterTaggingPublicKey() {
    return (await deriveKeys(this.secretKey)).masterTaggingPublicKey
  }

  private async registerAccount(): Promise<void> {
    const instance = await this.getContractInstance()
    await this.contractService.registerUserAccount(instance, this.secretKey, this.contractName)
  }

  /**
   * Build a {@link SpendMetadataResolver} bound to THIS account.
   *
   * The TEE signer's spend validation needs the owner's `ownerAddressPreimage`
   * (CompleteAddress) plus the `masterNullifierHidingKey` for each nullified
   * note. Oxide's upstream `buildSpendMetadata` helper hardcodes
   * `SchnorrAccountContract`, so it can't compute the right preimage for an
   * obsidion-account owner — the contract instance (and hence address) would
   * be derived from the wrong artifact.
   *
   * This helper closes over the account's `secretKey` privately. Callers
   * (TokenService.sendToken / TokenService.exitToL1Private) receive the
   * resolver closure but never the underlying secret. The closure asserts
   * that each nullified note's `owner` equals this account's deployed
   * address — guards against accidentally wiring the wrong account.
   */
  public async makeSpendMetadataResolver(): Promise<SpendMetadataResolver> {
    const completeAddress = await this.getCompleteAddress()
    const keys = await deriveKeys(this.secretKey)
    const ownerAddress = completeAddress.address
    return async (nullified): Promise<SpendMetadata> => {
      if (!nullified.owner.equals(ownerAddress)) {
        throw new Error(
          `[ObsidionAccountContractManager.makeSpendMetadataResolver] Owner mismatch: nullified note owner ${nullified.owner} != account address ${ownerAddress}`,
        )
      }
      return {
        creationTxHash: nullified.creationTxHash,
        ownerAddressPreimage: completeAddress,
        masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
        masterTaggingSecretKey: keys.masterTaggingSecretKey,
      }
    }
  }

  /**
   * Resolves a lazy deposit claim's recipient into the claimant metadata the
   * TEE needs to key the deposit-message nullifier. Same guard shape as
   * {@link makeSpendMetadataResolver}: the closure asserts the claim's
   * recipient is this account.
   */
  public async makeClaimantMetadataResolver(): Promise<ClaimantMetadataResolver> {
    const completeAddress = await this.getCompleteAddress()
    const keys = await deriveKeys(this.secretKey)
    const ownerAddress = completeAddress.address
    return async (recipient): Promise<ClaimantMetadata> => {
      if (!recipient.equals(ownerAddress)) {
        throw new Error(
          `[ObsidionAccountContractManager.makeClaimantMetadataResolver] Recipient mismatch: deposit claim recipient ${recipient} != account address ${ownerAddress}`,
        )
      }
      return {
        ownerAddressPreimage: completeAddress,
        masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
      }
    }
  }
}
