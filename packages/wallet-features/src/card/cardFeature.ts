import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  memoryStore,
  type CardConfig,
  type Operations,
  type Page,
  type Service,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { flowCancelled } from "../operations/flowCancelled"
import { createCardCommands, type CardCommands, type CardKyc } from "./cardCommands"
import { openCardContext, type CardContext, type CardContextDeps } from "./cardContext"

export interface CardFeature {
  /** Asks for the card context. The first card screen calls it, so no other screen pays for it. */
  open(): void
  context: Service<CardContext>
  commands: CardCommands
}

export interface CardFeatureDeps {
  config: CardConfig
  fetch: typeof fetch
  page: Pick<Page, "query" | "now" | "prover" | "platform"> & {
    auth: { getSecretKey(): Promise<Fr | undefined> }
  }
  operations: Operations
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  token: Service<TokenService>
  teeSigner: CardContextDeps["teeSigner"]
}

/**
 * The identity proof the program's test verifier accepts. A zkPassport proof replaces it here, in
 * the one place that builds an application's `kyc`; the person hash then comes from the proof's
 * scoped nullifier.
 */
export function testKyc(ctx: CardContext): CardKyc {
  return { kyc: { proof: "test" }, personHash: ctx.vault.keys.authKeyHash.toString() }
}

export function openCardFeature(deps: CardFeatureDeps): CardFeature {
  const { page } = deps
  const wanted = memoryStore(false)
  const context = openCardContext({
    config: deps.config,
    query: page.query,
    fetch: deps.fetch,
    now: page.now,
    secret: () => page.auth.getSecretKey(),
    wallet: deps.wallet,
    account: deps.account,
    token: deps.token,
    teeSigner: deps.teeSigner,
    when: wanted.readonly,
  })
  const commands = createCardCommands({
    context,
    session: { operations: deps.operations, page },
    cancelled: flowCancelled(page.platform),
    kyc: testKyc,
    now: page.now,
  })
  return { open: () => wanted.set(true), context, commands }
}
