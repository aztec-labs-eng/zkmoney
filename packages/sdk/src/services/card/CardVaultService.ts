/**
 * The cardholder's side of the signerless card Vault (zkmoney-card `contracts/vault`, `contracts/pocket`).
 *
 * The Vault and its Pocket are contracts with keys of their own, like a paylink escrow. The wallet derives their
 * secrets from the account secret, registers them in the PXE, and sends each Vault call as a ClaimFPC-sponsored,
 * TEE-attested batch. The Vault's user functions prove the owner secret, not `msg_sender`, so the FPC can dispatch
 * them and no account intent is needed for the Vault call itself.
 *
 * Deposits are plain sponsored token transfers to the Vault address (`TokenService.sendTokenSponsored`).
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  CompleteAddress,
  type ContractInstanceWithAddress,
  computePartialAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import { registerContractInPXE } from "@obsidion/contracts"
import {
  type ClaimSponsorContext,
  authorizeSponsoredBatch,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { buildOperationCall } from "../paylink/claim/paylinkClaimSubmit.js"
import { buildSponsoredTeeOperation } from "../tee/sponsoredTeeOperation.js"
import type { TokenService } from "../token/TokenService.js"
import type { ContractService } from "@obsidion/contracts"

/** The Card System deployment that every Vault names (zkmoney-card user API `GET /v1/config`). */
export type CardDeployment = {
  token: AztecAddress
  batcher: AztecAddress
  registry: AztecAddress
  settler: AztecAddress
}

/** The secrets of one Vault and its Pocket (wallet-features `cardKeys.ts` derives them). */
export type CardVaultSecrets = {
  vaultSecretKey: Fr
  vaultSalt: Fr
  ownerSecret: Fr
  ownerHash: Fr
  pocketSecretKey: Fr
  pocketSalt: Fr
}

/** The class IDs that this wallet accepts for an artifact that the Card System serves. */
export type CardClasses = { vault: Fr; pocket: Fr; registry: Fr }

export type CardArtifacts = {
  vault: ContractArtifact
  pocket: ContractArtifact
  registry: ContractArtifact
}

/** The token's transfer meta: the token reads none of it. */
const NO_META = Array.from({ length: 7 }, () => Fr.ZERO)

export class CardVaultService {
  constructor(
    private readonly wallet: ObsidionWallet,
    private readonly contractService: ContractService,
    private readonly tokenService: TokenService,
    private readonly teeSigner: RegisteredTeeSigner,
  ) {}

  /** Refuses an artifact whose class is not the pinned one: the Card System cannot swap the Vault's code. */
  static async checkArtifacts(artifacts: CardArtifacts, classes: CardClasses): Promise<void> {
    for (const name of ["vault", "pocket", "registry"] as const) {
      const { id } = await getContractClassFromArtifact(artifacts[name])
      if (!id.equals(classes[name])) {
        throw new Error(
          `The ${name} artifact has class ${id.toString()}, not the pinned ${classes[
            name
          ].toString()}.`,
        )
      }
    }
  }

  /** The Vault and Pocket instances, from the secrets and the deployment alone (a new device finds the same). */
  async instances(secrets: CardVaultSecrets, deployment: CardDeployment, artifacts: CardArtifacts) {
    const vaultKeys = await deriveKeys(secrets.vaultSecretKey)
    const vault = await getContractInstanceFromInstantiationParams(artifacts.vault, {
      constructorArgs: [
        secrets.ownerHash,
        deployment.token,
        deployment.batcher,
        deployment.registry,
      ],
      salt: secrets.vaultSalt,
      publicKeys: vaultKeys.publicKeys,
    })
    const pocketKeys = await deriveKeys(secrets.pocketSecretKey)
    const pocket = await getContractInstanceFromInstantiationParams(artifacts.pocket, {
      constructorArgs: [vault.address, deployment.token, deployment.batcher],
      salt: secrets.pocketSalt,
      publicKeys: pocketKeys.publicKeys,
    })
    return { vault, pocket }
  }

  /**
   * Registers the Vault and the Pocket with their keys, the registry (the Vault reads it in private), and the
   * settler as a note sender: a settle's change note for the Vault is tagged by the settler.
   */
  async register(
    secrets: CardVaultSecrets,
    deployment: CardDeployment,
    artifacts: CardArtifacts,
    registryInstance: ContractInstanceWithAddress,
  ) {
    const { vault, pocket } = await this.instances(secrets, deployment, artifacts)
    await this.registerKeyed(vault, artifacts.vault, secrets.vaultSecretKey)
    await this.registerKeyed(pocket, artifacts.pocket, secrets.pocketSecretKey)
    await registerContractInPXE(this.wallet.pxe, registryInstance, artifacts.registry)
    await this.wallet.registerSender(deployment.settler)
    await this.wallet.registerSender(vault.address)
    return {
      vault,
      pocket,
      vaultContract: Contract.at(vault.address, artifacts.vault, this.wallet),
      pocketContract: Contract.at(pocket.address, artifacts.pocket, this.wallet),
    }
  }

  private async registerKeyed(
    instance: ContractInstanceWithAddress,
    artifact: ContractArtifact,
    secretKey: Fr,
  ) {
    await registerContractInPXE(this.wallet.pxe, instance, artifact)
    const pxe = this.wallet.pxe as unknown as {
      registerAccount(secretKey: Fr, partialAddress: Fr): Promise<CompleteAddress>
    }
    const registered = await pxe.registerAccount(secretKey, await computePartialAddress(instance))
    if (!registered.address.equals(instance.address)) {
      throw new Error(
        `The card keys give ${registered.address.toString()}, not ${instance.address.toString()}.`,
      )
    }
  }

  /** The TEE needs the spend data of each Vault-owned note that a call spends. */
  private async resolverFor(
    account: ObsidionAccount,
    owned: { instance: ContractInstanceWithAddress; secretKey: Fr }[],
  ): Promise<SpendMetadataResolver> {
    const own = await account.makeSpendMetadataResolver()
    const byOwner = new Map<string, { preimage: CompleteAddress; nhk: Fr }>()
    for (const o of owned) {
      const keys = await deriveKeys(o.secretKey)
      byOwner.set(o.instance.address.toString(), {
        preimage: await CompleteAddress.fromPublicKeysAndPartialAddress(
          o.instance.publicKeys,
          await computePartialAddress(o.instance),
        ),
        nhk: keys.masterNullifierHidingSecretKey as unknown as Fr,
      })
    }
    return async (nullified) => {
      const entry = byOwner.get(nullified.owner.toString())
      if (entry === undefined) return own(nullified)
      return {
        ownerAddressPreimage: entry.preimage,
        masterNullifierHidingKey: entry.nhk,
        creationTxHash: nullified.creationTxHash,
      } as Awaited<ReturnType<SpendMetadataResolver>>
    }
  }

  /**
   * Sends Vault calls as one sponsored batch. `owned` names each contract whose notes a call spends (the Vault for a
   * withdrawal), so the TEE can sign the spend.
   */
  async send(
    account: ObsidionAccount,
    sponsor: ClaimSponsorContext,
    calls: { interaction: ContractFunctionInteraction; instance: ContractInstanceWithAddress }[],
    owned: { instance: ContractInstanceWithAddress; secretKey: Fr }[],
    kind: string,
  ): Promise<{ txHash: string; blockNumber: number }> {
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)
    // The Vault calls carry no account intent; the signature only authorizes the sponsored batch.
    const authorized = await authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      [],
      { chainId, version },
    )
    const paying = sponsoredAccounts(sponsor, user)
    const scopes = calls.map((c) => c.instance.address)
    const op = await buildSponsoredTeeOperation(
      { wallet: this.wallet, node: this.wallet.node as never },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        ...authorized,
        tokenContract: await this.tokenService.getTokenContract(),
        signer: this.teeSigner,
        operations: calls.map((c) => ({
          kind: "outerCall" as const,
          interaction: c.interaction,
          additionalScopes: [c.instance.address],
        })),
        buildOperationCall,
        resolveSpendMetadata: await this.resolverFor(account, owned),
        resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: await Promise.all(
          calls.map((c) => contractClassWitness(c.instance)),
        ),
        gate: sponsor.subscribe?.gate,
      },
    )
    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      kind,
    } as never)
    const receipt = (sent as { receipt?: TxReceipt }).receipt
    const txHash = receipt?.txHash?.toString()
    if (!txHash) throw new Error(`sponsored ${kind} returned no tx hash`)
    return { txHash, blockNumber: Number(receipt?.blockNumber ?? 0) }
  }

  /** Creates the Vault and its Pocket, sets the Pocket and attaches the first card: one sponsored batch. */
  async createVault(
    account: ObsidionAccount,
    sponsor: ClaimSponsorContext,
    secrets: CardVaultSecrets,
    deployment: CardDeployment,
    artifacts: CardArtifacts,
    registryInstance: ContractInstanceWithAddress,
    cardHash: Fr,
  ) {
    const r = await this.register(secrets, deployment, artifacts, registryInstance)
    const vaultInit = r.vaultContract.methods.constructor!(
      secrets.ownerHash,
      deployment.token,
      deployment.batcher,
      deployment.registry,
    )
    const pocketInit = r.pocketContract.methods.constructor!(
      r.vault.address,
      deployment.token,
      deployment.batcher,
    )
    await this.send(
      account,
      sponsor,
      [
        { interaction: vaultInit, instance: r.vault },
        { interaction: pocketInit, instance: r.pocket },
      ],
      [],
      "card-vault-deploy",
    )
    return this.send(
      account,
      sponsor,
      [
        {
          interaction: r.vaultContract.methods.set_pocket!(secrets.ownerSecret, r.pocket.address),
          instance: r.vault,
        },
        {
          interaction: r.vaultContract.methods.add_card!(secrets.ownerSecret, cardHash),
          instance: r.vault,
        },
      ],
      [],
      "card-vault-create",
    )
  }

  /** U-FR 2: one sponsored token transfer from the account to the Vault. */
  deposit(
    vault: AztecAddress,
    amount: string,
    sponsor: ClaimSponsorContext,
    account: ObsidionAccount,
  ) {
    return this.tokenService.sendTokenSponsored(vault, amount, sponsor, { userAccount: account })
  }

  /** A co-signed fast withdrawal to the account (the Card System's cosigner signs first). */
  async fastWithdraw(
    account: ObsidionAccount,
    sponsor: ClaimSponsorContext,
    secrets: CardVaultSecrets,
    deployment: CardDeployment,
    artifacts: CardArtifacts,
    cosign: { amount: bigint; nonce: Fr; expiry: bigint; signature: Fr[] },
  ) {
    const { vault } = await this.instances(secrets, deployment, artifacts)
    const contract = Contract.at(vault.address, artifacts.vault, this.wallet)
    return this.send(
      account,
      sponsor,
      [
        {
          interaction: contract.methods.fast_withdraw!(
            secrets.ownerSecret,
            account.getAddress(),
            cosign.amount,
            cosign.nonce,
            cosign.expiry,
            cosign.signature,
            NO_META,
          ),
          instance: vault,
        },
      ],
      [{ instance: vault, secretKey: secrets.vaultSecretKey }],
      "card-fast-withdraw",
    )
  }

  /** Independent withdrawal, step 1: a direct Vault change; the Card System locks the card when it finds it. */
  async requestExit(
    account: ObsidionAccount,
    sponsor: ClaimSponsorContext,
    secrets: CardVaultSecrets,
    deployment: CardDeployment,
    artifacts: CardArtifacts,
    amount: bigint,
  ) {
    const { vault } = await this.instances(secrets, deployment, artifacts)
    const contract = Contract.at(vault.address, artifacts.vault, this.wallet)
    return this.send(
      account,
      sponsor,
      [
        {
          interaction: contract.methods.request_exit!(secrets.ownerSecret, amount),
          instance: vault,
        },
      ],
      [],
      "card-exit-request",
    )
  }

  /** Independent withdrawal, step 2: after `EXIT_DELAY`, with no Card System service. */
  async payoutExit(
    account: ObsidionAccount,
    sponsor: ClaimSponsorContext,
    secrets: CardVaultSecrets,
    deployment: CardDeployment,
    artifacts: CardArtifacts,
    amount: bigint,
  ) {
    const { vault } = await this.instances(secrets, deployment, artifacts)
    const contract = Contract.at(vault.address, artifacts.vault, this.wallet)
    return this.send(
      account,
      sponsor,
      [
        {
          interaction: contract.methods.payout_exit!(
            secrets.ownerSecret,
            account.getAddress(),
            amount,
            NO_META,
          ),
          instance: vault,
        },
      ],
      [{ instance: vault, secretKey: secrets.vaultSecretKey }],
      "card-exit-payout",
    )
  }

  /** Attaches a replacement card to the same Vault. */
  async addCard(
    account: ObsidionAccount,
    sponsor: ClaimSponsorContext,
    secrets: CardVaultSecrets,
    deployment: CardDeployment,
    artifacts: CardArtifacts,
    cardHash: Fr,
  ) {
    const { vault } = await this.instances(secrets, deployment, artifacts)
    const contract = Contract.at(vault.address, artifacts.vault, this.wallet)
    return this.send(
      account,
      sponsor,
      [{ interaction: contract.methods.add_card!(secrets.ownerSecret, cardHash), instance: vault }],
      [],
      "card-add",
    )
  }

  /** The Vault's and Pocket's token balances in raw units (the wallet holds their keys). */
  async balances(vault: AztecAddress, pocket: AztecAddress) {
    const token = await this.tokenService.getTokenContract()
    const read = async (owner: AztecAddress) =>
      (
        await token.methods.balance_of!(owner).simulate({
          from: owner,
          additionalScopes: [owner],
        } as never)
      ).result as bigint
    return { vault: await read(vault), pocket: await read(pocket) }
  }
}

export { AztecAddress }
