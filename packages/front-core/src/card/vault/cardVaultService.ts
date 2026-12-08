import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { mergeExecutionPayloads } from "@aztec-labs/aztec.js/tx"
import {
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
  type TxHashCallback,
  deriveAccountSecretKey,
} from "@obsidion/sdk"
import {
  type CardVault,
  type VaultBalances,
  type VaultCall,
  addCardCall,
  addVaultToWallet,
  cardKeyOf,
  cardVault,
  deployVaultCall,
  depositCall,
  readVaultBalances,
  registrationJson,
  sealVaultKeys,
  vaultHasCard,
  vaultKeysOf,
  vaultRegistration,
  vaultSpendData,
  WITHDRAW_DELAY,
  withdrawalCall,
  withdrawalRequestCall,
} from "@zkmoney-card/wallet"
import { WalletError } from "../../engine/errors"
import type { SealedVaultKeys } from "../cardholderService"

/**
 * What a send threads to the wallet: the caller's operation, and `onTxHash`, which saves the hash
 * before the node receives the tx. With them a caller tracks the send (`trackSubmission`), and a
 * failed receipt read keeps the hash.
 */
export type VaultSendAttempt = { operationId?: string; onTxHash?: TxHashCallback }

/**
 * The index of the account's card vault. The card program gives an account one vault: each card of
 * the account, a replacement too, is a card of that vault (`add_card`).
 */
export const CARD_VAULT_INDEX = 0

/**
 * The card vault of the person's account: a contract that holds the funds of its cards. Every call
 * runs in the account's entrypoint, so the vault sees the account as its cardholder.
 */
export interface CardVaultService {
  /** The account's vault, with its keys registered in the wallet's PXE. Any device derives the same vault. */
  vault(): Promise<CardVault>
  /** Whether the vault is deployed: its private initializer ran. */
  isDeployed(vault: CardVault): Promise<boolean>
  deploy(vault: CardVault, attempt?: VaultSendAttempt): Promise<{ txHash: string }>
  /** Whether the vault holds the card's key (`cardKeyOf(cardId)`). */
  hasCard(vault: CardVault, cardId: string): Promise<boolean>
  /** Adds the card to the vault and makes it the active card. */
  addCard(vault: CardVault, cardId: string, attempt?: VaultSendAttempt): Promise<{ txHash: string }>
  /** The vault's registration JSON, sealed to the key store whose PEM public key is given. */
  seal(vault: CardVault, keyStorePem: string): Promise<SealedVaultKeys>
  /** Moves `amount` token units from the primary balance into the vault, in one transaction. */
  deposit(vault: CardVault, amount: bigint, attempt?: VaultSendAttempt): Promise<{ txHash: string }>
  balances(vault: CardVault): Promise<VaultBalances>
  /**
   * `blockNumber` is the request's block. `withdrawableAt` is when `withdraw` may follow, in
   * milliseconds since the Unix epoch: `WITHDRAW_DELAY` seconds after the block's timestamp. The
   * vault counts its delay from the request's anchor block and window, so an early call fails and
   * the person tries again.
   */
  requestWithdrawal(
    vault: CardVault,
    amount: bigint,
    attempt?: VaultSendAttempt,
  ): Promise<{ txHash: string; blockNumber: BlockNumber; withdrawableAt: number }>
  /** The time of the latest block, in milliseconds since the Unix epoch. */
  chainTime(): Promise<number>
  /** Moves the requested amount from the vault to the primary balance. The vault keeps the request. */
  withdraw(vault: CardVault, attempt?: VaultSendAttempt): Promise<{ txHash: string }>
}

export interface CardVaultDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** The token of the vault, with the TEE signer set: it sends the calls that move tokens. */
  tokenService: TokenService
  /** The wallet master secret, which the passkey PRF gives on every device of the person. */
  masterSecretKey(): Promise<Fr>
  /** The signer registry of the card deployment. */
  registry: AztecAddress
  /** The card service's account. With it, the PXE finds the notes it sends the vault before their first handshake. */
  cardService?: AztecAddress
  /** Pays each vault call. The ClaimFPC cannot: it would be the vault's caller. */
  feePaymentMethod: FeePaymentMethod
}

type SpendMetadataResolver = Awaited<ReturnType<ObsidionAccount["makeSpendMetadataResolver"]>>

/** A resolver that answers for the vault's own notes and passes every other owner to the account's. */
function vaultSpendMetadata(
  vault: CardVault,
  account: SpendMetadataResolver,
): SpendMetadataResolver {
  const own = vaultSpendData(vault)
  return async (nullified) =>
    nullified.owner.equals(vault.instance.address)
      ? { ...(await own), creationTxHash: nullified.creationTxHash }
      : account(nullified)
}

export function createCardVaultService(deps: CardVaultDeps): CardVaultService {
  const { wallet, account, tokenService } = deps
  const from = account.getAddress()
  const fee = { paymentMethod: deps.feePaymentMethod }

  const blockTime = async (block: BlockNumber | "latest") => {
    const header = (await wallet.node.getBlockData(block))?.header
    if (!header) throw new WalletError("invariant", `no L2 block ${block}`)
    return Number(header.globalVariables.timestamp) * 1000
  }

  const sendPlain = async (
    { interaction, authWitnesses, additionalScopes }: VaultCall,
    attempt: VaultSendAttempt = {},
  ) => {
    const payload = await interaction.request({ fee, authWitnesses })
    const { receipt } = await wallet.sendTx(payload, { from, additionalScopes, ...attempt })
    return receipt
  }

  const sendMovingTokens = async (
    vault: CardVault,
    call: VaultCall,
    attempt: VaultSendAttempt = {},
  ) => {
    const resolveSpendMetadata = vaultSpendMetadata(
      vault,
      await account.makeSpendMetadataResolver(),
    )
    const sent = await tokenService.sendOuterCall(call.interaction, {
      userAccount: account,
      authwits: call.authWitnesses,
      additionalScopes: call.additionalScopes,
      resolveSpendMetadata,
      sendOptions: { from, fee },
      ...attempt,
    })
    const { txHash } = await sent.txPromise
    return { txHash }
  }

  return {
    async vault() {
      const accountSecretKey = deriveAccountSecretKey(await deps.masterSecretKey())
      const token = (await tokenService.getTokenContract()).address
      const vault = await cardVault(
        wallet,
        { cardholder: from, token, registry: deps.registry },
        await vaultKeysOf(accountSecretKey, CARD_VAULT_INDEX),
      )
      await addVaultToWallet(wallet, vault, deps.cardService)
      return vault
    },

    async isDeployed(vault) {
      const { initializationStatus } = await wallet.getContractMetadata(vault.instance.address)
      return initializationStatus === ContractInitializationStatus.INITIALIZED
    },

    async deploy(vault, attempt = {}) {
      const { payload, additionalScopes } = await deployVaultCall(vault)
      const feePayload = await deps.feePaymentMethod.getExecutionPayload()
      const { receipt } = await wallet.sendTx(mergeExecutionPayloads([feePayload, payload]), {
        from,
        additionalScopes,
        ...attempt,
      })
      return { txHash: receipt.txHash.toString() }
    },

    hasCard: async (vault, cardId) => vaultHasCard(vault, await cardKeyOf(cardId)),

    async addCard(vault, cardId, attempt) {
      const receipt = await sendPlain(addCardCall(vault, await cardKeyOf(cardId)), attempt)
      return { txHash: receipt.txHash.toString() }
    },

    async seal(vault, keyStorePem) {
      const json = registrationJson(await vaultRegistration(vault))
      return sealVaultKeys(
        keyStorePem,
        vault.instance.address.toString(),
        new TextEncoder().encode(JSON.stringify(json)),
      )
    },

    async deposit(vault, amount, attempt) {
      const token = await tokenService.getTokenContract()
      return sendMovingTokens(vault, await depositCall(wallet, vault, token, amount), attempt)
    },

    balances: (vault) => readVaultBalances(vault),

    async requestWithdrawal(vault, amount, attempt) {
      const receipt = await sendPlain(withdrawalRequestCall(vault, amount), attempt)
      const { blockNumber } = receipt
      if (blockNumber === undefined)
        throw new WalletError("invariant", "a mined withdrawal request has no block number")
      return {
        txHash: receipt.txHash.toString(),
        blockNumber,
        withdrawableAt: (await blockTime(blockNumber)) + Number(WITHDRAW_DELAY) * 1000,
      }
    },

    chainTime: () => blockTime("latest"),

    withdraw: (vault, attempt) => sendMovingTokens(vault, withdrawalCall(vault), attempt),
  }
}
