// The card client: each card flow of the wallet, over the Card System API and the user's Vault. It reads the
// account secret and the wallet's PXE through its deps. The only state that it holds is the session promise.
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { CardApi } from "./api.js"
import type { KycProvider } from "./kyc.js"
import { centsToBaseUnits } from "./money.js"
import { findVaults, type FoundVault } from "./recovery.js"
import type { CardSecrets } from "./session.js"
import type { CardVaultService, VaultSendOptions } from "./service.js"
import {
  applicationOf,
  cardRecordsOf,
  summaryOf,
  transactionRows,
  type CardSummary,
  type TransactionRow,
} from "./summary.js"
import {
  CardClientError,
  type CardApplication,
  type CardOverview,
  type CardProgramConfig,
  type CardRecord,
} from "./types.js"
import {
  type CardArtifacts,
  type VaultHandle,
  vaultConstantsOf,
  vaultHandleOf,
  vaultRegistrationOf,
} from "./vault.js"

export type ApplyFields = { phone: string; email: string; country: string }

export type CardClientDeps = {
  api: CardApi
  vaults: CardVaultService
  config: CardProgramConfig
  artifacts: CardArtifacts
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

/** The card the wallet shows: the newest card that is not closed and that no replacement took over. */
export function currentCardOf(cards: readonly CardRecord[]): CardRecord | undefined {
  return [...cards].reverse().find((card) => card.status !== "closed" && !card.replacedBy)
}

export type CardSnapshot = {
  application: CardApplication | undefined
  cards: CardRecord[]
  card: CardRecord | undefined
  summary: CardSummary | undefined
  transactions: TransactionRow[]
}

export function createCardClient(deps: CardClientDeps) {
  const { api, vaults, config, msk } = deps
  const constants = vaultConstantsOf(config)
  const handleAt = (index: number) => vaultHandleOf(deps.artifacts, constants, msk, index)

  let session: Promise<unknown> | undefined
  /** Binds the card auth key to the account once. A failure clears the promise, so the next call retries. */
  function ensureSession(): Promise<unknown> {
    session ??= api.session(deps.account.toString()).catch((error: unknown) => {
      session = undefined
      throw error
    })
    return session
  }

  async function overview(): Promise<CardOverview> {
    await ensureSession()
    return api.overview()
  }

  /** The handle of the account's Vault: the one that the Card System registered, or Vault 0 when it has none. */
  async function vaultOf(data: CardOverview): Promise<VaultHandle> {
    const registered = data.vault?.address
    if (!registered) return handleAt(0)
    for (let index = 0; index < 20; index++) {
      const handle = await handleAt(index)
      if (handle.address.toString().toLowerCase() === registered.toLowerCase()) return handle
    }
    throw new Error(`The account secret does not give the Vault ${registered}.`)
  }

  return {
    config,

    async snapshot(): Promise<CardSnapshot> {
      const data = await overview()
      const cards = cardRecordsOf(data)
      const card = currentCardOf(cards)
      return {
        application: applicationOf(data.application),
        cards,
        card,
        summary: data.vault ? summaryOf(data.vault, deps.now()) : undefined,
        transactions: card ? transactionRows(data, card.cardId) : [],
      }
    },

    /** The cards of the account, oldest first. */
    async cards(): Promise<CardRecord[]> {
      return cardRecordsOf(await overview())
    },

    /** The Card System has no eligibility route: the provider decides when the application reaches it. */
    eligibility: async (_country: string): Promise<{ eligible: boolean }> => ({ eligible: true }),

    async apply(_fields: ApplyFields, signal?: AbortSignal): Promise<CardApplication> {
      if (!deps.kyc) throw new Error("No KYC provider is set up for this card environment.")
      await ensureSession()
      const kycRef = await deps.kyc.prove(deps.account.toString(), signal)
      return applicationOf((await api.apply(kycRef)).status)!
    },

    /** Issues the card. A retry returns the same card. */
    async issueCard(): Promise<{ cardId: string }> {
      await ensureSession()
      return api.issueCard()
    },

    /**
     * Sets up the Vault of a card: it deploys the Vault and its Pocket, sets the Pocket, attaches the card, and
     * registers the Vault with the Card System. Each step checks the chain first, so a retry resumes.
     */
    async setupVault(card: CardRecord, options?: VaultSendOptions): Promise<VaultHandle> {
      const handle = await vaultOf(await overview())
      if (!(await vaults.isDeployed(handle))) await vaults.deploy(handle)
      if (!(await vaults.isPocketDeployed(handle))) await vaults.deployPocket(handle)
      if (!(await vaults.hasPocket(handle))) await vaults.setPocket(handle, options)
      if (!(await vaults.hasCard(handle, card.cardId))) await vaults.addCard(handle, card.cardId, options)
      await api.registerVault(await vaultRegistrationOf(handle, card.cardId))
      return handle
    },

    /** Funds the Vault with one token transfer from the user's own balance. `cents` is USD cents. */
    async fund(cents: bigint, options?: VaultSendOptions) {
      const handle = await vaultOf(await overview())
      return deps.sendToken(handle.address, centsToBaseUnits(cents), options)
    },

    /** The fast withdrawal: the co-signer signs, then the wallet sends the Vault call before the expiry. */
    async withdraw(cents: bigint, options?: VaultSendOptions) {
      const handle = await vaultOf(await overview())
      const grant = await api.cosign(cents.toString(), deps.account.toString())
      if (Number(grant.expiry) <= deps.now())
        throw new CardClientError("expired", "The withdrawal grant expired before the wallet sent it.")
      return vaults.withdraw(handle, grant, options)
    },

    /** The independent withdrawal, step 1. No Card System call. */
    async requestExit(cents: bigint, options?: VaultSendOptions) {
      return vaults.requestExit(await vaultOf(await overview()), cents, options)
    },

    /** Ends an open independent withdrawal without paying the rest. */
    async closeExit(options?: VaultSendOptions) {
      return vaults.closeExit(await vaultOf(await overview()), options)
    },

    /** The independent withdrawal, step 2, after the delay. No Card System call. */
    async completeExit(cents: bigint, options?: VaultSendOptions) {
      return vaults.completeExit(await vaultOf(await overview()), cents, deps.account, options)
    },

    async setCaps(caps: { perTx: bigint; perDay: bigint }, options?: VaultSendOptions) {
      return vaults.setCaps(await vaultOf(await overview()), caps, options)
    },

    /** The Card System has one live card for each account, so these calls take no card ID. */
    async lock() {
      await ensureSession()
      return api.lock()
    },
    async unlock() {
      await ensureSession()
      return api.unlock()
    },

    /** Replaces the card and attaches the new card to the same Vault. */
    async replace(options?: VaultSendOptions): Promise<CardRecord | undefined> {
      await ensureSession()
      const { cardId } = await api.replace()
      const data = await overview()
      const fresh = currentCardOf(cardRecordsOf(data))
      if (fresh && fresh.cardId === cardId) {
        const handle = await vaultOf(data)
        if (!(await vaults.hasCard(handle, cardId))) await vaults.addCard(handle, cardId, options)
      }
      return fresh
    },

    /** The Card System has no card data route yet. */
    async reveal(_cardId: string): Promise<CardSecrets> {
      throw new CardClientError("unsupported", "The Card System has no card number route yet.")
    },

    /** Finds each Vault of the account from the account secret alone. No Card System call. */
    recover(options?: { maxIndex?: number; signal?: AbortSignal }): Promise<FoundVault[]> {
      return findVaults(
        {
          artifacts: deps.artifacts,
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
