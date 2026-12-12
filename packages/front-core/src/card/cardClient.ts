/**
 * The card client: what one signed-in account does with its card Vault and the Card System services. It owns the
 * session token and ties the sdk's Vault transactions to the services' co-signatures. The screens and a Node script
 * call the same methods, so an end-to-end run goes through the wallet's own code.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  PROVIDER_CODE_RAIN,
  applicationMessage,
  cardHash as hashCard,
  k1PublicKeyHex,
  providerIdField,
  sessionMessage,
  signK1,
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
  encryptToServiceKey,
  makeCardDetailsRequest,
  decryptCardDetails,
  type CardDetails,
} from "./cardDetailsCrypto"
import { CardServiceError } from "./cardHttp"
import type {
  ApplicationView,
  CardCoSignature,
  CardView,
  HistoryItem,
  VaultBalanceView,
  WireSignature,
  WithdrawalCoSignature,
} from "./cardTypes"

/** The KYC step as an interface (UFR 1): the zkPassport verifier fills it. */
export interface KycStep {
  /** Runs the step (the QR scan and the proof) and returns what the application carries. */
  collect(): Promise<{ encryptedKyc: string; kycProof: string }>
}

export interface CardClientConfig {
  apiUrl: string
  cosignerUrl: string
  /** The Vault Manager's RSA-OAEP public key (SPKI, base64): the session carries the Vault key encrypted to it. */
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

const dec = (v: bigint) => v.toString()
const toWire = (s: K1Signature): WireSignature => ({
  r_hi: dec(s.r_hi),
  r_lo: dec(s.r_lo),
  s_hi: dec(s.s_hi),
  s_lo: dec(s.s_lo),
})

/** 0x-hex of a point as `x || y` into the limbs a Vault takes. */
export function parsePublicKey(hex: string): K1PublicKey {
  const body = hex.replace(/^0x/, "")
  if (body.length !== 128)
    throw new CardServiceError(0, "bad_key", "A service key must be 64 bytes of x and y")
  const limb = (i: number) => BigInt(`0x${body.slice(i * 32, (i + 1) * 32)}`)
  return { x: [limb(0), limb(1)], y: [limb(2), limb(3)] }
}

const parseSignature = (s: WireSignature): K1Signature => ({
  r_hi: BigInt(s.r_hi),
  r_lo: BigInt(s.r_lo),
  s_hi: BigInt(s.s_hi),
  s_lo: BigInt(s.s_lo),
})

function toCoSignature(w: CardCoSignature): CoSignature {
  return {
    publicKey: parsePublicKey(w.signerPublicKey),
    signature: parseSignature(w.signature),
    at: BigInt(w.at),
    expiry: BigInt(w.expiry),
  }
}

function toWithdrawCoSignature(w: WithdrawalCoSignature): WithdrawCoSignature {
  return { ...toCoSignature(w), nonce: Fr.fromHexString(w.nonce) }
}

/** The fields of an application that its hash covers, in a fixed order. */
export function canonicalApplication(body: {
  encryptedKyc: string
  kycProof: string
  termsAcceptedAt: number
  device: { userAgent: string; language: string }
}): string {
  return JSON.stringify([
    body.encryptedKyc,
    body.kycProof,
    body.termsAcceptedAt,
    body.device.userAgent,
    body.device.language,
  ])
}

export class CardClient {
  private token: string | undefined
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

  // ---- the Vault: discovery, deploy, funding (UFR 6, 21; SFR 23) ----

  /** Finds this account's Vaults on chain by index. A new device with the master secret gets the same list. */
  discover(): Promise<CardVault[]> {
    return this.deps.vaults.discover(this.deps.msk)
  }

  /** Derives and deploys the Vault at `index` (private deploy: the account is its controller). */
  async createVault(index: number): Promise<{ vault: CardVault; txHash: string }> {
    const vault = await this.deps.vaults.derive(this.deps.msk, index)
    const { txHash } = await this.deps.vaults.deploy(vault)
    return { vault, txHash }
  }

  /** Moves `amount` token base units from the account to the Vault: one token transfer. */
  fund(vault: CardVault, amount: bigint) {
    return this.deps.vaults.deposit(vault, amount)
  }

  vaultState(vault: CardVault): Promise<CardVaultState> {
    return this.deps.vaults.state(vault)
  }

  // ---- the session (UFR 1, SFR 1) ----

  /** Opens a Card API session with the recovery key. The Vault key goes to the Vault Manager, encrypted. */
  async openSession(vault: CardVault): Promise<void> {
    const { challenge } = await this.api.challenge()
    const message = await sessionMessage({
      challenge: Fr.fromHexString(challenge),
      vault: vault.address.toField(),
    })
    const signature = signK1(vault.recovery.secretKey, message)
    const encryptedVaultKey = await encryptToServiceKey(
      this.deps.config.vaultManagerKey,
      new Uint8Array(vault.secretKey.toBuffer()),
    )
    const session = await this.api.openSession({
      challenge,
      vault: vault.address.toString(),
      account: this.deps.account.toString(),
      recoveryPublicKey: k1PublicKeyHex(vault.recovery.publicKey),
      signature: toWire(signature),
      encryptedVaultKey,
    })
    this.token = session.token
  }

  // ---- apply and issue (UFR 1) ----

  /** Submits the application: the KYC step, the terms time and a recovery-key signature over the body hash. */
  async apply(vault: CardVault, termsAcceptedAt: number): Promise<ApplicationView> {
    const kyc = await this.deps.kyc.collect()
    const device = {
      userAgent: typeof navigator === "undefined" ? "node" : navigator.userAgent,
      language: typeof navigator === "undefined" ? "en" : navigator.language,
    }
    const body = { ...kyc, termsAcceptedAt, device }
    const applicationHash = providerIdField(canonicalApplication(body))
    const signature = signK1(vault.recovery.secretKey, await applicationMessage(applicationHash))
    return this.api.apply({
      ...body,
      applicationHash: applicationHash.toString(),
      signature: toWire(signature),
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

  /** The Co-signer checks that the card is the user's, signs, and the wallet sends `add_card` (SFR 9). */
  async addCard(vault: CardVault, card: CardView): Promise<{ txHash: string }> {
    const cosig = await this.cosigner.addCard({
      vault: vault.address.toString(),
      cardId: card.cardId,
    })
    return this.deps.vaults.addCard(vault, Fr.fromHexString(card.cardHash), toCoSignature(cosig))
  }

  // ---- the card (UFR 4-5, 7, 12, 14) ----

  cards() {
    return this.api.cards()
  }

  lock(cardId: string) {
    return this.api.lock(cardId)
  }

  unlock(cardId: string) {
    return this.api.unlock(cardId)
  }

  /** Replaces a card: the service issues the new one, then one transaction ends the old and adds the new. */
  async replace(vault: CardVault, old: CardView): Promise<CardView> {
    const next = await this.api.replace(old.cardId)
    const vaultId = vault.address.toString()
    const [end, add] = await Promise.all([
      this.cosigner.endCard({ vault: vaultId, cardId: old.cardId }),
      this.cosigner.addCard({ vault: vaultId, cardId: next.cardId }),
    ])
    await this.deps.vaults.replaceCard(
      vault,
      Fr.fromHexString(old.cardHash),
      Fr.fromHexString(next.cardHash),
      {
        end: toCoSignature(end),
        add: toCoSignature(add),
      },
    )
    return next
  }

  /**
   * Shows the card number and CVC. The AES key is made here and the answer decrypted here: the Card API sees
   * neither the key nor the plaintext.
   */
  async revealDetails(cardId: string): Promise<CardDetails> {
    const { publicKey } = await this.api.detailsKey()
    const { encryptedKey, key } = await makeCardDetailsRequest(publicKey)
    const response = await this.api.details(cardId, { encryptedKey })
    return decryptCardDetails(response, key)
  }

  history(): Promise<HistoryItem[]> {
    return this.api.history().then((r) => r.items)
  }

  balances(): Promise<VaultBalanceView> {
    return this.api.vault()
  }

  // ---- caps, withdrawals, repayment (UFR 13, 15-16, 19-20) ----

  /** The caps apply after the user change delay, so the screen shows them as pending until the Card System applies them. */
  setCaps(vault: CardVault, caps: { txn: bigint; day: bigint }) {
    return this.deps.vaults.setCaps(vault, caps)
  }

  /** The fast withdrawal: the Co-signer reserves the funds and signs, then the wallet sends `withdraw`. */
  async withdraw(vault: CardVault, amount: bigint): Promise<{ txHash: string }> {
    const cosig = await this.cosigner.withdrawal({
      vault: vault.address.toString(),
      amount: dec(amount),
    })
    return this.deps.vaults.withdraw(vault, amount, toWithdrawCoSignature(cosig))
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

  /** The hash a card gets for a provider card ID (for checks against the Vault's notes). */
  cardHashOf(providerCardId: string) {
    return hashCard(PROVIDER_CODE_RAIN, providerCardId)
  }
}
