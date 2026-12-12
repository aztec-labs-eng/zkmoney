/**
 * What the card flow does on chain, as plain values: the account's Vaults, their notes, and each
 * Vault call. The flow holds this port; `openCardChain` builds the real one over the session's
 * wallet, account, token and enclave, and loads the card code only then.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import {
  accountKitOf,
  type CardSessionSigner,
  type CosignBody,
  type RegistrationBody,
  type Session,
} from "@obsidion/front-core/headless"
import type { CardConfig } from "../../card/cardConfig"

/** A sent transaction: its hash once the node took it, and its receipt once it mined. */
export interface SentTx {
  txHash: Promise<string>
  mined: Promise<unknown>
}

/** A Vault's notes as the user's wallet reads them. */
export interface ChainVault {
  address: string
  deposits: bigint
  credit: bigint
  /** The caps in force now: the entry with no end. */
  caps: { perTx: bigint; perDay: bigint } | undefined
  /** The independent withdrawal requests, each with its due time in unix seconds. */
  requests: { amount: bigint; due: bigint }[]
  /** The commitments of the Vault's cards, as `0x` hex. */
  cards: string[]
}

export interface CardChain {
  /** The account's Vaults, found from the MSK on chain. */
  findVaults(): Promise<{ index: number; address: string }[]>
  isCreated(index: number): Promise<boolean>
  read(index: number): Promise<ChainVault>
  /** The id of the issue request of card number `generation` of Vault `index`. */
  requestId(index: number, generation: number): Promise<string>
  create(index: number, args: { cardId: string; perTx: bigint; perDay: bigint }): Promise<SentTx>
  /** The registration body of Vault `index`, its keys sealed to the Manager's key (32 bytes, hex). */
  registration(index: number, managerKey: string): Promise<RegistrationBody>
  deposit(index: number, amount: bigint): Promise<SentTx>
  withdrawCosigned(index: number, cosign: CosignBody): Promise<SentTx>
  requestWithdrawal(index: number, amount: bigint): Promise<SentTx>
  executeWithdrawal(index: number): Promise<SentTx>
  setCaps(index: number, perTx: bigint, perDay: bigint): Promise<SentTx>
  replaceCard(index: number, oldCardId: string, newCardId: string): Promise<SentTx>
}

/** What the real chain port reads of a session. */
export type CardChainSession = Pick<
  Session,
  "wallet" | "contractService" | "account" | "token" | "teeSigner"
> & {
  auth: { getSecretKey(): Promise<Fr | undefined> }
}

export interface OpenedCard {
  chain: CardChain
  sessionSigner: CardSessionSigner
}

/**
 * The card code behind the session: loaded on the first call, once the account is unlocked. The
 * MSK stays inside; the Card System session key is the only key that leaves, as signatures.
 */
export async function openCardChain(
  session: CardChainSession,
  config: CardConfig,
  signal?: AbortSignal,
): Promise<OpenedCard> {
  const msk = await session.auth.getSecretKey()
  if (!msk) throw new WalletError("account.locked", "the card needs the unlocked account")
  const card = await import("@obsidion/sdk/card")
  const { wallet, account, tokenService } = await accountKitOf(session, signal)
  const teeSigner = await session.teeSigner.ready(signal)
  const system = config.system
  const service = new card.CardVaultService(wallet, account, tokenService, teeSigner, msk, {
    batcher: AztecAddress.fromStringUnsafe(system.batcher),
    signerRegistry: AztecAddress.fromStringUnsafe(system.signerRegistry),
    cosignerRegistry: AztecAddress.fromStringUnsafe(system.cosignerRegistry),
    maxNote: BigInt(system.maxNote),
    senders: config.senders.map((sender) => AztecAddress.fromStringUnsafe(sender)),
  })

  const sent = async (
    pending: Promise<{ txHash: Promise<string>; txPromise: Promise<unknown> }>,
  ) => {
    const tx = await pending
    return { txHash: tx.txHash, mined: tx.txPromise }
  }
  const images = config.signerImages.map((image) => BigInt(image))

  const key = await card.sessionKey(msk)
  const pub = await card.publicKeyOf(key)
  const sessionSigner: CardSessionSigner = {
    publicKey: { x: pub.x.toString(), y: pub.y.toString() },
    signChallenge: (nonce) => card.signSessionChallenge(key, nonce),
  }

  const chain: CardChain = {
    async findVaults() {
      const vaults = await service.findVaults()
      return vaults.map((v) => ({ index: v.index, address: v.address.toString() }))
    },
    isCreated: (index) => service.isInitialized(index),
    async read(index) {
      const vault = await service.vault(index)
      const view = await service.read(vault)
      const current = view.caps.find((c) => c.until === card.NEVER)
      return {
        address: vault.address.toString(),
        deposits: view.deposits,
        credit: view.credit,
        caps: current && { perTx: current.perTx, perDay: current.perDay },
        requests: view.requests,
        cards: view.cards
          .filter((c) => c.removedAt === card.NEVER)
          .map((c) => c.commitment.toString()),
      }
    },
    requestId: (index, generation) => card.cardRequestId(msk, index, generation),
    async create(index, args) {
      const vault = await service.vault(index)
      return sent(
        service.init(vault, {
          salt: vault.salt,
          recovery: await service.recoveryPublicKey(),
          perTx: args.perTx,
          perDay: args.perDay,
          images: images.map((image) => new Fr(image)),
          card: await card.cardCommitment(args.cardId, vault.salt),
        }),
      )
    },
    async registration(index, managerKey) {
      const vault = await service.vault(index)
      return {
        vault: vault.address.toString(),
        controller: account.getAddress().toString(),
        salt: vault.salt.toBigInt().toString(),
        keysCiphertext: await card.sealVaultKeys(vault.instance, vault.secretKey, managerKey),
      }
    },
    async deposit(index, amount) {
      return sent(service.deposit(await service.vault(index), amount))
    },
    async withdrawCosigned(index, cosign) {
      return sent(
        service.withdrawCosigned(await service.vault(index), {
          amount: BigInt(cosign.amountUnits),
          expiry: BigInt(cosign.expiry),
          nonce: BigInt(cosign.nonce),
          signature: cosign.signature,
        }),
      )
    },
    async requestWithdrawal(index, amount) {
      return sent(service.requestWithdrawal(await service.vault(index), amount))
    },
    async executeWithdrawal(index) {
      return sent(service.executeWithdrawal(await service.vault(index)))
    },
    async setCaps(index, perTx, perDay) {
      return sent(service.setCaps(await service.vault(index), perTx, perDay))
    },
    async replaceCard(index, oldCardId, newCardId) {
      const vault = await service.vault(index)
      return sent(
        service.replaceCard(
          vault,
          await card.cardCommitment(oldCardId, vault.salt),
          await card.cardCommitment(newCardId, vault.salt),
        ),
      )
    },
  }
  return { chain, sessionSigner }
}
