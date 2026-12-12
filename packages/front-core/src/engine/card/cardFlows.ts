/**
 * The card flows of the wallet, from the user's side. Each flow runs the L2 calls through a `VaultChain` (the wallet's
 * PXE, passkey signer and TEE two-pass flow in production) and the Card System's services through a `CardService`.
 * A flow that a crash or a retry can repeat first reads what already happened on chain, so it does each step once.
 *
 * Design: `impl-notes/design.md` §2.1 (Vault), §5 (wallet flows) of the card repository.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import {
  SerializableContractInstance,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type { VaultCosignature, VaultKeyMaterial, VaultService, VaultSlots } from "@obsidion/sdk"
import type { ProofAccount } from "./accountProof"
import type { CardService, Cosignature, IdentityProof } from "./cardService"
import {
  CENT,
  claimMessage,
  controllerCommitment,
  exitCommitment,
  profileCommitment,
  recoverMessage,
  recoveryPublicKey,
  signLimbs,
  vaultSecrets,
  type VaultProfile,
  type VaultSecrets,
} from "./vaultKeys"

/** The independent withdrawal delay: 42 days, in seconds (design §1). */
export const INDEPENDENT_WITHDRAW_DELAY_SECONDS = 42 * 24 * 60 * 60

/** `complete_exit` pays at most this many chunks in one call. */
export const EXIT_CHUNKS = 4

/** The default caps of a new card, in cents. */
export const DEFAULT_CAPS = { perTxnCents: 100_000n, perDayCents: 250_000n }

/** A co-signature must outlive the proof and the send. The flow refuses one that expires sooner than this. */
const MIN_COSIGNATURE_LIFE_SECONDS = 60n

/** The L2 calls that the flows need. `VaultService` implements all of them but `fund` and `maxNoteAmount`. */
export interface VaultChain
  extends Pick<
    VaultService,
    | "predict"
    | "exists"
    | "register"
    | "deploy"
    | "claim"
    | "initProfile"
    | "requestExit"
    | "recover"
    | "withdraw"
    | "completeExit"
    | "readSlots"
  > {
  /** One private token transfer from the user to the Vault, in token base units. */
  fund(vault: AztecAddress, amount: bigint): Promise<{ txHash: string }>
  /** The most that one Oxide transfer moves, in token base units. */
  maxNoteAmount(): Promise<bigint>
}

export type CardFlowErrorCode =
  | "kyc_refused"
  | "application_pending"
  | "application_rejected"
  | "card_pending"
  | "no_card"
  | "profile_differs"
  | "cosignature_invalid"
  | "exit_not_scheduled"
  | "exit_not_ready"
  | "invalid_chunk_cap"

export class CardFlowError extends Error {
  readonly code: CardFlowErrorCode
  constructor(code: CardFlowErrorCode, message: string) {
    super(message)
    this.name = "CardFlowError"
    this.code = code
  }
}

/** A withdrawal that stopped after some chunks: the chunks before it are done. */
export class PartialWithdrawal extends Error {
  readonly withdrawnCents: bigint
  readonly txHashes: string[]
  constructor(cause: unknown, withdrawnCents: bigint, txHashes: string[]) {
    super(`The withdrawal stopped after ${withdrawnCents} cents: ${String(cause)}`, { cause })
    this.name = "PartialWithdrawal"
    this.withdrawnCents = withdrawnCents
    this.txHashes = txHashes
  }
}

/** Checks the person's identity. A test verifier stands in for zkPassport. */
export interface IdentityVerifier {
  verify(): Promise<IdentityProof>
}

export interface CardFlowsDeps {
  chain: VaultChain
  service: CardService
  /** The account secret. The Vault keys derive from it. */
  msk: Fr
  /** The account's address, and what signs its application. */
  account: { address: AztecAddress; proof: ProofAccount }
  verifier: IdentityVerifier
  /** Milliseconds. */
  now(): number
}

export interface VaultRef {
  index: number
  address: AztecAddress
}

const bytes = (n: bigint) => n * CENT

/** The nonce of the user's exit request: it derives from the exit salt, so a new device rebuilds the opening. */
export const EXIT_NONCE_LABEL = 0x7a6b6d2d657869742d6e6f6e6365n // "zkm-exit-nonce"

export async function keyMaterialOf(secrets: VaultSecrets): Promise<VaultKeyMaterial> {
  return {
    secretKey: secrets.secretKey,
    deploySalt: secrets.deploySalt,
    recoveryKey: await recoveryPublicKey(secrets),
  }
}

export function exitNonce(secrets: VaultSecrets): Promise<Fr> {
  return poseidon2Hash([new Fr(EXIT_NONCE_LABEL), secrets.exitSalt])
}

/** The privacy keys that the Vault Manager reads the Vault with: never the secret key. */
export async function encodePrivacyKeys(secretKey: Fr): Promise<Record<string, string>> {
  const keys = await deriveKeys(secretKey)
  return {
    masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey.toString(),
    masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey.toString(),
    masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey.toString(),
    masterTaggingSecretKey: keys.masterTaggingSecretKey.toString(),
    masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey.toString(),
    masterFallbackPublicKey: keys.masterFallbackPublicKey.toString(),
  }
}

export function encodeInstance(instance: ContractInstanceWithAddress): string {
  return new SerializableContractInstance(instance).toBuffer().toString("hex")
}

/** Splits `total` into chunks of at most `cap`. */
export function chunksOf(total: bigint, cap: bigint): bigint[] {
  if (cap <= 0n) throw new CardFlowError("invalid_chunk_cap", "The chunk cap must be positive.")
  const out: bigint[] = []
  for (let rest = total; rest > 0n; rest -= out[out.length - 1]!) out.push(rest < cap ? rest : cap)
  return out
}

export type ExitState =
  | { status: "none" }
  | { status: "scheduled"; payableAt: number }
  | { status: "payable"; payableAt: number }

export function createCardFlows(deps: CardFlowsDeps) {
  const { chain, service, msk } = deps
  const secretsOf = (index: number) => vaultSecrets(msk, index)
  const nowSeconds = () => BigInt(Math.floor(deps.now() / 1000))

  /** The Vault's instance and address, and its keys in the PXE. */
  async function load(index: number) {
    const secrets = await secretsOf(index)
    const keys = await keyMaterialOf(secrets)
    const instance = await chain.predict(keys)
    return { secrets, keys, instance, address: instance.address }
  }

  async function slotsOf(address: AztecAddress): Promise<VaultSlots> {
    return chain.readSlots(address)
  }

  const flows = {
    /**
     * Finds the user's Vaults on a new device: derive index 0, 1, ..., predict each address, and ask the node. The
     * scan stops at the first index with no Vault. Each Vault it finds goes into the PXE.
     */
    async findVaults(limit = 8): Promise<{ vaults: VaultRef[]; next: number }> {
      const vaults: VaultRef[] = []
      for (let index = 0; index < limit; index++) {
        const { keys, instance, address } = await load(index)
        if (!(await chain.exists(address))) return { vaults, next: index }
        await chain.register(instance, keys)
        vaults.push({ index, address })
      }
      return { vaults, next: limit }
    },

    /**
     * Creates the Vault, or finishes a creation that stopped: deploy, register in the PXE, and claim. Each step is
     * skipped when the chain shows it done.
     */
    async createVault(index: number): Promise<VaultRef & { claimTx?: string; deployTx?: string }> {
      const { secrets, keys, instance, address } = await load(index)
      let deployTx: string | undefined
      let claimTx: string | undefined
      if (!(await chain.exists(address))) deployTx = (await chain.deploy(keys)).txHash
      await chain.register(instance, keys)
      const slots = await slotsOf(address)
      if (slots.controller.current.isZero() && slots.controller.scheduled.isZero()) {
        const controller = await controllerCommitment(deps.account.address, secrets.controllerSalt)
        const signature = await signLimbs(
          await claimMessage(address, controller),
          secrets.recoveryKey,
        )
        claimTx = (await chain.claim(address, controller, signature)).txHash
      }
      return { index, address, deployTx, claimTx }
    },

    /**
     * Binds a card to the Vault: `init_profile` once the card id is known, then the registration with the Vault Manager
     * (which checks the controller and the profile on L2), then with the Card API.
     */
    async attachCard(
      index: number,
      card: {
        /** The Card API's id of the card. */
        cardId: string
        /** The provider's id. The Vault's profile holds it. */
        providerCardId: string
        perTxnCents?: bigint
        perDayCents?: bigint
      },
    ): Promise<{ vault: string; verified: boolean }> {
      const { secrets, instance, address } = await load(index)
      const profile: VaultProfile = {
        perTxnCents: card.perTxnCents ?? DEFAULT_CAPS.perTxnCents,
        perDayCents: card.perDayCents ?? DEFAULT_CAPS.perDayCents,
        cards: [card.providerCardId],
      }
      const commitment = await profileCommitment(profile, secrets.profileSalt)
      const slots = await slotsOf(address)
      if (slots.profile.current.isZero() && slots.profile.scheduled.isZero()) {
        await chain.initProfile(address, secrets.controllerSalt, commitment)
      } else if (
        !slots.profile.current.equals(commitment) &&
        !slots.profile.scheduled.equals(commitment)
      ) {
        throw new CardFlowError(
          "profile_differs",
          "The Vault holds another profile than this card and these caps.",
        )
      }
      return registerVault(address, instance, secrets, profile, card.cardId)
    },

    /**
     * Registers an existing Vault again with the services. A new account address (after account recovery and
     * `recoverVault`) needs it, because the Vault Manager checks the controller against the caller.
     */
    async registerAgain(
      index: number,
      cardId: string,
      profile: VaultProfile,
    ): Promise<{ vault: string; verified: boolean }> {
      const { secrets, instance, address } = await load(index)
      return registerVault(address, instance, secrets, profile, cardId)
    },

    /**
     * The whole set-up of a card: the application, the Vault, the card, the profile and the registrations. Each step
     * reads what exists, so the flow resumes after a failure. `application` is the provider's application fields. It
     * is read only while the account has no application.
     */
    async setUpCard(
      index: number,
      application: Record<string, unknown>,
      caps: { perTxnCents?: bigint; perDayCents?: bigint } = {},
    ): Promise<{ vault: string; cardId: string; verified: boolean }> {
      let overview = await service.overview()
      if (overview.application === null) {
        const identityProof = await deps.verifier.verify()
        if (!identityProof.pass)
          throw new CardFlowError("kyc_refused", "The identity check did not pass.")
        const result = await service.apply({
          // The Card API checks that the application binds the identity proof it verifies.
          application: {
            ...application,
            kycProofHash: await sha256Hex(JSON.stringify(identityProof)),
          },
          identityProof,
        })
        overview = { ...overview, application: { status: result.status } }
      }
      const status = overview.application?.status
      if (status === "rejected")
        throw new CardFlowError(
          "application_rejected",
          "The card provider rejected the application.",
        )
      if (status !== "approved")
        throw new CardFlowError("application_pending", `The application is ${String(status)}.`)
      await flows.createVault(index)
      const issued = await service.issueCard()
      if (issued.status !== "active")
        throw new CardFlowError("card_pending", "The card provider has not issued the card yet.")
      const card = (await service.overview()).cards.find((c) => c.id === issued.cardId)
      if (!card?.providerCardId)
        throw new CardFlowError("card_pending", "The Card API has no provider card id yet.")
      const attached = await flows.attachCard(index, {
        cardId: card.id,
        providerCardId: card.providerCardId,
        ...caps,
      })
      return { ...attached, cardId: card.id }
    },

    /** Fund: one private token transfer from the user to the Vault (base units from cents). */
    fund(index: number, cents: bigint) {
      return load(index).then(({ address }) => chain.fund(address, bytes(cents)))
    },

    /**
     * A co-signed withdrawal. One Oxide transfer moves at most `maxNoteAmount`, so the flow asks the Co-signer for
     * one co-signature per chunk and sends one `Vault.withdraw` per chunk.
     */
    async withdraw(index: number, cents: bigint): Promise<{ txHashes: string[] }> {
      const { secrets, address } = await load(index)
      const capCents = (await chain.maxNoteAmount()) / CENT
      const txHashes: string[] = []
      let doneCents = 0n
      for (const chunk of chunksOf(cents, capCents)) {
        try {
          const cosignature = await service.cosign({
            vault: address.toString(),
            amount: chunk.toString(),
            to: deps.account.address.toString(),
          })
          const { txHash } = await chain.withdraw(
            address,
            secrets.controllerSalt,
            checkedCosignature(cosignature, chunk, nowSeconds()),
          )
          txHashes.push(txHash)
          doneCents += chunk
        } catch (error) {
          if (txHashes.length === 0) throw error
          throw new PartialWithdrawal(error, doneCents, txHashes)
        }
      }
      return { txHashes }
    },

    /**
     * Independent exit, step 1: `request_exit`. The Vault applies it after the delay, and the app tells the Vault Manager
     * the opening, so that the Authorizer stops approving against the exit amount.
     */
    async requestExit(
      index: number,
      cents: bigint,
    ): Promise<{ txHash: string; payableAt: number }> {
      const { secrets, address } = await load(index)
      const exit = await exitCommitment(bytes(cents), await exitNonce(secrets), secrets.exitSalt)
      const { txHash } = await chain.requestExit(address, secrets.controllerSalt, exit)
      await service.storeOpening({
        vault: address.toString(),
        exit: {
          amountCents: cents.toString(),
          nonce: (await exitNonce(secrets)).toString(),
          salt: secrets.exitSalt.toString(),
        },
      })
      const slots = await slotsOf(address)
      const payableAt =
        slots.exit.appliesAt > 0n
          ? Number(slots.exit.appliesAt)
          : Number(nowSeconds()) + INDEPENDENT_WITHDRAW_DELAY_SECONDS
      return { txHash, payableAt }
    },

    /** Where the exit stands: the date the screen shows, from the Vault's public state. */
    async exitState(index: number, cents: bigint): Promise<ExitState> {
      const { secrets, address } = await load(index)
      const slots = await slotsOf(address)
      const exit = await exitCommitment(bytes(cents), await exitNonce(secrets), secrets.exitSalt)
      if (slots.exit.current.equals(exit) && !exit.isZero()) {
        return { status: "payable", payableAt: Number(slots.exit.appliesAt) }
      }
      if (slots.exit.scheduled.equals(exit) && !exit.isZero()) {
        return { status: "scheduled", payableAt: Number(slots.exit.appliesAt) }
      }
      return { status: "none" }
    },

    /**
     * Independent exit, step 2: `complete_exit` after the delay. It pays at most `EXIT_CHUNKS` chunks of
     * `maxNoteAmount` per call, so a large exit takes several calls. `paidCents` is what earlier calls paid.
     */
    async completeExit(
      index: number,
      cents: bigint,
      paidCents = 0n,
    ): Promise<{ txHashes: string[] }> {
      const state = await flows.exitState(index, cents)
      if (state.status === "none")
        throw new CardFlowError(
          "exit_not_scheduled",
          "No exit request of this amount is on the Vault.",
        )
      if (state.status === "scheduled" && BigInt(state.payableAt) > nowSeconds())
        throw new CardFlowError("exit_not_ready", `The exit is payable from ${state.payableAt}.`)
      const { secrets, address } = await load(index)
      const cap = await chain.maxNoteAmount()
      const nonce = await exitNonce(secrets)
      const txHashes: string[] = []
      const chunks = chunksOf(bytes(cents - paidCents), cap)
      for (let i = 0; i < chunks.length; i += EXIT_CHUNKS) {
        const { txHash } = await chain.completeExit(
          address,
          secrets.controllerSalt,
          { amount: bytes(cents), nonce, exitSalt: secrets.exitSalt },
          chunks.slice(i, i + EXIT_CHUNKS),
        )
        txHashes.push(txHash)
      }
      return { txHashes }
    },

    /**
     * Recovery, step 1, after account recovery gave the user a new account address: the recovery key (from the
     * MSK) signs the new controller, and anyone may send `recover`. The change applies after the controller delay.
     */
    async recoverVault(index: number): Promise<{ txHash: string; appliesAt: number }> {
      const { secrets, address } = await load(index)
      const controller = await controllerCommitment(deps.account.address, secrets.controllerSalt)
      const nonce = Fr.random()
      const signature = await signLimbs(
        await recoverMessage(address, controller, nonce),
        secrets.recoveryKey,
      )
      const { txHash } = await chain.recover(address, controller, nonce, signature)
      const slots = await slotsOf(address)
      return { txHash, appliesAt: Number(slots.controller.appliesAt) }
    },
  }
  return flows

  async function registerVault(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
    secrets: VaultSecrets,
    profile: VaultProfile,
    cardId: string,
  ) {
    const result = await service.storeVaultKeys({
      vault: address.toString(),
      instance: encodeInstance(instance),
      controllerSalt: secrets.controllerSalt.toString(),
      keys: await encodePrivacyKeys(secrets.secretKey),
      profile: {
        perTxnCents: profile.perTxnCents.toString(),
        perDayCents: profile.perDayCents.toString(),
        cards: profile.cards,
        salt: secrets.profileSalt.toString(),
      },
    })
    await service.registerVault({ vault: address.toString(), cardId })
    return { vault: address.toString(), verified: result.verified }
  }
}

export type CardFlows = ReturnType<typeof createCardFlows>

/** Refuses a co-signature that does not match the request: a wrong amount, a short life or a bad shape. */
export function checkedCosignature(
  c: Cosignature,
  cents: bigint,
  nowSec: bigint,
): VaultCosignature {
  const expiry = BigInt(c.expiry)
  const amount = cents * CENT
  if (BigInt(c.amountBaseUnits) !== amount)
    throw new CardFlowError("cosignature_invalid", "The co-signature is for another amount.")
  if (expiry < nowSec + MIN_COSIGNATURE_LIFE_SECONDS)
    throw new CardFlowError("cosignature_invalid", "The co-signature expires too soon to send.")
  if (c.signature.length !== 4)
    throw new CardFlowError("cosignature_invalid", "The co-signature has no 4 Schnorr limbs.")
  return {
    amount,
    expiry,
    nonce: Fr.fromHexString(c.nonce),
    signature: c.signature.map((limb) => Fr.fromHexString(limb)),
  }
}

/** The SHA-256 of `text`, as hex: the Card API's hash of an identity proof. */
async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}
