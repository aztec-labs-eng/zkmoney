/**
 * Headless end-to-end run of the card core against a running local Aztec network and Card System: apply, issue a
 * card, set up the Vault, fund it, wait for the deposit, then fast-withdraw. It drives `createCardClient` only.
 * It starts no network and no service.
 *
 * Run it with `scripts/card-e2e.sh` from the repository root. The environment:
 *
 *   CARD_E2E_HARNESS   Path of a module that exports `open()`, which returns the wallet side (see `Harness`). The
 *                      module owns the token, its TEE signer and the funded account of the run, because they
 *                      belong to the pool that the Card System settles through.
 *   CARD_LEDGER_URL    Ledger API (default http://127.0.0.1:23102). It serves GET /v1/config.
 *   CARD_API_URL       Card API (default http://127.0.0.1:23101).
 *   CARD_SETTLER_URL   Settler (default http://127.0.0.1:23103).
 *   CARD_COUNTRY       Country of the application (default GB).
 *   CARD_E2E_FUND      Cents to deposit (default 5000).
 *   CARD_E2E_WITHDRAW  Cents to withdraw (default 1000).
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../src/obsidion/ObsidionWallet.js"
import {
  type CardAccount,
  CardVaultService,
  cardAuthKeyOf,
  cardAuthKeyPair,
  createCardApi,
  createCardClient,
  registryArtifact,
  testKycProvider,
  vaultArtifact,
} from "../src/card/index.js"
import { Fr as FrValue } from "@aztec-labs/aztec.js/fields"

/** What the harness module gives the run. */
export type Harness = {
  wallet: ObsidionWallet
  account: CardAccount
  msk: Fr
  teeSigner: RegisteredTeeSigner
  /** The Oxide token contract of the program, with its immutables stored. */
  tokenContract(): Promise<Contract>
  /** One token transfer from the user's own balance, in base units. */
  sendToken(to: AztecAddress, amount: bigint): Promise<{ txHash: string }>
  stop?(): Promise<void>
}

const env = (name: string, fallback: string) => process.env[name] ?? fallback
const log = (line: string) => console.log(`[card-e2e] ${line}`)

async function until<T>(
  what: string,
  read: () => Promise<T | undefined>,
  seconds = 300,
): Promise<T> {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error(`Timed out while waiting for ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

async function main() {
  const harnessPath = process.env.CARD_E2E_HARNESS
  if (!harnessPath) throw new Error("Set CARD_E2E_HARNESS to the harness module.")
  const harness: Harness = await (await import(harnessPath)).open()
  try {
    const authKey = await cardAuthKeyPair(await cardAuthKeyOf(harness.msk, new FrValue(0)))
    const api = createCardApi({
      urls: {
        card: env("CARD_API_URL", "http://127.0.0.1:23101"),
        ledger: env("CARD_LEDGER_URL", "http://127.0.0.1:23102"),
        settler: env("CARD_SETTLER_URL", "http://127.0.0.1:23103"),
      },
      auth: async () => authKey,
    })
    const config = await api.config()
    log(`program config: token ${config.token}, registry ${config.registry}`)
    const vaults = new CardVaultService({
      wallet: harness.wallet,
      teeSigner: harness.teeSigner,
      account: harness.account,
      artifact: vaultArtifact(),
      tokenContract: harness.tokenContract,
    })
    await vaults.registerProgram(config, registryArtifact())
    const client = createCardClient({
      api,
      vaults,
      config,
      vaultArtifact: vaultArtifact(),
      msk: harness.msk,
      account: harness.account.getAddress(),
      sendToken: (to, amount) => harness.sendToken(to, amount),
      kyc: testKycProvider(),
      now: () => Math.floor(Date.now() / 1000),
    })

    const country = env("CARD_COUNTRY", "GB")
    if (!(await client.eligibility(country)).eligible)
      throw new Error(`${country} is not eligible.`)
    await client.apply({ phone: "+447700900000", email: "e2e@example.com", country })
    await until("approval", async () =>
      (await api.application())?.status === "approved" ? true : undefined,
    )
    log("application approved")
    const card = await client.issueCard()
    log(`card ${card.cardId} issued`)
    const record = await until("the card record", async () =>
      (await api.cards()).find((c) => c.cardId === card.cardId),
    )
    const vault = await client.setupVault(record)
    log(`vault ${vault.address} deployed and registered`)
    await until("the Settler registration", async () =>
      (await api.cards()).find((c) => c.cardId === card.cardId)?.vault ? true : undefined,
    )

    const fund = BigInt(env("CARD_E2E_FUND", "5000"))
    const funded = await client.fund(fund)
    log(`funded ${fund} cents in ${funded.txHash}`)
    const withdraw = BigInt(env("CARD_E2E_WITHDRAW", "1000"))
    const summary = await until(
      "a withdrawable balance",
      async () => {
        const { summary } = await client.snapshot()
        return summary && summary.availableFunds >= withdraw ? summary : undefined
      },
      900,
    )
    log(`available ${summary.availableFunds} cents, spendable ${summary.totalSpendable} cents`)
    const sent = await client.withdraw(withdraw)
    log(`withdrew ${withdraw} cents in ${sent.txHash}`)
    const after = await until("the withdrawal to settle in the ledger", async () => {
      const { summary: next } = await client.snapshot()
      return next && next.availableFunds <= summary.availableFunds - withdraw ? next : undefined
    })
    log(`available after: ${after.availableFunds} cents`)
    log("OK")
  } finally {
    await harness.stop?.()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
