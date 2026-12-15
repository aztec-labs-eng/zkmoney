import { Contract } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ObsidionWallet } from "@obsidion/sdk"
import { WalletError } from "@obsidion/core/errors"
import { VAULT_SCAN_LIMIT } from "./constants.js"
import type { PublicPoint } from "./cardAuth.js"
import { deriveVaultSecrets, type VaultSecrets } from "./vaultKeys.js"
import type { CardCosign, WithdrawCosign } from "./types.js"

/** The program values a Vault is built with. The app checks them against the published program. */
export interface CardProgram {
  token: AztecAddress
  /** The Batcher: the one account a Vault pays to. */
  settlement: AztecAddress
  signerRegistry: AztecAddress
  cosigner: PublicPoint
  /**
   * The Card System's accounts that send into a Vault: the Vault Manager's. The PXE finds notes
   * that an account made through the tags of its registered senders, so each is registered here.
   */
  senders?: AztecAddress[]
  defaultCaps: { perTxn: bigint; perDay: bigint }
}

/** The compiled Vault JSON: loaded on demand, so the card code stays out of the main bundle. */
export type VaultArtifactSource = () => Promise<unknown>

/** Sends a payload as the user, fee-sponsored, and resolves once the chain includes it. */
export interface VaultTxRunner {
  run(payload: ExecutionPayload, label: VaultTxLabel): Promise<{ txHash: string }>
}
export type VaultTxLabel =
  | "deploy"
  | "addCard"
  | "setCaps"
  | "withdraw"
  | "requestExit"
  | "completeExit"
  | "changeController"

export interface FoundVault {
  index: number
  address: AztecAddress
  instance: ContractInstanceWithAddress
}

export interface VaultClientDeps {
  wallet: Pick<ObsidionWallet, "registerContract" | "registerSender" | "node">
  msk: Fr
  /** The user's L2 address: the controller of a new Vault. */
  controller: AztecAddress
  program: CardProgram
  artifact: VaultArtifactSource
  runner: VaultTxRunner
  /**
   * The authwit nonce of each controller call. A call that another contract sends, such as the
   * sponsor FPC, needs a fresh nonce (the default). A call that the controller sends itself needs 0.
   */
  authwitNonce?: () => Fr
}

const asU128 = (n: bigint) => n

/**
 * The user's side of the Vault contract: derives each Vault from the account secret, deploys it,
 * registers its keys in the PXE, and builds the controller calls. It sends none of them itself:
 * the wallet's runner does, because it owns the passkey, the sponsor and the prover queue.
 */
export class VaultClient {
  private loaded?: Promise<ContractArtifact>

  constructor(private readonly deps: VaultClientDeps) {}

  private artifact(): Promise<ContractArtifact> {
    return (this.loaded ??= this.deps.artifact().then(
      (json) => loadContractArtifact(json as Parameters<typeof loadContractArtifact>[0]),
      (cause: unknown) => {
        this.loaded = undefined
        throw new WalletError("card.artifactMissing", undefined, { cause })
      },
    ))
  }

  private nonce(): Fr {
    return this.deps.authwitNonce?.() ?? Fr.random()
  }

  secrets(index: number): Promise<VaultSecrets> {
    return deriveVaultSecrets(this.deps.msk, index)
  }

  /** The constructor arguments, in the order of `impl-notes/api.md` §3. */
  private async ctorArgs(secrets: VaultSecrets, controller: AztecAddress) {
    const { program } = this.deps
    return [
      program.token,
      program.settlement,
      program.signerRegistry,
      Fr.fromHexString(program.cosigner.x),
      Fr.fromHexString(program.cosigner.y),
      controller,
      Fr.fromHexString(secrets.recovery.pub.x),
      Fr.fromHexString(secrets.recovery.pub.y),
      asU128(program.defaultCaps.perTxn),
      asU128(program.defaultCaps.perDay),
    ]
  }

  /** The Vault instance at `index`, with `controller` as its controller. A pure computation. */
  async instanceAt(
    index: number,
    controller: AztecAddress = this.deps.controller,
  ): Promise<ContractInstanceWithAddress> {
    const [artifact, secrets] = await Promise.all([this.artifact(), this.secrets(index)])
    return getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: await this.ctorArgs(secrets, controller),
      salt: secrets.salt,
      publicKeys: secrets.keys.publicKeys,
    })
  }

  /**
   * Finds the Vaults of this account on a new device: computes the address at each index for each
   * candidate controller, and keeps those the node knows. Candidates are the current address and
   * the account's earlier ones, because adding a passkey changes the address a Vault was built with.
   * Scans from index 0 and stops at the first index where no candidate exists.
   */
  async findVaults(
    candidates: readonly AztecAddress[] = [this.deps.controller],
    limit = VAULT_SCAN_LIMIT,
  ): Promise<FoundVault[]> {
    const found: FoundVault[] = []
    for (let index = 0; index < limit; index++) {
      let hit: FoundVault | undefined
      for (const controller of candidates) {
        const instance = await this.instanceAt(index, controller)
        const onChain = await this.deps.wallet.node.getContract(instance.address)
        if (onChain) {
          hit = { index, address: instance.address, instance }
          break
        }
      }
      if (!hit) break
      found.push(hit)
    }
    return found
  }

  /** The next index to deploy at: one past the last Vault found. */
  async nextIndex(candidates?: readonly AztecAddress[]): Promise<number> {
    const found = await this.findVaults(candidates)
    return (found.at(-1)?.index ?? -1) + 1
  }

  /**
   * Registers the Vault in this device's PXE with its secret, so the PXE finds and opens the
   * Vault's notes. Safe to repeat.
   */
  async register(index: number): Promise<{ instance: ContractInstanceWithAddress }> {
    const [artifact, secrets, instance] = await Promise.all([
      this.artifact(),
      this.secrets(index),
      this.instanceAt(index),
    ])
    await this.deps.wallet.registerContract(instance, artifact, secrets.secret)
    for (const sender of this.deps.program.senders ?? []) {
      await this.deps.wallet.registerSender(sender)
    }
    return { instance }
  }

  private async contract(index: number): Promise<Contract> {
    const { instance } = await this.register(index)
    return Contract.at(instance.address, await this.artifact(), this.deps.wallet as never)
  }

  /** The deploy payload: a universal deploy, so the address needs only the account secret. */
  async deployPayload(index: number): Promise<ExecutionPayload> {
    const [artifact, secrets] = await Promise.all([this.artifact(), this.secrets(index)])
    const deploy = Contract.deploy(
      this.deps.wallet as never,
      artifact,
      await this.ctorArgs(secrets, this.deps.controller),
      undefined,
      { salt: secrets.salt, publicKeys: secrets.keys.publicKeys, universalDeploy: true },
    )
    return deploy.request()
  }

  /** Registers the Vault's keys at `index`, then deploys the Vault with them. */
  async deploy(index: number): Promise<{ address: AztecAddress; txHash: string }> {
    const instance = await this.instanceAt(index)
    // The private constructor writes notes that the Vault owns, so the PXE needs the Vault's keys first.
    await this.register(index)
    const { txHash } = await this.deps.runner.run(await this.deployPayload(index), "deploy")
    return { address: instance.address, txHash }
  }

  private async call(
    index: number,
    label: VaultTxLabel,
    build: (c: Contract) => { request(): Promise<ExecutionPayload> },
  ) {
    const payload = await build(await this.contract(index)).request()
    return this.deps.runner.run(payload, label)
  }

  /** Adds the card. A co-signature from the Card System makes it apply at once. */
  addCard(index: number, cosign: CardCosign | undefined) {
    const sig = cosign ? sigBytes(cosign.sig) : new Array<number>(64).fill(0)
    return this.call(index, "addCard", (c) =>
      c.methods.add_card!(
        this.deps.controller,
        Fr.fromHexString(cosign?.cardKey ?? "0x0"),
        Fr.fromHexString(cosign?.nonce ?? "0x0"),
        BigInt(cosign?.expiry ?? 0),
        sig,
        cosign !== undefined,
        this.nonce(),
      ),
    )
  }

  /** A caps change applies after `USER_CHANGE_DELAY`. */
  setCaps(index: number, perTxn: bigint, perDay: bigint) {
    return this.call(index, "setCaps", (c) =>
      c.methods.set_caps!(this.deps.controller, perTxn, perDay, this.nonce()),
    )
  }

  /** The fast withdrawal: the Card System co-signs the amount, the user's transaction moves it. */
  withdraw(index: number, cosign: WithdrawCosign) {
    return this.call(index, "withdraw", (c) =>
      c.methods.withdraw!(
        this.deps.controller,
        BigInt(cosign.amount),
        Fr.fromHexString(cosign.nonce),
        BigInt(cosign.expiry),
        sigBytes(cosign.sig),
        this.nonce(),
      ),
    )
  }

  /** The independent withdrawal's first step. It locks the card until `complete_exit`. */
  requestExit(index: number, amount: bigint) {
    return this.call(index, "requestExit", (c) =>
      c.methods.request_exit!(this.deps.controller, amount, this.nonce()),
    )
  }

  /** The independent withdrawal's second step, allowed `EXIT_DELAY` after the request. */
  completeExit(index: number, payHint: bigint) {
    return this.call(index, "completeExit", (c) =>
      c.methods.complete_exit!(this.deps.controller, payHint, this.nonce()),
    )
  }

  /** The Vault's own view of itself, read in the PXE with no Card System. */
  async state(index: number): Promise<unknown> {
    const c = await this.contract(index)
    return c.methods.get_state!().simulate({ from: this.deps.controller })
  }
}

function sigBytes(hex: string): number[] {
  const h = hex.replace(/^0x/, "")
  if (h.length !== 128) throw new WalletError("card.refused", "cosignature length")
  return Array.from({ length: 64 }, (_, i) => parseInt(h.slice(2 * i, 2 * i + 2), 16))
}

export type { AztecNode }
