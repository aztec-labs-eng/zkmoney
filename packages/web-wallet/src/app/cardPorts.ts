/** The card ports of a Page whose profile or build names the card services. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  fixed,
  httpCardholderService,
  DEPLOYED_SANDBOX_KYC_PROOF,
  unavailableCardIdentity,
  unavailableCardVaults,
  type CardholderService,
  type CardPorts,
  type CardVaults,
  type Session,
} from "@obsidion/front-core"
import { registerSponsoredFeePaymentMethod } from "@obsidion/sdk"
import type { CardConfig } from "../config/env"
import { cardControl, type CardControl } from "./cardControl"

type CardVaultModule = typeof import("@obsidion/front-core/card-vault")

/** What the card ports read of the page: the open session. */
export interface CardVaultSource {
  session(): Session | null
}

/** The domain of the card auth key's seed: a new domain gives each account a new key. */
const CARD_AUTH_SEED_DOMAIN = "zkmoney-card/card-auth-key/v1"

/**
 * The 32-byte seed of the open account's card auth key: SHA-256 of the domain, a zero byte and the
 * wallet master secret, which the passkey gives on each device of the person. So each device of
 * the account derives the same key, and none stores it. It refuses when the open account is not
 * `caller`: the key would bind another account.
 */
async function cardAuthSeedOf(source: CardVaultSource, caller: string): Promise<Uint8Array> {
  const session = source.session()
  if (!session?.account) throw new WalletError("account.locked")
  const [user, keys] = await Promise.all([session.account.ready(), session.auth.sessionKeys()])
  if (!keys) throw new WalletError("account.locked")
  if (user.getAddress().toString().toLowerCase() !== caller.toLowerCase())
    throw new WalletError("account.locked", "the open account is not the card caller")
  const domain = new TextEncoder().encode(CARD_AUTH_SEED_DOMAIN)
  const secret = keys.secretKey.toBuffer()
  const input = new Uint8Array(domain.length + 1 + secret.length)
  input.set(domain)
  input.set(secret, domain.length + 1)
  const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", input))
  input.fill(0)
  return seed
}

/**
 * The HTTP adapter over the card services. A build whose services take a stand-in KYC proof (a
 * card sandbox, or a dev tier's dev stand-in) gives that proof as its zkPassport step; any other
 * has no zkPassport step yet. The vault port works where the build names the card addresses and
 * the services are not production: a sandbox pays each vault call with the SponsoredFPC, a dev
 * tier with the deployment's SponsorFPC.
 */
export function httpCardPorts(
  card: CardConfig,
  caller: () => string | undefined,
  source: CardVaultSource,
): CardPorts {
  const control = cardControl(card)
  const cardholder = httpCardholderService(
    { cardholderApiUrl: card.cardholderApiUrl, waitlistUrl: card.waitlistUrl, auth: card.auth },
    {
      fetch: (input, init) => fetch(input, init),
      caller,
      cardAuthSeed: (address) => cardAuthSeedOf(source, address),
    },
  )
  return {
    cardholder: fixed("cardholder", cardholder),
    vaults: fixed(
      "cardVaults",
      card.kycStandIn && card.vault
        ? sessionCardVaults(card, card.vault, cardholder, source, control)
        : unavailableCardVaults(),
    ),
    identity: fixed(
      "cardIdentity",
      card.kycStandIn
        ? { proof: async () => DEPLOYED_SANDBOX_KYC_PROOF }
        : unavailableCardIdentity(),
    ),
    ...(card.tools && { control }),
  }
}

/**
 * The vaults of the open session's account. The first vault call of a session loads the card
 * package and builds the account's vault service. A setup reads the services' public L2 values
 * from the control routes, and refuses a vault the services could not serve.
 */
function sessionCardVaults(
  card: CardConfig,
  addresses: NonNullable<CardConfig["vault"]>,
  cardholder: CardholderService,
  source: CardVaultSource,
  control: CardControl,
): CardVaults {
  const built = new WeakMap<Session, Promise<CardVaults>>()

  const build = async (session: Session): Promise<CardVaults> => {
    const { account, token } = session
    if (!account || !token) throw new WalletError("account.locked")
    // The token and its TEE signer build only once a view wants the assets.
    session.assetsWanted.set(true)
    const [vault, wallet, user, tokenService] = await Promise.all([
      import("@obsidion/front-core/card-vault"),
      session.wallet.ready(),
      account.ready(),
      token.ready(),
      session.teeSigner.ready(),
    ])
    const feePaymentMethod = card.controlBasic
      ? await sponsorFpcOf(session, vault)
      : await registerSponsoredFeePaymentMethod(wallet.pxe)
    const service = vault.createCardVaultService({
      wallet,
      account: user,
      tokenService,
      async masterSecretKey() {
        const keys = await session.auth.sessionKeys()
        if (!keys) throw new WalletError("account.locked")
        return keys.secretKey
      },
      registry: AztecAddress.fromStringUnsafe(addresses.registry),
      cardService: AztecAddress.fromStringUnsafe(addresses.cardServiceAccount),
      feePaymentMethod,
    })
    const keyStorePem = async () => {
      const l2 = await control.l2()
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
      const walletToken = (await tokenService.getTokenContract()).address.toString()
      const differs = [
        !same(l2.registry, addresses.registry) && `registry ${l2.registry}`,
        !same(l2.cardService, addresses.cardServiceAccount) && `card service ${l2.cardService}`,
        !same(l2.token, walletToken) && `token ${l2.token} (this wallet: ${walletToken})`,
      ].filter(Boolean)
      if (differs.length > 0)
        throw new WalletError(
          "card.vaultsUnavailable",
          `the card services use another ${differs.join(
            ", ",
          )}: a vault of this build would not be served`,
        )
      return l2.keyStore.publicKeyPem
    }
    return vault.createCardVaults({
      service,
      cardholder: async () => cardholder,
      keyStorePem,
      db: session.db,
    })
  }

  const vaults = (): Promise<CardVaults> => {
    const session = source.session()
    if (!session) return Promise.reject(new WalletError("account.locked"))
    let open = built.get(session)
    if (!open) {
      open = build(session)
      open.catch(() => built.delete(session))
      built.set(session, open)
    }
    return open
  }

  return {
    read: async (cardId) => (await vaults()).read(cardId),
    setUp: async (cardId) => (await vaults()).setUp(cardId),
    deposit: async (cardId, amount) => (await vaults()).deposit(cardId, amount),
    withdraw: async (cardId, amount) => (await vaults()).withdraw(cardId, amount),
  }
}

/** The deployment's SponsorFPC, registered in the session's PXE. */
async function sponsorFpcOf(session: Session, vault: CardVaultModule) {
  const [contracts, wallet] = await Promise.all([
    session.contractService.ready(),
    session.wallet.ready(),
  ])
  const address = await contracts.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (!address)
    throw new WalletError(
      "card.vaultsUnavailable",
      "the profile names no sponsorFPC to pay vault fees",
    )
  await contracts.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  return vault.sponsorFpcFeePaymentMethod(address, wallet.node)
}
