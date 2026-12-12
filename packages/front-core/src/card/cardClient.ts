/**
 * The card client: what one signed-in account does with its card Vault and the Card System services. It owns the
 * session token and ties the sdk's Vault transactions to the services' co-signatures. The screens and a Node script
 * call the same methods, so an end-to-end run goes through the wallet's own code.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  applicationHash,
  applicationMessage,
  k1PublicKeyUncompressedHex,
  k1SignatureCompactHex,
  packVaultKeys,
  sessionMessage,
  signK1,
  vaultInstanceField,
  type CardVault,
  type CardVaultService,
  type CardVaultState,
  type CoSignature,
  type K1PublicKey,
  type K1Signature,
  type WithdrawCoSignature,
} from "@obsidion/sdk"
import { CardApiClient, CosignerClient } from "./cardClients"
import {
  decryptCardDetails,
  encryptToServiceKey,
  makeCardDetailsRequest,
  type CardDetails,
} from "./cardDetailsCrypto"
import { CardServiceError } from "./cardHttp"
import type {
  Applicant,
  ApplicationView,
  CardCoSignature,
  CardView,
  HistoryResponse,
  LockResult,
  VaultRegistration,
  VaultView,
  WireSignature,
  WithdrawalQuote,
} from "./cardTypes"

/** The identity step as an interface (UFR 1): the zkPassport verifier fills it with a proof. */
export interface KycStep {
  /** Runs the step (the QR scan and the proof) and returns the proof the application carries. */
  collect(): Promise<{ kycProof: unknown }>
}

export interface CardClientConfig {
  apiUrl: string
  cosignerUrl: string
  /** The Vault Manager's RSA-OAEP public key (PEM or SPKI base64): the session carries the privacy keys encrypted to it. */
  vaultManagerKey: string
  fetch?: typeof fetch
}

export interface CardClientDeps {
  config: CardClientConfig
  /** The wallet's master secret. It never leaves this object. */
  msk: Fr
  /** The account that controls the Vaults. */
  account: AztecAddress
  vaults: CardVaultService
  /** Unix seconds. */
  now(): number
  kyc: KycStep
}

/** How long a `claim` stays valid, in seconds. */
const CLAIM_TTL = 1800

const dec = (v: bigint) => v.toString()

/** A 65-byte uncompressed public key (hex, with or without `0x`) as the limbs a Vault takes. */
export function parsePublicKey(hex: string): K1PublicKey {
  const body = hex.replace(/^0x/, "")
  if (body.length !== 130 || !body.startsWith("04")) {
    throw new CardServiceError(0, "bad_key", "A service key must be 65 bytes, uncompressed")
  }
  const limb = (i: number) => BigInt(`0x${body.slice(2 + i * 32, 2 + (i + 1) * 32)}`)
  return { x: [limb(0), limb(1)], y: [limb(2), limb(3)] }
}

const parseSignature = (s: WireSignature): K1Signature => ({
  r_hi: BigInt(s.r_hi),
  r_lo: BigInt(s.r_lo),
  s_hi: BigInt(s.s_hi),
  s_lo: BigInt(s.s_lo),
})

/** Two addresses as hex strings are the same address. */
const sameAddress = (a: string, b: string) => BigInt(a) === BigInt(b)

export class CardClient {
  private token: string | undefined
  private cosignerKey: K1PublicKey | undefined
  private readonly api: CardApiClient
  private readonly cosigner: CosignerClient

  constructor(private readonly deps: CardClientDeps) {
    const http = {
      token: () => this.token,
      fetch: deps.config.fetch,
    }
    this.api = new CardApiClient({ ...http, baseUrl: deps.config.apiUrl })
    this.cosigner = new CosignerClient({ ...http, baseUrl: deps.config.cosignerUrl })
  }

  get hasSession(): boolean {
    return this.token !== undefined
  }

  // ---- the Vault: discovery, deploy, claim, funding (UFR 6, 21; SFR 23) ----

  /** Finds this account's Vaults on chain by index. A new device with the master secret gets the same list. */
  discover(): Promise<CardVault[]> {
    return this.deps.vaults.discover(this.deps.msk)
  }

  /**
   * Derives and deploys the Vault at `index`, then claims it: the recovery key signs the account as the first
   * controller. Two transactions. A crash between them leaves a Vault that `openSession` claims.
   */
  async createVault(
    index: number,
  ): Promise<{ vault: CardVault; txHash: string; claimTxHash: string }> {
    const vault = await this.deps.vaults.derive(this.deps.msk, index)
    const { txHash } = await this.deps.vaults.deploy(vault)
    const claim = await this.deps.vaults.claim(vault, this.claimExpiry())
    return { vault, txHash, claimTxHash: claim.txHash }
  }

  /** Moves `amount` token base units from the account to the Vault: one token transfer. */
  fund(vault: CardVault, amount: bigint) {
    return this.deps.vaults.deposit(vault, amount)
  }

  vaultState(vault: CardVault): Promise<CardVaultState> {
    return this.deps.vaults.state(vault)
  }

  private claimExpiry(): bigint {
    return BigInt(this.deps.now() + CLAIM_TTL)
  }

  // ---- the session (UFR 1, SFR 1) ----

  /**
   * Opens a Card API session with the recovery key and registers the Vault with the Vault Manager in the same
   * request. The registration carries the 128-byte privacy-key blob encrypted to the Vault Manager. The Vault secret
   * key does not leave the device. A deployed Vault with no controller is claimed first: the Vault Manager checks
   * the controller on chain.
   */
  async openSession(vault: CardVault): Promise<void> {
    await this.deps.vaults.claimIfNeeded(vault, this.claimExpiry())
    const { challenge } = await this.api.challenge()
    const registration: VaultRegistration = {
      vaultAddress: vault.address.toString(),
      controller: this.deps.account.toString(),
      vaultIndex: vault.index,
      encryptedKeys: await encryptToServiceKey(
        this.deps.config.vaultManagerKey,
        new Uint8Array(await packVaultKeys(vault)),
      ),
      instance: await vaultInstanceField(vault),
    }
    const message = await sessionMessage(challenge, { ...registration })
    const signature = signK1(vault.recovery.secretKey, message)
    const session = await this.api.openSession({
      challenge,
      publicKey: k1PublicKeyUncompressedHex(vault.recovery.publicKey),
      signature: k1SignatureCompactHex(signature),
      vault: registration,
    })
    this.token = session.session
  }

  // ---- apply and issue (UFR 1) ----

  /** Submits the application: the applicant's details, the identity proof and a recovery-key signature. */
  async apply(vault: CardVault, applicant: Applicant): Promise<ApplicationView> {
    const { kycProof } = await this.deps.kyc.collect()
    const hash = applicationHash({ ...applicant })
    const signature = signK1(vault.recovery.secretKey, await applicationMessage(hash))
    return this.api.apply({
      application: applicant,
      signature: k1SignatureCompactHex(signature),
      kycProof,
      acceptedTerms: true,
    })
  }

  application() {
    return this.api.application()
  }

  /** Asks for the card of an approved application, then puts it on the Vault with a co-signed `add_card`. */
  async issueAndAddCard(vault: CardVault): Promise<CardView> {
    const card = await this.api.issueCard()
    await this.addCard(vault, card)
    return card
  }

  private async coSignature(w: CardCoSignature): Promise<CoSignature> {
    this.cosignerKey ??= parsePublicKey((await this.cosigner.key()).publicKey)
    return {
      publicKey: this.cosignerKey,
      signature: parseSignature(w.signature),
      at: BigInt(w.at),
      expiry: BigInt(w.expiry),
    }
  }

  /** The Co-signer checks that the card is the user's, signs, and the wallet sends `add_card` (SFR 9). */
  async addCard(vault: CardVault, card: CardView): Promise<{ txHash: string }> {
    const cosig = await this.cosigner.addCard({
      vault: vault.address.toString(),
      cardId: card.cardId,
    })
    return this.deps.vaults.addCard(
      vault,
      Fr.fromHexString(card.cardHash),
      await this.coSignature(cosig),
    )
  }

  // ---- the card (UFR 4-5, 7, 12, 14) ----

  cards() {
    return this.api.cards()
  }

  lock(cardId: string): Promise<LockResult> {
    return this.api.lock(cardId)
  }

  unlock(cardId: string): Promise<LockResult> {
    return this.api.unlock(cardId)
  }

  /** Replaces a card: the service issues the new one, then one transaction ends the old and adds the new. */
  async replace(vault: CardVault, old: CardView): Promise<CardView> {
    const { newCard } = await this.api.replace(old.cardId)
    const vaultId = vault.address.toString()
    const [end, add] = await Promise.all([
      this.cosigner.endCard({ vault: vaultId, cardId: old.cardId }),
      this.cosigner.addCard({ vault: vaultId, cardId: newCard.cardId }),
    ])
    await this.deps.vaults.replaceCard(
      vault,
      Fr.fromHexString(old.cardHash),
      Fr.fromHexString(newCard.cardHash),
      { end: await this.coSignature(end), add: await this.coSignature(add) },
    )
    return newCard
  }

  /**
   * Shows the card number and CVC. The AES key is made here and the answer decrypted here: the Card API sees
   * neither the key nor the plaintext.
   */
  async revealDetails(cardId: string): Promise<CardDetails> {
    const { publicKey } = await this.api.detailsKey()
    const { encryptedKey, key } = await makeCardDetailsRequest(publicKey)
    const response = await this.api.details(cardId, { encryptedSessionKey: encryptedKey })
    return decryptCardDetails(response, key)
  }

  history(): Promise<HistoryResponse> {
    return this.api.history()
  }

  balances(): Promise<VaultView> {
    return this.api.vault()
  }

  // ---- caps, withdrawals, repayment (UFR 13, 15-16, 19-20) ----

  /** The caps apply after the user change delay, so the screen shows them as pending until the Card System applies them. */
  setCaps(vault: CardVault, caps: { txn: bigint; day: bigint }) {
    return this.deps.vaults.setCaps(vault, caps)
  }

  /**
   * The fast withdrawal: the Co-signer reserves the funds and signs, then the wallet sends `withdraw`. The quote must
   * name this account as the controller and this amount: otherwise the Vault would refuse it, or pay another sum.
   */
  async withdraw(vault: CardVault, amount: bigint): Promise<{ txHash: string }> {
    const quote: WithdrawalQuote = await this.cosigner.withdrawal({
      vault: vault.address.toString(),
      amount: dec(amount),
    })
    if (
      !sameAddress(quote.controller, this.deps.account.toString()) ||
      BigInt(quote.amount) !== amount
    ) {
      throw new CardServiceError(
        0,
        "bad_quote",
        "The Co-signer quote is for another controller or amount",
      )
    }
    const cosig: WithdrawCoSignature = {
      publicKey: (this.cosignerKey ??= parsePublicKey((await this.cosigner.key()).publicKey)),
      signature: parseSignature(quote.signature),
      at: 0n,
      expiry: BigInt(quote.expiry),
      nonce: Fr.fromHexString(quote.nonce),
    }
    return this.deps.vaults.withdraw(vault, amount, cosig)
  }

  /** The independent withdrawal needs no service: request, wait the delay, complete. */
  requestExit(vault: CardVault, amount: bigint) {
    return this.deps.vaults.requestExit(vault, amount)
  }

  completeExit(vault: CardVault, amount: bigint) {
    return this.deps.vaults.completeExit(vault, amount)
  }

  repay(vault: CardVault, txnHash: Fr, amount: bigint) {
    return this.deps.vaults.repay(vault, txnHash, amount)
  }

  // ---- recovery (UFR 21-22) ----

  /** After a passkey change: the old account (or the recovery key) hands the Vault to the new account. */
  changeController(
    vault: CardVault,
    newController: AztecAddress,
    opts: { byRecovery: boolean; expiry?: bigint },
  ) {
    if (opts.byRecovery) {
      const expiry = opts.expiry ?? BigInt(this.deps.now() + 300)
      return this.deps.vaults.setControllerByRecovery(vault, newController, expiry)
    }
    return this.deps.vaults.setController(vault, newController)
  }
}
