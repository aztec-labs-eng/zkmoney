/**
 * The card flows of the zk.money card (c4-base-1 design): apply, issue, set up the Vault, fund, lock, unlock,
 * withdraw with a co-signature, request an independent withdrawal, and the Vault view. Each flow takes what it needs
 * of the session: the account secret (MSK), and for L2 steps the wallet, the account, the token service and the TEE
 * signer. No flow holds state; the screens re-read the Card System.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ObsidionWallet, TokenService } from "@obsidion/sdk"
import { accountKitOf } from "@obsidion/front-core/headless"
import {
  type CardProgramConfig,
  type CardRow,
  CardSystemClient,
  type CardSystemUrls,
  CardVaultService,
  cardKeyOf,
  cardRefOf,
  cardVaultKeysOf,
  cardVaultOf,
  cardVaultRegistration,
  exitIdOf,
  sealCardRegistration,
  type VaultView,
  type SpendMetadataResolver,
  type RegisteredTeeSigner,
} from "@obsidion/sdk/card"

/** The session parts that every card flow needs. */
export interface CardSession {
  auth: { getSecretKey(): Promise<Fr | undefined> }
  urls: CardSystemUrls
  fetch: typeof fetch
  now: () => number
}

/** The session parts that an L2 step needs as well. */
export interface CardChain {
  wallet: ObsidionWallet
  account: AztecAddress
  tokenService: TokenService
  teeSigner: RegisteredTeeSigner
  /** Spend metadata for the account's own notes (fees or a fund transfer), from the account manager. */
  accountSpendMetadata?: SpendMetadataResolver
}

/** The card chain deps of a signed-in session: its wallet, account, token service and TEE signer, once each is ready. */
export async function cardChainOf(
  session: Parameters<typeof accountKitOf>[0] & {
    teeSigner: { ready(signal?: AbortSignal): Promise<RegisteredTeeSigner> }
  },
  signal?: AbortSignal,
): Promise<CardChain> {
  const kit = await accountKitOf(session, signal)
  return {
    wallet: kit.wallet,
    account: kit.account.getAddress(),
    tokenService: kit.tokenService,
    teeSigner: await session.teeSigner.ready(signal),
    accountSpendMetadata: await kit.account.makeSpendMetadataResolver(),
  }
}

/** The program parameters that `GET /program` of the Card API serves. */
export interface CardProgram {
  config: CardProgramConfig
  /** The Vault Manager's sealing key (base64 SPKI). */
  sealingKey: string
}

export class CardLocked extends Error {
  constructor() {
    super("account.unlockWithPasskey")
  }
}

async function mskOf(session: CardSession): Promise<Fr> {
  const msk = await session.auth.getSecretKey()
  if (msk === undefined) throw new CardLocked()
  return msk
}

export async function cardClientOf(session: CardSession): Promise<CardSystemClient> {
  const key = await cardKeyOf(await mskOf(session))
  return new CardSystemClient(session.urls, key, { fetch: session.fetch, now: session.now })
}

export async function loadCardProgram(session: CardSession): Promise<CardProgram> {
  const response = await session.fetch(`${session.urls.cardApi}/program`)
  if (!response.ok) throw new Error(`the Card System has no program (${response.status})`)
  const body = (await response.json()) as Record<string, string>
  return {
    config: {
      cosigner: Point.fromString(body.cosigner),
      payer: AztecAddress.fromStringUnsafe(body.payer),
      settlement: AztecAddress.fromStringUnsafe(body.settlement),
      token: AztecAddress.fromStringUnsafe(body.token),
      dailyPayCap: BigInt(body.dailyPayCap),
    },
    sealingKey: body.sealingKey,
  }
}

export interface CardApplication {
  fields: Record<string, unknown>
  kycProofHash: string
  /** The disclosures the user accepted, and when (compliance: acceptance record). */
  accepted: string[]
}

export async function applyForCard(
  session: CardSession,
  application: CardApplication,
): Promise<string> {
  const client = await cardClientOf(session)
  const result = await client.apply({
    fields: application.fields,
    kycProofHash: application.kycProofHash,
    disclosures: { accepted: application.accepted, at: new Date(session.now()).toISOString() },
  })
  return result.status
}

/** The live card, issued when the application is approved and no card is live. */
export async function ensureCard(session: CardSession): Promise<CardRow | undefined> {
  const client = await cardClientOf(session)
  const live = (await client.cards()).cards.find(
    (card) => card.status === "active" || card.status === "issuing",
  )
  if (live) return live
  if ((await client.application()).status !== "approved") return undefined
  await client.issueCard()
  return (await client.cards()).cards.find(
    (card) => card.status === "active" || card.status === "issuing",
  )
}

async function vaultServiceOf(session: CardSession, chain: CardChain, program: CardProgram) {
  const msk = await mskOf(session)
  const cardKey = await cardKeyOf(msk)
  const vault = await cardVaultOf(await cardVaultKeysOf(msk, 0), cardKey.keyHash, program.config)
  const service = new CardVaultService(
    chain.wallet,
    chain.account,
    vault,
    program.config,
    chain.teeSigner,
  )
  return { service, vault, cardKey }
}

/**
 * Deploys the account's Vault when it is not on chain, notes the card in it, and registers the card with the Card
 * System. The Card System's Vault Manager gets the Vault's privacy keys sealed to its own key.
 */
export async function setUpCardVault(
  session: CardSession,
  chain: CardChain,
  program: CardProgram,
  cardId: string,
): Promise<string> {
  const { service, vault, cardKey } = await vaultServiceOf(session, chain, program)
  await service.register()
  if (!(await service.isDeployed())) await service.deploy(cardKey.keyHash)
  await service.registerCard(cardRefOf(cardId))
  const registration = await cardVaultRegistration(
    vault,
    cardKey.keyHash,
    program.config,
    chain.account,
  )
  const client = await cardClientOf(session)
  await client.register(cardId, {
    vault: service.address.toString(),
    privacyKeysEnc: await sealCardRegistration(program.sealingKey, JSON.stringify(registration)),
    sender: chain.account.toString(),
  })
  return service.address.toString()
}

/** Funds the Vault from the account's balance in one token transfer (User FR 2). `amount` is in display units. */
export async function fundCardVault(
  session: CardSession,
  chain: CardChain,
  program: CardProgram,
  amount: string,
) {
  const { service } = await vaultServiceOf(session, chain, program)
  return chain.tokenService.sendToken(service.address, amount, {
    resolveSpendMetadata: chain.accountSpendMetadata,
  })
}

export async function cardVaultView(
  session: CardSession,
  chain: Pick<CardChain, "wallet" | "account" | "teeSigner" | "tokenService">,
  program: CardProgram,
): Promise<VaultView> {
  const { service } = await vaultServiceOf(session, chain as CardChain, program)
  return (await cardClientOf(session)).vault(service.address.toString())
}

export async function setCardLock(session: CardSession, cardId: string, locked: boolean) {
  const client = await cardClientOf(session)
  return locked ? client.lock(cardId) : client.unlock(cardId)
}

/** A fast withdrawal: the Card System co-signs within the available funds, and the account sends it. `cents`. */
export async function withdrawFromCard(
  session: CardSession,
  chain: CardChain,
  program: CardProgram,
  cents: bigint,
) {
  const { service } = await vaultServiceOf(session, chain, program)
  const client = await cardClientOf(session)
  const cosigned = await client.cosignWithdrawal(service.address.toString(), {
    amount: cents.toString(),
    recipient: chain.account.toString(),
  })
  const token = await chain.tokenService.getTokenContract()
  return service.withdrawCosigned(cosigned, chain.account, token, chain.accountSpendMetadata)
}

/** An independent withdrawal request: no Labs service takes part, and it pays out 42 days after inclusion. */
export async function requestIndependentWithdrawal(
  session: CardSession,
  chain: CardChain,
  program: CardProgram,
  units: bigint,
  n: number,
) {
  const msk = await mskOf(session)
  const { service } = await vaultServiceOf(session, chain, program)
  return service.requestExit(units, chain.account, await exitIdOf(msk, n))
}

/**
 * Completes an independent withdrawal request once its delay has passed (User FR 20). A request above one token
 * transfer completes in several calls: the Vault keeps the rest as a request with the same time.
 */
export async function completeIndependentWithdrawal(
  session: CardSession,
  chain: CardChain,
  program: CardProgram,
  units: bigint,
  n: number,
) {
  const msk = await mskOf(session)
  const { service } = await vaultServiceOf(session, chain, program)
  const token = await chain.tokenService.getTokenContract()
  return service.completeExit(await exitIdOf(msk, n), units, token, chain.accountSpendMetadata)
}
