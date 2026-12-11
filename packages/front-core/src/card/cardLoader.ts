/**
 * Builds the Card client on demand. The client's code sits behind `import()`, so a screen that never
 * opens the card feature loads none of it.
 */
import type { PasskeySigner } from "./cardApi"
import type { CardClient } from "./cardClient"
import type { VaultChain } from "./vaultChain"

export interface CardDeps {
  /** The User Gateway's origin. */
  gatewayUrl: string
  /** The Vault chain: the Card System's fake L2 in development, or an `AztecVaultChain` the wallet builds. */
  chain: { kind: "fake"; url: string } | { kind: "aztec"; chain: VaultChain }
  /** The account secret (MSK), read when the flow starts. */
  msk: () => Promise<bigint>
  oxideAccount: string
  /** The adapter over the wallet's WebAuthn ceremony. */
  passkey: PasskeySigner
  provider: string
  providerPublicKeyPem?: string
  /** Waits on the Page clock. */
  sleep: (ms: number) => Promise<void>
}

export async function loadCardClient(deps: CardDeps): Promise<CardClient> {
  const [{ CardApi }, { CardClient }, msk] = await Promise.all([
    import("./cardApi"),
    import("./cardClient"),
    deps.msk(),
  ])
  const chain =
    deps.chain.kind === "fake"
      ? new (await import("./fakeL2Chain")).FakeL2Chain(deps.chain.url)
      : deps.chain.chain
  return new CardClient({
    api: new CardApi(deps.gatewayUrl),
    chain,
    msk,
    oxideAccount: deps.oxideAccount,
    passkey: deps.passkey,
    provider: deps.provider,
    providerPublicKeyPem: deps.providerPublicKeyPem,
    sleep: deps.sleep,
  })
}
