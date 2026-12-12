/**
 * The card's session context: the account's active Vault, the Card System client signed by that
 * Vault's auth key, the Vault calls and the card's queries. It builds once the wallet, account,
 * token and signer are ready, and only while a card screen asks for it, so a session that never
 * opens the card never derives keys or loads the Vault artifact.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import {
  cardQueries,
  createCardClient,
  vaultChainState,
  service,
  type CardClient,
  type CardConfig,
  type CardQueries,
  type QueryFactory,
  type ReadonlyStore,
  type Service,
} from "@obsidion/front-core/headless"
import {
  cardHash,
  CardVaultError,
  CardVaultService,
  decryptCardDetails,
  deployedVaults,
  findCardVaults,
  loadVaultArtifact,
  openCardDetailsSession,
  providerCardIdOf,
  serializeVaultKeys,
  signCardRequest,
  type CardDetails,
  type CardVault,
  type FoundVault,
  type SerializedVaultKeys,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"

export interface CardContext {
  config: CardConfig
  /** The Vault the account uses: its first deployed one, else the first index of the program. */
  vault: CardVault
  /** Every Vault index the device checked, under the current and earlier programs. */
  found: readonly FoundVault[]
  /** The account's own L2 address: the owner a new Vault takes. */
  owner: ReturnType<ObsidionAccount["getAddress"]>
  client: CardClient
  queries: CardQueries
  calls: CardVaultService
  /** Whether the active Vault is on chain now. */
  isDeployed(): Promise<boolean>
  /** The card's hash in the Vault: `poseidon2(provider, card, salt)` with the Vault's salt. */
  hashOf(cardId: string): Promise<Fr>
  /** What the Vault Manager takes to register the Vault. */
  managerKeys(): Promise<SerializedVaultKeys>
  /** Asks the Card API for the card's details and decrypts them with a fresh session secret. */
  readDetails(cardId: string): Promise<CardDetails>
  /** A chain call's failure as the wallet reports it. */
  failure(error: unknown): unknown
}

export interface CardContextDeps {
  config: CardConfig
  query: QueryFactory
  fetch: typeof fetch
  /** Milliseconds since the epoch. */
  now: () => number
  /** The account secret (MSK), or undefined while the session holds none. */
  secret(): Promise<Fr | undefined>
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  token: Service<TokenService>
  teeSigner: Service<NonNullable<ConstructorParameters<typeof CardVaultService>[0]["teeSigner"]>>
  /** Builds only while true. */
  when: ReadonlyStore<boolean>
}

export function openCardContext(deps: CardContextDeps): Service<CardContext> {
  const { config } = deps
  return service(
    "cardContext",
    {
      from: [deps.wallet, deps.account, deps.token, deps.teeSigner],
      when: deps.when,
      retry: { baseMs: 4_000, maxMs: 60_000 },
    },
    async ([wallet, account, token, teeSigner]) => {
      const msk = await deps.secret()
      if (!msk) throw new WalletError("account.unlockFailed", "the card needs the account secret")
      const artifact = await loadVaultArtifact()
      const found = await findCardVaults(wallet.node, artifact, msk, [
        config.program,
        ...config.earlierPrograms,
      ])
      const current = found.filter((v) => v.program === config.program)
      const vault = current.find((v) => v.deployed) ?? current[0]
      if (!vault) throw new WalletError("invariant", "no card Vault index to use")
      const client = createCardClient({
        endpoints: config.endpoints,
        fetch: deps.fetch,
        sign: (method, path, body, ts) =>
          signCardRequest(vault.keys.authKey, method, path, body, ts),
        nowSeconds: () => Math.floor(deps.now() / 1000),
      })
      const calls = new CardVaultService({
        wallet,
        account,
        tokenService: token,
        artifact,
        teeSigner,
      })
      await calls.register(vault)
      return {
        config,
        vault,
        found,
        owner: account.getAddress(),
        client,
        queries: cardQueries(deps.query, client, async () =>
          vaultChainState(await calls.readState(vault)),
        ),
        calls,
        isDeployed: async () => (await deployedVaults(wallet.node, [vault]))[0] ?? false,
        hashOf: (cardId) => cardHash(providerCardIdOf(cardId), vault.keys.cardHashSalt),
        managerKeys: () => serializeVaultKeys(vault),
        async readDetails(cardId) {
          const opened = await openCardDetailsSession(config.providerPublicKey)
          return decryptCardDetails(opened.secret, await client.details(cardId, opened.sessionKey))
        },
        failure: (error) =>
          error instanceof CardVaultError
            ? new WalletError("card.feeUnavailable", error.message, { cause: error })
            : error,
      }
    },
  )
}
