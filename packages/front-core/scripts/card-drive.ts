/**
 * Drives the wallet's card client against a local Card System stack, with the account's real key
 * derivation: an MSK gives the session key, the session key signs the Card API's challenge, and
 * each Card API and Vault API call goes through `CardClient`. It prints each step and exits 1 on
 * the first failure.
 *
 *   cd packages/sdk && CARD_API=http://127.0.0.1:23102 VAULT_API=http://127.0.0.1:23103 \
 *     pnpm exec tsx --conditions source ../front-core/scripts/card-drive.ts
 *
 * The services need `REQUIRE_GEO_HEADER=false`: the edge sets the geo header, and a local stack has
 * no edge. `CARD_MSK` (a field, decimal or 0x hex) fixes the account; a random one is the default.
 * The chain half (Vault creation, deposit, withdrawal) needs the wallet's enclave and PXE: see the
 * sdk's `test/card/cardVault.sandbox.test.ts`.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  cardCommitment,
  cardRequestId,
  publicKeyOf,
  sessionKey,
  signSessionChallenge,
  vaultOfAccount,
} from "../../sdk/src/card"
import { CardClient, cardRefusal } from "../src/card/cardClient"

const env = (name: string, fallback: string) => process.env[name] ?? fallback
const cardApiUrl = env("CARD_API", "http://127.0.0.1:23102")
const vaultApiUrl = env("VAULT_API", "http://127.0.0.1:23103")
const msk = process.env.CARD_MSK ? Fr.fromString(process.env.CARD_MSK) : Fr.random()

const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
  try {
    const out = await run()
    console.log(
      `ok   ${name}`,
      JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? String(v) : v)),
    )
    return out
  } catch (err) {
    console.error(`FAIL ${name}`, cardRefusal(err) ?? err)
    process.exit(1)
  }
}

const key = await sessionKey(msk)
const pub = await publicKeyOf(key)
const client = new CardClient({
  cardApiUrl,
  vaultApiUrl,
  signer: {
    publicKey: { x: pub.x.toString(), y: pub.y.toString() },
    signChallenge: (nonce) => signSessionChallenge(key, nonce),
  },
})

const vault = await vaultOfAccount(msk, 0)
console.log(`MSK ${msk.toString()}`)
console.log(`Vault 0 ${vault.instance.address.toString()}`)

await step("application (none yet)", async () => {
  try {
    return await client.application()
  } catch (err) {
    if (cardRefusal(err)?.status === 404) return { status: "none" }
    throw err
  }
})
await step("apply", () =>
  client.apply({
    firstName: "Local",
    lastName: "Tester",
    birthDate: "1990-01-01",
    email: "local@example.com",
    country: "US",
    address: "1 Main St",
    city: "Austin",
    postalCode: "73301",
  }),
)
const application = await step("application", () => client.application())
if (application.status !== "approved") {
  console.log("The application is not approved yet: run this again, or approve it in fake Rain.")
  process.exit(0)
}
const requestId = await cardRequestId(msk, 0, 0)
const { cardId } = await step("issue card", () => client.issueCard(requestId))
console.log(
  `card commitment ${(
    await cardCommitment(cardId, vault.salt)
  ).toString()} (the Vault holds this after init)`,
)
await step("cards", () => client.cards())
await step("lock", () => client.lock(cardId))
await step("unlock", () => client.unlock(cardId))
await step("registration", () => client.registration(cardId))
await step("vaults", () => client.vaults())
