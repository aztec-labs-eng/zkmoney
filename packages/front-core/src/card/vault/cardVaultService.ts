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
  type VaultGrant,
  type VaultRegistrationJson,
  addVaultToWallet,
  cardVault,
  deployVaultCall,
  depositCall,
  readVaultBalances,
  registrationJson,
  vaultCommitment,
  vaultKeysOf,
  vaultRegistration,
  vaultSpendData,
  WITHDRAW_DELAY,
  withdrawalCall,
  withdrawalRequestCall,
} from "@zkmoney-card/wallet"
import { WalletError } from "../../engine/errors"

/** The JSON a vault registration sends to the card service, and the commitment its grant names. */
export type PreparedVaultRegistration = { json: VaultRegistrationJson; commitment: string }

/**
 * What a send threads to the wallet: the caller's operation, and `onTxHash`, which saves the hash
 * before the node receives the tx. With them a caller tracks the send (`trackSubmission`), and a
 * failed receipt read keeps the hash.
 */
export type VaultSendAttempt = { operationId?: string; onTxHash?: TxHashCallback }

/** The body of `POST /vaults` of the card service: the registration and its grant. */
export type VaultRegistrationBody = VaultRegistrationJson & { grant: VaultGrant }

/**
 * The card vault of the person's account: a contract that holds the funds of one card. Every call
 * runs in the account's entrypoint, so the vault sees the account as its cardholder.
 */
export interface CardVaultService {
  /** The vault of the card, with its keys registered in the wallet's PXE. Any device derives the same vault. */
  vaultOf(cardId: string): Promise<CardVault>
  /** Whether the vault is deployed: its private initializer ran. */
  isDeployed(vault: CardVault): Promise<boolean>
  deploy(vault: CardVault, attempt?: VaultSendAttempt): Promise<{ txHash: string }>
  /** Moves `amount` token units from the primary balance into the vault, in one transaction. */
  deposit(vault: CardVault, amount: bigint, attempt?: VaultSendAttempt): Promise<{ txHash: string }>
  balances(vault: CardVault): Promise<VaultBalances>
  /**
   * `blockNumber` is the request's block: `withdraw` takes it once `WITHDRAW_DELAY` seconds passed.
   * `withdrawableAt` is that time in milliseconds since the Unix epoch, from the block's timestamp.
   */
  requestWithdrawal(
    vault: CardVault,
    amount: bigint,
    attempt?: VaultSendAttempt,
  ): Promise<{ txHash: string; blockNumber: BlockNumber; withdrawableAt: number }>
  /**
   * The time of the latest block, in milliseconds since the Unix epoch. The vault checks the
   * withdrawal delay against the time of the block that a transaction reads, and that is this block.
   */
  chainTime(): Promise<number>
  /** Moves the requested amount from the vault to the primary balance. */
  withdraw(
    vault: CardVault,
    requestBlockNumber: BlockNumber,
    attempt?: VaultSendAttempt,
  ): Promise<{ txHash: string }>
  /** A registration with a new salt. The cardholder API grants its commitment. */
  prepareRegistration(vault: CardVault): Promise<PreparedVaultRegistration>
  registrationBody(prepared: PreparedVaultRegistration, grant: VaultGrant): VaultRegistrationBody
}

export interface CardVaultDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** The token of the vault, with the TEE signer set: it sends the calls that move tokens. */
  tokenService: TokenService
  /** The wallet master secret, which the passkey PRF gives on every device of the person. */
  masterSecretKey(): Promise<Fr>
  /** The record element of a card (`hashReapCard` for a Reap card). */
  cardOf(cardId: string): Promise<bigint>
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
    async vaultOf(cardId) {
      const accountSecretKey = deriveAccountSecretKey(await deps.masterSecretKey())
      const token = (await tokenService.getTokenContract()).address
      const vault = await cardVault(
        wallet,
        { cardholder: from, card: await deps.cardOf(cardId), token, registry: deps.registry },
        await vaultKeysOf(accountSecretKey, cardId),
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

    withdraw: (vault, requestBlockNumber, attempt) =>
      sendMovingTokens(vault, withdrawalCall(vault, requestBlockNumber), attempt),

    async prepareRegistration(vault) {
      const registration = await vaultRegistration(vault)
      return {
        json: registrationJson(registration),
        commitment: await vaultCommitment(vault.instance.address.toString(), registration.salt),
      }
    },

    registrationBody: ({ json }, grant) => ({ ...json, grant }),
  }
}
