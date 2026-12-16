/**
 * The card tab's commands. A command that sends a Vault transaction runs as one Operation, so the
 * bell lists it and the tab stays open while it proves. A command that only calls the Card API runs
 * plain: the Card System does the work.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import {
  checkAddCardCosign,
  checkWithdrawCosign,
  deriveRecoveryKey,
  nextVaultIndex,
  RECOVERY_WINDOW_SECONDS,
  recoveryKeyArg,
  signRecovery,
  type ApplicationRequest,
  type CardRow,
  type Shortfall,
} from "@obsidion/front-core/headless"
import { nextOperationId, type CardVaultHandle, type CardVaultSend } from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation, type OperationHandle } from "../../operations/operations"
import type { CardFeature } from "./openCard"

export interface CardCommands {
  /** Binds the card auth key with a passkey: first use, and again after a passkey change. */
  unlock(signal?: AbortSignal): Promise<void>
  apply(request: ApplicationRequest, correct?: boolean): Promise<void>
  /** Changes the phone and email the provider holds. */
  updateContact(contact: { phone: string; email: string }): Promise<void>
  /** Creates the next Vault with its first funds, in one transaction, and tells the Card System. */
  createVault(input: { amount: bigint; perTxn: bigint; perDay: bigint }): Promise<{ vault: string }>
  issueCard(vault: string): Promise<CardRow>
  /**
   * Adds an issued card to its Vault on the Card System's co-signature, retiring the card it
   * replaces, then registers the Vault.
   */
  addCard(card: CardRow, retire?: CardRow): Promise<void>
  /**
   * For a user who lost every passkey: the recovery key, derived from the account secret, makes this
   * account the cardholder. The change waits for the Vault's delay.
   */
  recover(vault: string): Promise<void>
  addFunds(vault: string, amount: bigint): Promise<void>
  /** A fast withdrawal. A large amount takes several co-signed transactions. */
  withdraw(vault: string, amount: bigint): Promise<void>
  requestExit(vault: string, amount: bigint): Promise<void>
  exitPayout(vault: string, amount: bigint): Promise<void>
  setCaps(vault: string, perTxn: bigint, perDay: bigint): Promise<void>
  repay(vault: string, shortfall: Shortfall, deposit: bigint): Promise<void>
  /** After the account address changed: the new address becomes the cardholder, from the old address. */
  setCardholder(vault: string, next: string): Promise<void>
  setLock(card: CardRow, locked: boolean): Promise<void>
  /** Cancels the card at the provider, issues a new card and adds it to the same Vault. */
  replace(card: CardRow): Promise<void>
  cancel(card: CardRow): Promise<void>
  /** Reports an unauthorized transaction: the card locks at once. */
  reportFraud(card: CardRow): Promise<void>
}

/** The chunks of a withdrawal: each is at most one token note. */
export function withdrawChunks(amount: bigint, maxNote: bigint | undefined): bigint[] {
  if (amount <= 0n) return []
  if (maxNote === undefined || maxNote <= 0n) return [amount]
  const chunks: bigint[] = []
  for (let left = amount; left > 0n; left -= maxNote) chunks.push(left < maxNote ? left : maxNote)
  return chunks
}

type Opened = Awaited<ReturnType<CardFeature["vaults"]["open"]>>

export function cardCommands(feature: CardFeature): CardCommands {
  const { session, vaults, host } = feature
  const cancelled = flowCancelled(host.page.platform)
  const seconds = () => host.chainSeconds()

  /** The Vault of an address the account owns, registered with this PXE. */
  async function vaultOf(
    address: string,
  ): Promise<{ handle: CardVaultHandle; service: Opened["service"] }> {
    const { service, handle } = await vaults.open()
    const found = (await session.vaults.read()).find(
      (v) => v.address.toLowerCase() === address.toLowerCase(),
    )
    if (!found) throw new WalletError("card.vaultUnavailable", address)
    const h = await handle(found.index)
    await service.register(h)
    return { handle: h, service }
  }

  /** One Vault transaction as an Operation. */
  async function vaultTx(
    summary: string,
    send: (opts: Record<string, unknown>, service: Opened["service"]) => Promise<CardVaultSend>,
  ): Promise<void> {
    host.assetsWanted.set(true)
    const account = await host.account?.ready()
    if (!account) throw new WalletError("account.locked")
    const operationId = nextOperationId("send")
    const { service } = await vaults.open()
    await runOperation(
      { operations: host.operations, page: host.page },
      cancelled,
      { operationId, flow: "card", summary },
      async (op: OperationHandle) => {
        const sent = await send(
          {
            operationId,
            kind: "send",
            resolveSpendMetadata: account.makeSpendMetadataResolver(),
            resolveDepositSpendMetadata: account.makeDepositSpendMetadataResolver(),
          },
          service,
        )
        await op.sent(await sent.txHash)
        await sent.txPromise
      },
    )
  }

  const registerBody = (handle: CardVaultHandle) => ({
    vaultSecret: handle.secret.toString(),
    instance: JSON.parse(
      JSON.stringify(handle.instance, (_, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      ),
    ) as unknown,
    keep: true,
  })

  const addCard: CardCommands["addCard"] = async (card, retire) => {
    const { handle, service } = await vaultOf(card.vault)
    // The Vault's public functions need its instance on chain: publish it before the first card.
    if (!(await service.isPublished(handle)))
      await vaultTx("Publish card vault", (opts, svc) => svc.publishInstance(handle, opts))
    const asked = { cardHash: card.cardHash, retire: retire?.cardHash ?? 0n }
    const cosign = checkAddCardCosign(
      asked,
      await session.api().cosignAddCard(card.id, card.vault, retire?.cardHash),
      await seconds(),
    )
    await vaultTx("Add card to vault", (opts, svc) => svc.addCardCosigned(handle, cosign, opts))
    await session.api().registerVault(card.vault, registerBody(handle))
    session.cards.refresh()
  }

  return {
    unlock: (signal) => session.bind(signal),
    async apply(request, correct) {
      await session.api().apply(request, correct)
      session.application.refresh()
    },
    updateContact: (contact) => session.api().updateContact(contact),
    async createVault({ amount, perTxn, perDay }) {
      const found = await session.vaults.read()
      const index = nextVaultIndex(found)
      const { handle } = await vaults.open()
      const vault = await handle(index)
      const account = await host.account?.ready()
      const keys = await host.auth.sessionKeys()
      if (!account || !keys) throw new WalletError("account.locked")
      const recovery = recoveryKeyArg(deriveRecoveryKey(new Uint8Array(keys.secretKey.toBuffer())))
      await vaultTx("Create card vault", (opts, svc) =>
        svc.createAndFund(
          vault,
          { cardholder: account.getAddress(), perTxn, perDay, recovery },
          amount,
          opts,
        ),
      )
      await session.api().announceVault(vault.address.toString(), index)
      session.vaults.refresh()
      return { vault: vault.address.toString() }
    },
    async issueCard(vault) {
      const card = await session.api().issue(vault)
      session.cards.refresh()
      return card
    },
    addCard,
    async addFunds(vault, amount) {
      const { handle } = await vaultOf(vault)
      await vaultTx("Add funds to card", (opts, svc) => svc.addFunds(handle, amount, opts))
      session.summary(vault).refresh()
    },
    async withdraw(vault, amount) {
      const { handle, service } = await vaultOf(vault)
      for (const chunk of withdrawChunks(amount, await service.maxNoteAmount())) {
        const cosign = checkWithdrawCosign(
          chunk,
          await session.api().cosignWithdraw(vault, chunk),
          await seconds(),
        )
        await vaultTx("Withdraw from card", (opts, svc) => svc.withdraw(handle, cosign, opts))
      }
      session.summary(vault).refresh()
    },
    async requestExit(vault, amount) {
      const { handle } = await vaultOf(vault)
      // Retire every card of this Vault on chain. The list comes from the Card System. An independent withdrawal
      // must work while the Card System is down, so with no list it still runs, and retires no card.
      const cards = await session.cards
        .read()
        .then((rows) => rows.filter((c) => c.vault === vault).map((c) => c.cardHash))
        .catch(() => [] as bigint[])
      await vaultTx("Request card withdrawal", (opts, svc) =>
        svc.requestExit(handle, amount, cards, opts),
      )
      session.summary(vault).refresh()
      session.cards.refresh()
    },
    async exitPayout(vault, amount) {
      const { handle, service } = await vaultOf(vault)
      for (const chunk of withdrawChunks(amount, await service.maxNoteAmount()))
        await vaultTx("Take card withdrawal", (opts, svc) => svc.exitPayout(handle, chunk, opts))
      session.summary(vault).refresh()
    },
    async setCaps(vault, perTxn, perDay) {
      const { handle } = await vaultOf(vault)
      await vaultTx("Change card limits", (opts, svc) => svc.setCaps(handle, perTxn, perDay, opts))
      session.summary(vault).refresh()
    },
    async repay(vault, shortfall, deposit) {
      const { handle } = await vaultOf(vault)
      await vaultTx("Repay card shortfall", (opts, svc) =>
        svc.repay(handle, shortfall.record, shortfall.amount, deposit, opts),
      )
      session.summary(vault).refresh()
      session.shortfalls(vault).refresh()
    },
    async setCardholder(vault, next) {
      const { handle } = await vaultOf(vault)
      await vaultTx("Move card to your new account", (opts, svc) =>
        svc.setCardholder(handle, AztecAddress.fromStringUnsafe(next), opts),
      )
      feature.cardholder(vault).refresh()
    },
    async recover(vault) {
      const { handle } = await vaultOf(vault)
      const account = await host.account?.ready()
      const keys = await host.auth.sessionKeys()
      if (!account || !keys) throw new WalletError("account.locked")
      const key = deriveRecoveryKey(new Uint8Array(keys.secretKey.toBuffer()))
      const nonce = BigInt(
        `0x${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("")}`,
      )
      const expiry = BigInt(await seconds()) + BigInt(RECOVERY_WINDOW_SECONDS)
      const newCardholder = account.getAddress()
      const sig = signRecovery(key, {
        vault: handle.address.toBigInt(),
        newCardholder: newCardholder.toBigInt(),
        nonce,
        expiry,
      })
      await vaultTx("Recover card access", (opts, svc) =>
        svc.recover(handle, { newCardholder, nonce, expiry, sig }, opts),
      )
      feature.cardholder(vault).refresh()
    },
    async setLock(card, locked) {
      await session.api().setLock(card.id, locked)
      session.cards.refresh()
    },
    async replace(card) {
      const next = await session.api().replace(card.id)
      session.cards.refresh()
      await addCard(next, card)
    },
    async cancel(card) {
      await session.api().cancel(card.id)
      session.cards.refresh()
    },
    async reportFraud(card) {
      await session.api().reportFraud(card.id)
      session.cards.refresh()
    },
  }
}
