// The card client: every wallet-side flow of the Card System, with no React and no browser. The wallet UI and the
// node entry for the e2e run use this one class.
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  CardApi,
  CardApiError,
  type ApplicationInput,
  type ApplicationState,
  type CardRow,
  type CosignatureWire,
  type FetchLike,
  type BindingWire,
  type RegisterBody,
  type Transaction,
  type VaultSummary,
} from "./api.js"
import {
  buildBindBody,
  deriveCardAuthKey,
  type AccountInstance,
  type PasskeySigner,
} from "./auth.js"
import { vaultInstance, vaultKeysOf, type VaultKeys } from "./derive.js"
import { keyFromHex, fromHex, type P256PublicKey } from "./p256.js"
import {
  VaultService,
  type Binding,
  type CardChain,
  type Cosignature,
  type UserVault,
  type VaultView,
} from "./vault.js"
import { loadCardArtifacts } from "./artifacts.js"
import { instanceToWire, keysToWire } from "./wire.js"
import type { MethodOptions } from "@obsidion/sdk"

export type CardClientOptions = {
  chain: CardChain
  /** The Card API base URL, with no trailing slash. */
  baseUrl: string
  /** The co-signer's base URL, when it is not the Card API's. */
  cosignUrl?: string
  /** Signs and sends `x-card-nonce` with each request. On unless it is `false`. */
  requestNonce?: boolean
  /** The account secret: the card auth key and every Vault derive from it. */
  accountSecret: Fr
  /** The real passkey signer (or a software one on a dev account). */
  passkey: PasskeySigner
  fetch?: FetchLike
  now?: () => number
}


function toBinding(wire: BindingWire): Binding {
  return { slot: wire.slot, key: keyFromHex(wire.key), sig: fromHex(wire.sig) }
}

function toCosignature(wire: CosignatureWire): Cosignature {
  return {
    nonce: BigInt(wire.nonce),
    expiry: BigInt(wire.expiry),
    key: keyFromHex(wire.key),
    sig: fromHex(wire.sig),
  }
}

/** A Vault that recovery found, and whether this account controls it. */
export type FoundVault = { vault: UserVault; controllerIsAccount: boolean; view: VaultView }

export class CardClient {
  readonly api: CardApi
  readonly vaults: VaultService
  private readonly accountSecret: Fr

  constructor(private readonly opts: CardClientOptions) {
    this.accountSecret = opts.accountSecret
    this.api = new CardApi({
      baseUrl: opts.baseUrl,
      cosignUrl: opts.cosignUrl,
      requestNonce: opts.requestNonce,
      account: opts.chain.account.getAddress().toString(),
      fetch: opts.fetch,
      now: opts.now,
    })
    this.vaults = new VaultService(opts.chain)
  }

  get accountAddress(): AztecAddress {
    return this.opts.chain.account.getAddress()
  }

  /** Token units per cent of the program. */
  get unitsPerCent(): bigint {
    return this.opts.chain.program.unitsPerCent
  }

  /** The Vault at `index` if it exists on chain, else undefined. Reads the chain only. */
  async existingVault(index: number): Promise<UserVault | undefined> {
    await this.vaults.registerProgram()
    const vault = await this.vaults.openVault(await vaultKeysOf(this.accountSecret, index))
    try {
      await this.vaults.view(vault)
      return vault
    } catch {
      return undefined
    }
  }

  /** Whether the Vault holds the card (the card field of the provider binding) on chain. */
  async cardAdded(vault: UserVault, cardId: string): Promise<boolean> {
    const binding = await this.api.binding(cardId)
    const { cards } = await this.vaults.view(vault)
    return cards.some((c) => c.card === BigInt(binding.card))
  }

  /** The account's instance in the wire form: the Card API checks its preimage against the account address. */
  private async accountInstance(): Promise<AccountInstance> {
    return instanceToWire(await this.opts.chain.account.getContractInstance())
  }

  /**
   * Binds the card auth key to the account (design 6.8): asks for a challenge, derives the key from the account
   * secret and the server salt, signs the bind challenge with the passkey, and sends the account instance.
   */
  async bind(): Promise<void> {
    const challenge = await this.api.challenge()
    const cardAuth = deriveCardAuthKey(this.accountSecret.toBuffer(), challenge.serverSalt)
    const body = await buildBindBody({
      account: this.accountAddress.toString(),
      nonce: challenge.nonce,
      cardAuth,
      instance: await this.accountInstance(),
      passkey: this.opts.passkey,
    })
    await this.api.bind(body)
    this.api.useKey(cardAuth)
  }

  /** Applies for a card. The Card API answers `received` at once. */
  apply(input: ApplicationInput): Promise<{ status: "received"; applicationId: string }> {
    return this.api.apply(input)
  }

  application(): Promise<ApplicationState> {
    return this.api.application()
  }

  /** The next free Vault index, from the cards the Card API lists. */
  async nextVaultIndex(): Promise<number> {
    const cards = await this.api.cards()
    return new Set(cards.map((c) => c.vault)).size
  }

  /** Creates the Vault at `index` and funds it from the user's balance in one transaction. */
  async createAndFundVault(
    index: number,
    amountUnits: bigint,
    options?: MethodOptions,
  ): Promise<UserVault & { txHash: string }> {
    await this.vaults.registerProgram()
    const keys = await vaultKeysOf(this.accountSecret, index)
    return this.vaults.createAndFundVault(keys, amountUnits, options)
  }

  /** Asks the Card System to issue a card for the Vault. It needs an approved application and a landed Vault. */
  issue(vault: UserVault, createTxHash: string): Promise<{ cardId: string; status: string }> {
    return this.api.issue(vault.address.toString(), createTxHash)
  }

  /**
   * Waits until the Card System lists the card as active: adding it needs the provider's binding. The wait polls the
   * wall clock, so a caller in a test world passes its own `sleep`.
   */
  async waitForActiveCard(
    cardId: string,
    opts: { timeoutMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
  ): Promise<CardRow> {
    const { timeoutMs = 90_000, pollMs = 2_000 } = opts
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const stop = Date.now() + timeoutMs
    for (;;) {
      const row = (await this.api.cards()).find((c) => c.cardId === cardId)
      if (row?.status === "active") return row
      if (Date.now() > stop) throw new Error(`The card ${cardId} was not active in ${timeoutMs} ms.`)
      await sleep(pollMs)
    }
  }

  /** Adds the card to the Vault with the card binding and the Card System's co-signature. */
  async addCard(vault: UserVault, cardId: string, options?: MethodOptions): Promise<{ txHash: string }> {
    const binding = await this.api.binding(cardId)
    const cosig = await this.api.cosignAddCard(vault.address.toString(), cardId)
    return this.vaults.addCardCosigned(vault, BigInt(binding.card), toBinding(binding), toCosignature(cosig), options)
  }

  /** The Vault's instance and privacy keys, for the Card System. It never receives the secret key. */
  private async registerBody(vault: UserVault, retainKeys: boolean): Promise<RegisterBody> {
    const artifacts = await loadCardArtifacts()
    const instance = await vaultInstance(this.opts.chain.program, vault.keys, artifacts.vault)
    const keys = await deriveKeys(vault.keys.secretKey)
    return {
      vault: vault.address.toString(),
      instance: instanceToWire(instance),
      privacyKeys: keysToWire(keys),
      retainKeys,
    }
  }

  /** Registers the Vault with the Card System: privacy keys only, never the secret key. */
  async register(vault: UserVault, retainKeys: boolean): Promise<{ registered: true }> {
    return this.api.registerVault(await this.registerBody(vault, retainKeys))
  }

  /** Fast withdrawal to the user's balance: the Card System co-signs, then the user sends. */
  async withdraw(vault: UserVault, amountUnits: bigint, options?: MethodOptions): Promise<{ txHash: string }> {
    const cosig = toCosignature(await this.api.cosignWithdraw(vault.address.toString(), amountUnits))
    return this.vaults.withdraw(vault, amountUnits, cosig, options)
  }

  /** Independent withdrawal, step 1. It makes no Card System call. */
  requestExit(vault: UserVault, amountUnits: bigint, options?: MethodOptions & { index?: number }) {
    return this.vaults.requestExit(vault, amountUnits, options)
  }

  /** Independent withdrawal, step 2, after the exit delay. It makes no Card System call. */
  finishExit(vault: UserVault, amountUnits: bigint, options?: MethodOptions) {
    return this.vaults.finishExit(vault, amountUnits, options)
  }

  /** Closes an open exit that the Vault cannot pay in full, and keeps the rest in the Vault. */
  closeExit(vault: UserVault, options?: MethodOptions) {
    return this.vaults.closeExit(vault, options)
  }

  /** Repays a shortfall: a plain deposit. */
  repay(vault: UserVault, amountUnits: bigint, options?: MethodOptions) {
    return this.vaults.deposit(vault.address, amountUnits, options)
  }

  /** Sets the caps in cents. They stay pending until the user change delay ends. */
  setCaps(vault: UserVault, perTxnCents: bigint, perDayCents: bigint, options?: MethodOptions) {
    return this.vaults.setCaps(vault, perTxnCents, perDayCents, options)
  }

  summary(vault: UserVault): Promise<VaultSummary> {
    return this.api.vault(vault.address.toString())
  }

  transactions(vault: UserVault): Promise<Transaction[]> {
    return this.api.transactions(vault.address.toString())
  }

  cards(): Promise<CardRow[]> {
    return this.api.cards()
  }

  /**
   * Replaces the card: the Card System cancels the old card and issues a new one, then the wallet adds the new card
   * to the Vault with its binding and a co-signature.
   */
  async replaceCard(vault: UserVault, oldCardId: string, options?: MethodOptions) {
    const { cardId } = await this.api.replace(oldCardId)
    const { txHash } = await this.addCard(vault, cardId, options)
    return { cardId, txHash }
  }

  /** The Vault with `address`, found among the first `maxIndex` indexes of this account. Derivation only: no sync. */
  async openVaultAt(address: string, maxIndex = 16): Promise<UserVault | undefined> {
    const artifacts = await loadCardArtifacts()
    for (let index = 0; index < maxIndex; index++) {
      const keys = await vaultKeysOf(this.accountSecret, index)
      const instance = await vaultInstance(this.opts.chain.program, keys, artifacts.vault)
      if (BigInt(address) === instance.address.toBigInt()) return this.vaults.openVault(keys)
    }
    return undefined
  }

  /**
   * Recovery on a new device: derives the Vault addresses from the account secret, from index 0 up, and stops at the
   * first index that has no Vault on chain. The caller then registers each found Vault again.
   */
  async findVaults(maxIndex = 16): Promise<FoundVault[]> {
    await this.vaults.registerProgram()
    const found: FoundVault[] = []
    for (let index = 0; index < maxIndex; index++) {
      const vault = await this.vaults.openVault(await vaultKeysOf(this.accountSecret, index))
      let view: VaultView
      try {
        view = await this.vaults.view(vault)
      } catch {
        break
      }
      found.push({
        vault,
        view,
        controllerIsAccount: BigInt(view.controller.current) === this.accountAddress.toBigInt(),
      })
    }
    return found
  }

  /** Names this account as cardholder of a found Vault, with the Vault's recovery secret. */
  claimWithRecovery(vault: UserVault, options?: MethodOptions) {
    return this.vaults.setCardholder(vault, this.accountAddress, vault.keys.recoverySecret, options)
  }
}

export type { VaultKeys, P256PublicKey }
export { CardApiError }
