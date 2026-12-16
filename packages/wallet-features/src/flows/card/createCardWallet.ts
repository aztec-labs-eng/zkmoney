/**
 * The card feature over a wallet: the entry point that the web wallet's card tab and a Node driver both
 * call. It takes the real pieces of a session, a PXE wallet, the account, its secret, the token and the
 * TEE signer, and the Card System's URLs. It builds the card controller over them. Nothing here fakes
 * the chain, a Vault or a balance.
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { CardApiClient } from "@obsidion/front-core/headless"
import type {
  ObsidionAccount,
  ObsidionWallet,
  RegisteredTeeSigner,
  TokenService,
  VaultVersion,
} from "@obsidion/sdk"
import { createCardChain } from "./cardChain"
import type { CardConfig } from "./cardConfig"
import { createCardController, type CardController } from "./CardController"
import type { CardAuthSigner, CardDeps } from "./cardPorts"
import { alphaBindSigner } from "./cardSigners"

export interface CardWalletArgs {
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** The account's master secret. */
  masterSecret: Fr
  tokenService: Pick<TokenService, "getTokenContract">
  teeSigner: RegisteredTeeSigner
  config: CardConfig
  /** The Vault releases, oldest first: each is an artifact. The last one creates new Vaults. */
  artifacts: readonly ContractArtifact[]
  /** The token's single-move cap. */
  maxNoteAmount(): Promise<bigint>
  /** Signs the card auth bind. Defaults to the alpha account's passkey provider. */
  signer?: CardAuthSigner
  fetch?: typeof fetch
  /** Unix milliseconds. */
  now(): number
  /** The page pace: the flows wait on it while they poll the Card System. */
  pace: { wait(ms: number): Promise<void> }
  nonce(): string
  /** The bell: records the card facts. */
  notify?: CardDeps["notify"]
}

export interface CardWallet {
  controller: CardController
  /** The ports the controller runs over, for a driver that calls a flow of its own. */
  deps: CardDeps
}

export function createCardWallet(args: CardWalletArgs): CardWallet {
  const { config, wallet, account } = args
  const versions = async (): Promise<VaultVersion[]> => {
    const token = await args.tokenService.getTokenContract()
    return args.artifacts.map((artifact, i) => ({
      id: `vault-${i + 1}`,
      artifact,
      config: {
        token: token.address,
        pca: AztecAddress.fromStringUnsafe(config.pca),
        registry: AztecAddress.fromStringUnsafe(config.registry),
        unitsPerCent: BigInt(config.unitsPerCent),
      },
    }))
  }
  const auth =
    args.signer ??
    alphaBindSigner({ account, masterSecret: () => Promise.resolve(args.masterSecret) })
  const deps: CardDeps = {
    api: new CardApiClient({
      accountApiUrl: config.accountApiUrl,
      cardApiUrl: config.cardApiUrl,
      fetch: args.fetch ?? fetch,
      now: args.now,
      nonce: args.nonce,
    }),
    chain: createCardChain({
      wallet,
      account,
      masterSecret: args.masterSecret,
      cardSystem: AztecAddress.fromStringUnsafe(config.cardSystem),
      versions,
      tokenService: args.tokenService,
      teeSigner: args.teeSigner,
      maxNoteAmount: args.maxNoteAmount,
    }),
    auth,
    now: args.now,
    sleep: args.pace.wait.bind(args.pace),
    unitsPerCent: BigInt(config.unitsPerCent),
    ...(args.notify && { notify: args.notify }),
  }
  return { controller: createCardController(deps), deps }
}
