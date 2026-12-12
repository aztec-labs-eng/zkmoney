/**
 * Builds the card client over the open session: its wallet, its account, its token and its enclave signer. The
 * deposit rides the wallet's own sponsored token transfer, with the Vault as the recipient (UFR 6).
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  CardClient,
  WalletError,
  accountKitOf,
  type KycStep,
  type Page,
  type Session,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import { CardVaultService, RAIL_REGISTERED } from "@obsidion/sdk"
import type { CardConfig } from "../../card/cardConfig"

/** The session a card client runs in: the sponsor's parts, the page, and the master secret. */
export type CardSession = Session &
  SponsorParts & {
    page: Page
    auth: { getSecretKey(): Promise<Fr | undefined> }
  }

/**
 * `artifact` is the compiled Vault. `kyc` is the identity step, which the screen shows. A session with no
 * master secret (a visitor, or a locked wallet) throws `wallet.notReady`.
 */
export async function openCardClient(
  session: CardSession,
  config: CardConfig,
  artifact: ContractArtifact,
  kyc: KycStep,
): Promise<CardClient> {
  const msk = await session.auth.getSecretKey()
  if (!msk)
    throw new WalletError(
      "wallet.notReady",
      "the wallet has no master secret to open the card with",
    )
  const kit = await accountKitOf(session)
  const teeSigner = await session.teeSigner.ready()
  const token = await kit.tokenService.getContractAddress()
  const resolveSpendMetadata = await kit.account.makeSpendMetadataResolver()
  const vaults = new CardVaultService(kit.wallet, {
    config: {
      artifact,
      token,
      settlement: AztecAddress.fromStringUnsafe(config.settlement),
      signerRegistry: AztecAddress.fromStringUnsafe(config.signerRegistry),
      cosignerKeyHash: Fr.fromHexString(config.cosignerKeyHash),
      signerImage: Fr.fromHexString(config.signerImage),
      caps: { txn: BigInt(config.caps.txn), day: BigInt(config.caps.day) },
    },
    account: kit.account.getAddress(),
    tokenService: kit.tokenService,
    teeSigner,
    async sendToken(to, amount) {
      const sponsor = await session.page.sponsors.context({ ...kit, session }, RAIL_REGISTERED)
      const sent = await kit.tokenService.sendTokenSponsored(to, amount.toString(), sponsor, {
        useRawAmount: true,
        resolveSpendMetadata,
        userAccount: kit.account,
      })
      return { txHash: sent.txHash }
    },
  })
  return new CardClient({
    config: {
      apiUrl: config.apiUrl,
      cosignerUrl: config.cosignerUrl,
      vaultManagerKey: config.vaultManagerKey,
    },
    msk,
    account: kit.account.getAddress(),
    vaults,
    now: () => Math.floor(session.page.now() / 1000),
    kyc,
  })
}
