// The card client: each card flow of the wallet, over the Card System API and the user's Vault. It reads the
// account secret and the wallet's PXE through its deps, and it holds no state of its own.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashBytes } from "@aztec-labs/foundation/crypto/poseidon"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { CardApi } from "./api.js"
import { cardAuthKeyOf, accountIdOf, publicKeyOf } from "./keys.js"
import type { KycProvider } from "./kyc.js"
import { centsToBaseUnits } from "./money.js"
import { findVaults, type FoundVault } from "./recovery.js"
import { openSession, type CardSecrets } from "./session.js"
import { summaryOf, transactionRows, type CardSummary, type TransactionRow } from "./summary.js"
import {
  CardClientError,
  type ApplicationAnswer,
  type CardProgramConfig,
  type CardRecord,
} from "./types.js"
import type { CardVaultService, VaultSendOptions } from "./service.js"
import { type VaultHandle, vaultConstantsOf, vaultHandleOf, vaultRegistrationOf } from "./vault.js"

export type ApplyFields = { phone: string; email: string; country: string }

export type CardClientDeps = {
  api: CardApi
  vaults: CardVaultService
  config: CardProgramConfig
  vaultArtifact: ContractArtifact
  /** The account secret. It never leaves the wallet. */
  msk: Fr
  /** The user's zk.money account address: where a withdrawal pays. */
  account: AztecAddress
  /** One Oxide token transfer from the user's own balance. `amount` is in base units. */
  sendToken(
    to: AztecAddress,
    amount: bigint,
    options?: VaultSendOptions,
  ): Promise<{ txHash: string }>
  kyc?: KycProvider
  /** Unix seconds. */
  now(): number
  /** The provider's session public key (SPKI, base64) for the card number reveal. None in the test environment. */
  providerPublicKey?: string
}

const CARD_SALT = new Fr(BigInt(`0x${Buffer.from("card-salt").toString("hex")}`))

/** The card the wallet shows: the newest card that is not closed and that no replacement took over. */
export function currentCardOf(cards: readonly CardRecord[]): CardRecord | undefined {
  return [...cards].reverse().find((card) => card.status !== "closed" && !card.replacedBy)
}

export type CardSnapshot = {
  application: ApplicationAnswer | undefined
  cards: CardRecord[]
  card: CardRecord | undefined
  summary: CardSummary | undefined
  transactions: TransactionRow[]
}

export function createCardClient(deps: CardClientDeps) {
  const { api, vaults, config, msk } = deps
  const constants = vaultConstantsOf(config)
  const handleAt = (index: number) => vaultHandleOf(deps.vaultArtifact, constants, msk, index)

  async function authKey() {
    const key = await cardAuthKeyOf(msk, new Fr(0))
    return { key, publicKey: await publicKeyOf(key) }
  }

  /** The salt of a card note: the same for the same card, so a resumed setup makes the same commitment. */
  async function cardSaltOf(index: number, cardId: string): Promise<Fr> {
    return poseidon2Hash([
      msk,
      CARD_SALT,
      new Fr(index),
      await poseidon2HashBytes(Buffer.from(cardId, "utf8")),
    ])
  }

  /** The handle of the Vault that a card registered, or Vault 0 when no card has a Vault yet. */
  async function vaultOfCards(cards: readonly CardRecord[]): Promise<VaultHandle> {
    const registered = cards.find((card) => card.vault)?.vault
    if (!registered) return handleAt(0)
    for (let index = 0; index < 20; index++) {
      const handle = await handleAt(index)
      if (handle.address.toString().toLowerCase() === registered.toLowerCase()) return handle
    }
    throw new Error(`The account secret does not give the Vault ${registered}.`)
  }

  async function accountId(): Promise<Fr> {
    return accountIdOf((await authKey()).publicKey)
  }

  /** Records `card` in the Vault, then registers the Vault with the Settler. Both steps are safe to repeat. */
  async function linkCard(handle: VaultHandle, card: CardRecord, options?: VaultSendOptions) {
    const cardSalt = await cardSaltOf(handle.index, card.cardId)
    await vaults.addCard(
      handle,
      { cardId: card.cardId, cardSalt, accountId: await accountId() },
      options,
    )
    await api.registerVault(await vaultRegistrationOf(handle, { cardId: card.cardId, cardSalt }))
  }

  return {
    config,
    accountId,

    async snapshot(): Promise<CardSnapshot> {
      const [application, cards] = await Promise.all([api.application(), api.cards()])
      const card = currentCardOf(cards)
      const vault = card?.vault ?? cards.find((c) => c.vault)?.vault
      const [summary, transactions] = await Promise.all([
        vault ? api.summary(vault).then(summaryOf) : undefined,
        card ? api.transactions(card.cardId).then(transactionRows) : [],
      ])
      return { application, cards, card, summary, transactions }
    },

    eligibility: (country: string) => api.eligibility(country),

    async apply(fields: ApplyFields, signal?: AbortSignal): Promise<ApplicationAnswer> {
      if (!deps.kyc) throw new Error("No KYC provider is set up for this card environment.")
      const kycProof = await deps.kyc.prove((await accountId()).toString(), signal)
      return api.apply({
        kycProof,
        phone: fields.phone,
        email: fields.email,
        country: fields.country,
        disclosuresAcceptedAt: new Date(deps.now() * 1000).toISOString(),
      })
    },

    /** Issues the card. A retry returns the same card. */
    issueCard: () => api.issueCard(),

    /**
     * Sets up the Vault of a card: it deploys the Vault when needed, records the card in it, and registers it
     * with the Settler. A replacement card uses the same Vault.
     */
    async setupVault(card: CardRecord, options?: VaultSendOptions): Promise<VaultHandle> {
      const handle = await vaultOfCards(await api.cards())
      if (!(await vaults.isDeployed(handle))) await vaults.deploy(handle)
      await linkCard(handle, card, options)
      return handle
    },

    /** Funds the Vault with one token transfer from the user's own balance. `cents` is USD cents. */
    async fund(cents: bigint, options?: VaultSendOptions) {
      const handle = await vaultOfCards(await api.cards())
      return deps.sendToken(handle.address, centsToBaseUnits(cents), options)
    },

    /** The fast withdrawal: the Ledger API co-signs, then the wallet sends the Vault call before the expiry. */
    async withdraw(cents: bigint, options?: VaultSendOptions) {
      const handle = await vaultOfCards(await api.cards())
      const grant = await api.withdrawal(
        handle.address.toString(),
        cents.toString(),
        deps.account.toString(),
      )
      if (Number(grant.expiry) <= deps.now())
        throw new CardClientError(
          "expired",
          "The withdrawal grant expired before the wallet sent it.",
        )
      return vaults.withdraw(handle, grant, options)
    },

    /** The independent withdrawal, step 1. No Card System call. */
    async requestExit(cents: bigint, options?: VaultSendOptions) {
      return vaults.requestExit(await vaultOfCards(await api.cards()), cents, options)
    },

    /** The independent withdrawal, step 2, after the delay. No Card System call. */
    async completeExit(cents: bigint, options?: VaultSendOptions) {
      return vaults.completeExit(
        await vaultOfCards(await api.cards()),
        cents,
        deps.account,
        options,
      )
    },

    async setCaps(caps: { perTx: bigint; perDay: bigint }, options?: VaultSendOptions) {
      return vaults.setCaps(await vaultOfCards(await api.cards()), caps, options)
    },

    lock: (cardId: string) => api.lock(cardId),
    unlock: (cardId: string) => api.unlock(cardId),

    /** Replaces the card and links the new card to the same Vault. */
    async replace(cardId: string, options?: VaultSendOptions): Promise<CardRecord | undefined> {
      await api.replace(cardId)
      const cards = await api.cards()
      const fresh = currentCardOf(cards)
      if (fresh && fresh.cardId !== cardId) {
        await linkCard(await vaultOfCards(cards), fresh, options)
      }
      return fresh
    },

    /** Reads the card number, expiry and CVC. The Card System sees only ciphertext. */
    async reveal(cardId: string): Promise<CardSecrets> {
      const session = await openSession(deps.providerPublicKey)
      return session.open(await api.secrets(cardId, session.sessionKey))
    },

    /** Finds each Vault of the account from the account secret alone. No Card System call. */
    recover(options?: { maxIndex?: number; signal?: AbortSignal }): Promise<FoundVault[]> {
      return findVaults(
        {
          artifact: deps.vaultArtifact,
          constants,
          probe: async (handle) => ({
            deployed: await vaults.isDeployed(handle),
            balance: await vaults.balanceOf(handle),
          }),
        },
        msk,
        options,
      )
    },
  }
}

export type CardClient = ReturnType<typeof createCardClient>
