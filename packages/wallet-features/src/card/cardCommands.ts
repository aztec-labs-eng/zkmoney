/**
 * What the card screens do: set up the Vault, apply, get a card, fund, withdraw, lock, show the
 * details, and recover. Each command that sends a transaction runs as an `Operation`, so the bell,
 * the tab guard and the boot sweep treat it as any other send. Commands wait for the card context
 * and refresh the queries they change.
 */
import type { ApplicationStatus, Service } from "@obsidion/front-core/headless"
import type { CardDetails, CardTxOptions } from "@obsidion/sdk"
import { runOperation, type FlowCancelled, type RunSession } from "../operations/operations"
import copy from "./card.copy"
import type { CardContext } from "./cardContext"

export type CardTxKind = keyof typeof copy.operations

/** The identity check the application sends. The program's verifier decides what it accepts. */
export interface CardKyc {
  kyc: unknown
  personHash: string
}

export interface CardCommandDeps {
  context: Service<CardContext>
  session: RunSession
  cancelled: FlowCancelled
  /** The proof that goes with an application; today the stand-in the test verifier accepts. */
  kyc(ctx: CardContext): CardKyc
  /** Milliseconds since the epoch. */
  now: () => number
}

export interface CardCommands {
  /** Deploys the Vault when it is not on chain, then gives its keys to the Vault Manager. */
  setup(): Promise<void>
  /** Gives the Vault's keys to the Vault Manager again, as a new device does. */
  reconnect(): Promise<void>
  apply(): Promise<ApplicationStatus>
  /** Issues the card and adds it to the Vault. Returns the card's ID. */
  issueCard(): Promise<string>
  /** Adds an issued card that the Vault does not hold yet, and registers it. */
  registerCard(cardId: string): Promise<void>
  fund(amount: bigint): Promise<void>
  /** A co-signed withdrawal: the Co-signer signs, the account sends. */
  withdraw(amount: bigint): Promise<void>
  /** Starts an independent withdrawal. No card service takes part in the payout. */
  requestExit(amount: bigint): Promise<void>
  completeExit(amount: bigint): Promise<void>
  setCaps(txn: bigint, day: bigint): Promise<void>
  lock(cardId: string): Promise<void>
  unlock(cardId: string): Promise<void>
  /** Cancels the card and issues a new one on the same Vault. Returns the new card's ID. */
  replace(cardId: string): Promise<string>
  details(cardId: string): Promise<CardDetails>
  /** Names the account as the Vault's owner, with the recovery secret of the account secret. */
  recoverOwner(): Promise<void>
}

export function createCardCommands(deps: CardCommandDeps): CardCommands {
  const { session, cancelled } = deps

  /** One Vault transaction as an operation: its hash is saved before the node takes it. */
  async function transact(
    kind: CardTxKind,
    run: (ctx: CardContext, options: CardTxOptions) => Promise<{ txHash: string }>,
  ): Promise<void> {
    const ctx = await deps.context.ready()
    const operationId = `card-${kind}-${deps.now()}`
    await runOperation(
      session,
      cancelled,
      { operationId, flow: "card", summary: copy.operations[kind] },
      async (op) => {
        try {
          return await run(ctx, { operationId, onTxHash: (txHash) => op.sent(txHash) })
        } catch (error) {
          throw ctx.failure(error)
        }
      },
      (result) => result.txHash,
    )
  }

  const refresh = (ctx: CardContext, ...names: (keyof CardContext["queries"])[]) => {
    for (const name of names) ctx.queries[name].refresh()
  }

  const registerKeys = async (ctx: CardContext) => {
    await ctx.client.registerVault(ctx.vault.instance.address.toString(), await ctx.managerKeys())
    refresh(ctx, "vault", "application", "cards")
  }

  async function registerCard(cardId: string): Promise<void> {
    const ctx = await deps.context.ready()
    const { vault } = ctx
    const hash = await ctx.hashOf(cardId)
    const held = await ctx.calls.readCards(vault)
    if (!held.some((h) => h.equals(hash)))
      await transact("addCard", (c, o) => c.calls.addCard(vault, hash, o))
    await ctx.client.registerCard(cardId, hash.toString())
    refresh(ctx, "cards")
  }

  const lockWith = (change: "lock" | "unlock") => async (cardId: string) => {
    const ctx = await deps.context.ready()
    await ctx.client[change](cardId)
    refresh(ctx, "cards")
  }

  return {
    async setup() {
      const ctx = await deps.context.ready()
      if (!(await ctx.isDeployed())) await transact("setup", (c, o) => c.calls.deploy(c.vault, o))
      await registerKeys(ctx)
    },
    async reconnect() {
      await registerKeys(await deps.context.ready())
    },
    async apply() {
      const ctx = await deps.context.ready()
      const { kyc, personHash } = deps.kyc(ctx)
      const { status } = await ctx.client.apply({
        kyc,
        personHash,
        disclosuresAcceptedAt: new Date(deps.now()).toISOString(),
      })
      refresh(ctx, "application")
      return status
    },
    async issueCard() {
      const ctx = await deps.context.ready()
      const { cardId } = await ctx.client.issueCard()
      await registerCard(cardId)
      return cardId
    },
    registerCard,
    async fund(amount) {
      await transact("fund", (c, o) => c.calls.deposit(c.vault, amount, o))
      refresh(await deps.context.ready(), "vault", "chain")
    },
    async withdraw(amount) {
      const ctx = await deps.context.ready()
      const signed = await ctx.client.cosign(amount)
      await transact("withdraw", (c, o) => c.calls.withdraw(c.vault, signed, o))
      refresh(ctx, "vault", "chain")
    },
    async requestExit(amount) {
      await transact("requestExit", (c, o) => c.calls.requestExit(c.vault, amount, o))
      refresh(await deps.context.ready(), "vault", "chain", "cards")
    },
    async completeExit(amount) {
      await transact("completeExit", (c, o) => c.calls.completeExit(c.vault, amount, o))
      refresh(await deps.context.ready(), "vault", "chain")
    },
    async setCaps(txn, day) {
      await transact("caps", (c, o) => c.calls.setCaps(c.vault, txn, day, o))
      refresh(await deps.context.ready(), "vault", "chain")
    },
    lock: lockWith("lock"),
    unlock: lockWith("unlock"),
    async replace(cardId) {
      const ctx = await deps.context.ready()
      const { cardId: next } = await ctx.client.replace(cardId)
      await registerCard(next)
      return next
    },
    async details(cardId) {
      return (await deps.context.ready()).readDetails(cardId)
    },
    async recoverOwner() {
      await transact("recover", (c, o) => c.calls.recoverOwner(c.vault, c.owner, o))
      refresh(await deps.context.ready(), "vault", "chain")
    },
  }
}
