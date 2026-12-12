/**
 * Builds the card client over a real session: the account secret, the account, the token, the
 * enclave signer and the PXE. The Card Vault code (`@obsidion/sdk/card`, which holds the Vault
 * artifact) and the client (`@obsidion/front-core/headless`) load here, so a page that never opens the
 * card tab never fetches them.
 */
import { WalletError } from "@obsidion/core/errors"
import type { CardVaultService } from "@obsidion/sdk/card"
import type { Account } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  nextOperationId,
  type ObsidionWallet,
  type RegisteredTeeSigner,
  type TokenService,
} from "@obsidion/sdk"
import {
  accountKitOf,
  CardClient,
  latestChainSeconds,
  unitsPerCentOf,
  type CardChain,
  type ChainSession,
  type Page,
  type Session,
  type VaultChainState,
  type VaultHandle,
} from "@obsidion/front-core/headless"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation } from "../../operations/operations"
import { cardProgramOf, type CardProgramConfig } from "../../card/cardRoute"

/** The most Vault calls one transaction holds (the sdk's limit). */
const MAX_CALLS_PER_TX = 3

/** The card provider that names a card in its commitment. Must match the Card System's `providerName`. */
export const CARD_PROVIDER = "rain"

/** What the card tab uses of a session. */
export type CardSession = ChainSession &
  Pick<Session, "account" | "token" | "teeSigner" | "operations"> & {
    auth: { getSecretKey(): Promise<Fr | undefined> }
    page: Page & { config: { features: { cardProgram?: CardProgramConfig } } }
  }

/** The tab cannot open: the profile names no Card System, or the session cannot sign. */
export class CardUnavailable extends Error {
  constructor(readonly reason: "no_program" | "no_account" | "locked") {
    super(`card unavailable: ${reason}`)
    this.name = "CardUnavailable"
  }
}

export type { CardProgramConfig }

export interface OpenedCard {
  client: CardClient
  program: CardProgramConfig
}

export async function openCard(session: CardSession, signal?: AbortSignal): Promise<OpenedCard> {
  const program = cardProgramOf(session)
  if (!program) throw new CardUnavailable("no_program")
  if (!session.account || !session.token) throw new CardUnavailable("no_account")
  const [kit, teeSigner, msk] = await Promise.all([
    accountKitOf({ ...session, account: session.account, token: session.token }, signal),
    session.teeSigner.ready(signal),
    session.auth.getSecretKey(),
  ])
  if (!msk) throw new CardUnavailable("locked")
  /** Each write is one user operation, so the bell, the proving gate and the tab guard cover it. */
  const write: CardWrite = (summary, run) =>
    runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId: nextOperationId("send"), flow: "card", summary },
      (op) =>
        run({
          operationId: op.operationId,
          kind: "send",
          onTxHash: (hash) => op.sent(hash),
        }),
      (result) => (Array.isArray(result) ? result.at(-1)?.txHash : result.txHash),
    ).then(() => undefined)
  return await buildCardClient({
    wallet: kit.wallet,
    account: kit.account,
    tokenService: kit.tokenService,
    teeSigner,
    msk,
    program,
    maxNoteUnits: async () => await session.page.chain.currentTxAmountCap.read(),
    chainNow: async () => BigInt(await latestChainSeconds(kit.wallet.node)),
    now: () => Math.floor(session.page.now() / 1000),
    write,
  })
}

/** How a card write runs: as a user operation in a session, or directly in a test. */
export type CardWrite = <T extends { txHash: string } | { txHash: string }[]>(
  summary: string,
  run: (opts: {
    operationId: string
    kind: "send"
    onTxHash: (hash: string) => Promise<void>
  }) => Promise<T>,
) => Promise<void>

/** What the card client needs, apart from a session: a test passes its own. */
export interface CardClientParts {
  wallet: ObsidionWallet
  account: Account
  tokenService: TokenService
  teeSigner: RegisteredTeeSigner
  /** Signs a spend of the account's own notes, for a deposit. Absent: the account makes its own. */
  accountSpendMetadata?: ConstructorParameters<typeof CardVaultService>[4]
  /** The account's master secret: every Vault key derives from it. */
  msk: Fr
  program: CardProgramConfig
  /** The most one token transfer moves, in base units. */
  maxNoteUnits(): Promise<bigint>
  /** The chain's latest block time in unix seconds. */
  chainNow(): Promise<bigint>
  /** The page clock in unix seconds: it times each Card System request. */
  now(): number
  write: CardWrite
}

/** The calls that fit one transaction each. */
function batches<T>(items: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += MAX_CALLS_PER_TX)
    out.push(items.slice(i, i + MAX_CALLS_PER_TX))
  return out
}

export async function buildCardClient(parts: CardClientParts): Promise<OpenedCard> {
  const { program, msk, write, account, tokenService } = parts
  const sdk = await import("@obsidion/sdk/card")
  const accountAddress = account.getAddress().toString()
  const token = await tokenService.fetchTokenInformation()
  const service = new sdk.CardVaultService(
    parts.wallet,
    account,
    tokenService,
    parts.teeSigner,
    parts.accountSpendMetadata,
  )
  const unitsPerCent = unitsPerCentOf(token.decimals)
  // The current program first, then each earlier version: the wallet looks for a Vault under each.
  const versions = [program, ...(program.previous ?? [])].map((v) => ({
    token: tokenService.tokenAddress.toString(),
    settlementAccount: v.settlementAccount,
    registry: v.registry,
    rateCap: BigInt(v.rateCap),
    userChangeDelay: BigInt(v.userChangeDelay),
    exitDelay: BigInt(v.exitDelay),
    perTxnCap: BigInt(v.perTxnCap),
    perDayCap: BigInt(v.perDayCap),
  }))
  const plans = new Map<string, Awaited<ReturnType<typeof sdk.planVault>>>()
  const planOf = (v: VaultHandle) => {
    const plan = plans.get(v.address)
    if (!plan) throw new WalletError("invariant", `card: no plan for the Vault ${v.address}`)
    return plan
  }

  const chain: CardChain = {
    unitsPerCent,
    maxNoteUnits: parts.maxNoteUnits,
    chainNow: parts.chainNow,
    versions: versions.length,
    async vaultAt(index, version = 0) {
      const keys = await sdk.deriveCardKeys(msk, index)
      const plan = await sdk.planVault({
        artifact: sdk.CardVaultContractArtifact,
        keys,
        account: accountAddress,
        program: versions[version] ?? versions[0]!,
      })
      plans.set(plan.address, plan)
      return {
        index,
        address: plan.address,
        account: accountAddress,
        registration: () => sdk.registrationBody(plan),
        sign: (method, path, body, time) => sdk.signRequest(keys.apiKey, method, path, body, time),
        cardSalt: (cardId) => sdk.deriveCardSalt(msk, index, cardId).toString(),
        commitment: async (cardId, salt) =>
          (await sdk.cardCommitment(CARD_PROVIDER, cardId, Fr.fromHexString(salt))).toString(),
      }
    },
    isDeployed: (v) => service.isDeployed(planOf(v)),
    registerLocally: (v) => service.register(planOf(v), [program.operatorAccount]),
    deploy: (v) => write("Set up your card", (o) => service.deploy(planOf(v), o)),
    readState: (v): Promise<VaultChainState> => service.readState(planOf(v)),
    fund: (v, units) => write("Add funds to your card", (o) => service.fund(planOf(v), units, o)),
    setCard: (v, commitment) =>
      write("Attach your card", (o) => service.setCard(planOf(v), Fr.fromHexString(commitment), o)),
    requestCaps: (v, perTxn, perDay) =>
      write("Change card limits", (o) => service.requestCaps(planOf(v), perTxn, perDay, o)),
    requestController: (v, to) =>
      write("Change card owner", (o) => service.requestController(planOf(v), to, o)),
    requestExit: (v, units) =>
      write("Request a slow withdrawal", (o) => service.requestExit(planOf(v), units, o)),
    cancelExit: (v) => write("Cancel a slow withdrawal", (o) => service.cancelExit(planOf(v), o)),
    // One operation for each transaction: an operation takes one hash, and a later transaction needs its own.
    exit: async (v, amounts) => {
      for (const batch of batches(amounts)) {
        await write("Withdraw from your card", (o) => service.exit(planOf(v), batch, o))
      }
    },
    withdraw: async (v, chunks) => {
      for (const batch of batches(chunks)) {
        await write("Withdraw from your card", (o) =>
          service.withdraw(
            planOf(v),
            batch.map((c) => ({ ...c })),
            o,
          ),
        )
      }
    },
    recover: (v, to) =>
      write("Recover your card", (o) => service.recover(planOf(v), to, Fr.random(), o)),
  }

  const client = new CardClient({
    chain,
    cardApiUrl: program.cardApiUrl,
    account: accountAddress,
    now: parts.now,
  })
  return { client, program }
}
