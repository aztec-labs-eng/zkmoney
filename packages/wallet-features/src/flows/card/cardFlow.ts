/**
 * The card flows of the signerless Card System, on the signed-in session: apply, issue, create and fund the Vault,
 * register it, lock, replace, and withdraw (co-signed, or independently through the exit delay).
 *
 * Every chain step is a real L2 transaction from the user's session: the Vault is a contract on L2, funded from the
 * user's own token balance. Only the account secret derives the Vault's keys and owner secret; the Card System gets
 * only the Vault's and Pocket's privacy keys.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import {
  RAIL_REGISTERED,
  CardVaultService,
  type CardArtifacts,
  type CardDeployment,
} from "@obsidion/sdk"
import {
  WalletError,
  accountKitOf,
  type AccountKit,
  type Page,
  type Session,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import { cardApi, type CardApi } from "./cardApi"
import { cardAuthSeedOf, cardHashOf, vaultSecretsOf, type VaultSecrets } from "./cardKeys"

/** The class IDs this wallet accepts for the card contracts (zkmoney-card `contracts/`, build of 2026-12-15). */
export const CARD_CLASSES = {
  vault: Fr.fromHexString("0x0e3d58651fa457eeb5a05be0acfecc47ae6482ad6a17bc0087ab303fef7567f1"),
  pocket: Fr.fromHexString("0x03304d28e45c2fd492cfe789d249304a83f0db3d773e69bd2fd0f3cf2741ca9d"),
  registry: Fr.fromHexString("0x00c0601a0dedd4960fc01f2f62b623850bb75e8c4f5e5a4f32b74b0da4a14551"),
}

export type CardSession = Session &
  SponsorParts & {
    page: Page & {
      /** The web wallet's auth service: the account secret after a passkey unlock. */
      auth: { getSecretKey(): Promise<Fr | undefined> }
      config: { cardApiUrl?: string; cardCosignerUrl?: string }
    }
  }

/** Everything a card screen needs, built once per session. */
export type CardContext = {
  api: CardApi
  kit: AccountKit
  service: CardVaultService
  secrets: VaultSecrets
  deployment: CardDeployment
  artifacts: CardArtifacts
}

async function fetchArtifacts(apiUrl: string): Promise<CardArtifacts> {
  const get = async (name: string) =>
    loadContractArtifact((await (await fetch(`${apiUrl}/v1/artifacts/${name}`)).json()) as never)
  const artifacts = {
    vault: await get("vault"),
    pocket: await get("pocket"),
    registry: await get("registry"),
  }
  // The Card System serves the code; the wallet trusts only the pinned classes.
  await CardVaultService.checkArtifacts(artifacts, CARD_CLASSES)
  return artifacts
}

export async function openCard(session: CardSession, signal?: AbortSignal): Promise<CardContext> {
  const { cardApiUrl, cardCosignerUrl } = session.page.config
  if (!cardApiUrl || !cardCosignerUrl)
    throw new WalletError("wallet.notReady", "card service not configured")
  const secret = await session.page.auth.getSecretKey()
  if (secret === undefined) throw new WalletError("account.unlockWithPasskey")
  const kit = await accountKitOf(session, signal)
  const api = cardApi({
    apiUrl: cardApiUrl,
    cosignerUrl: cardCosignerUrl,
    seed: await cardAuthSeedOf(secret),
  })
  const config = await api.config()
  const deployment: CardDeployment = {
    token: AztecAddress.fromStringUnsafe(config.token!),
    batcher: AztecAddress.fromStringUnsafe(config.batcher!),
    registry: AztecAddress.fromStringUnsafe(config.registry!),
    settler: AztecAddress.fromStringUnsafe(config.settler!),
  }
  // The token service holds the session's TEE signer.
  const teeSigner = (kit.tokenService as unknown as { getTeeSigner(): never }).getTeeSigner()
  const service = new CardVaultService(kit.wallet, kit.contractService, kit.tokenService, teeSigner)
  await api.session(kit.account.getAddress().toString())
  const secrets = await vaultSecretsOf(secret, 0)
  const artifacts = await fetchArtifacts(cardApiUrl)
  // On a fresh device or a cleared PXE, register the derived Vault and Pocket again (B-FR 21). Registration is
  // idempotent, and a Vault that does not exist yet costs nothing.
  const registry = await kit.wallet.node.getContract(deployment.registry)
  if (registry !== undefined) await service.register(secrets, deployment, artifacts, registry)
  return { api, kit, service, secrets, deployment, artifacts }
}

const sponsorOf = (session: CardSession, c: CardContext) =>
  session.page.sponsors.context({ ...c.kit, session } as never, RAIL_REGISTERED)

/** U-FR 1: apply (the KYC proof reference comes from zkPassport; RI-11) and get a card. */
export async function applyAndIssue(
  c: CardContext,
  kycRef: string,
): Promise<{ issued: true; cardId: string } | { issued: false; status: string }> {
  const applied = await c.api.apply(kycRef)
  if (applied.body.status !== "approved")
    return { issued: false, status: String(applied.body.status) }
  const issued = await c.api.issue()
  const cardId = issued.body.cardId
  if (typeof cardId !== "string" || cardId === "")
    throw new Error("The Card System issued no card.")
  return { issued: true, cardId }
}

/** Creates the Vault and Pocket with the card attached, then registers them with the Card System. */
export async function setUpVault(
  session: CardSession,
  c: CardContext,
  cardId: string,
): Promise<void> {
  const registry = await c.kit.wallet.node.getContract(c.deployment.registry)
  if (registry === undefined) throw new Error("The card registry is not deployed on this network.")
  await c.service.createVault(
    c.kit.account,
    await sponsorOf(session, c),
    c.secrets,
    c.deployment,
    c.artifacts,
    registry,
    await cardHashOf(cardId),
  )
  await register(c, cardId)
}

/** Sends the instances and the privacy keys; never the Vault secret key or the owner secret (NFR 41). */
export async function register(c: CardContext, cardId: string) {
  const { vault, pocket } = await c.service.instances(c.secrets, c.deployment, c.artifacts)
  const privacy = async (secret: Fr) => {
    const k = await deriveKeys(secret)
    return Object.fromEntries(
      [
        "masterNullifierHidingSecretKey",
        "masterIncomingViewingSecretKey",
        "masterOutgoingViewingSecretKey",
        "masterTaggingSecretKey",
        "masterMessageSigningPublicKey",
        "masterFallbackPublicKey",
      ].map((name) => [name, String((k as Record<string, unknown>)[name])]),
    )
  }
  const keys = JSON.stringify({
    vault: JSON.parse(jsonStringify(vault)),
    pocket: JSON.parse(jsonStringify(pocket)),
    vaultKeys: await privacy(c.secrets.vaultSecretKey),
    pocketKeys: await privacy(c.secrets.pocketSecretKey),
  })
  return c.api.register({
    vault: vault.address.toString(),
    pocket: pocket.address.toString(),
    keys,
    cardId,
  })
}

/** U-FR 2: one L2 transfer from the zk.money balance to the Vault. `amount` is in display units. */
export async function fund(session: CardSession, c: CardContext, amount: string) {
  const { vault } = await c.service.instances(c.secrets, c.deployment, c.artifacts)
  return c.service.deposit(vault.address, amount, await sponsorOf(session, c), c.kit.account)
}

/** U-FR 16: the Card System co-signs after it subtracts every open approval and payment owed. */
export async function withdrawNow(session: CardSession, c: CardContext, amountCents: bigint) {
  const res = await c.api.cosign(amountCents, c.kit.account.getAddress().toString())
  if (res.status !== 200)
    throw new WalletError("wallet.notReady", `withdrawal refused: ${String(res.body.error)}`)
  const b = res.body as { nonce: string; expiry: string; signature: string[] }
  return c.service.fastWithdraw(
    c.kit.account,
    await sponsorOf(session, c),
    c.secrets,
    c.deployment,
    c.artifacts,
    {
      amount: amountCents * 10n ** 16n,
      nonce: Fr.fromHexString(b.nonce),
      expiry: BigInt(b.expiry),
      signature: b.signature.map((s) => Fr.fromHexString(s)),
    },
  )
}

/** U-FR 21, step 1: no Card System call. The card locks until the payout. */
export async function requestIndependentWithdrawal(
  session: CardSession,
  c: CardContext,
  amountCents: bigint,
) {
  return c.service.requestExit(
    c.kit.account,
    await sponsorOf(session, c),
    c.secrets,
    c.deployment,
    c.artifacts,
    amountCents * 10n ** 16n,
  )
}

/** U-FR 21, step 2: after `EXIT_DELAY` (25 h). */
export async function payOutIndependentWithdrawal(
  session: CardSession,
  c: CardContext,
  amountCents: bigint,
) {
  return c.service.payoutExit(
    c.kit.account,
    await sponsorOf(session, c),
    c.secrets,
    c.deployment,
    c.artifacts,
    amountCents * 10n ** 16n,
  )
}

/** U-FR 14: a new card on the same Vault. */
export async function replaceCard(session: CardSession, c: CardContext): Promise<string> {
  const res = await c.api.replace()
  const cardId = String(res.body.cardId)
  await c.service.addCard(
    c.kit.account,
    await sponsorOf(session, c),
    c.secrets,
    c.deployment,
    c.artifacts,
    await cardHashOf(cardId),
  )
  return cardId
}

/** The Card System's view of the card: spendable, held, card credit, caps, history and decline reasons. */
export async function cardOverview(c: CardContext) {
  return (await c.api.overview()).body as CardOverview
}

export type CardOverview = {
  application: string | null
  cards: {
    provider_card_id: string
    status: string
    user_locked: boolean
    system_locked: boolean
    provider_locked: boolean
  }[]
  vault: null | {
    address: string
    verified: boolean
    spendable: string
    withdrawable: string
    depositsPending: string
    cardCredit: string
    pendingPurchases: string
    owed: string
    shortfall: string
    exit: { amount: string; recordedAt: string }
  }
  transactions: {
    provider_txn_id: string
    merchant: string | null
    approved: string
    captured: string
    credited: string
    final: boolean
    status: string
    authorized_at: string
  }[]
  declines: { reason: string; amount: string; text: string }[]
}
