/**
 * Seeds a legacy email-locked escrow on the shared E2E stack, funded by the browser wallet's OWN
 * account, for the browser suite that runs with email paylinks off. Nothing in the wallet creates
 * one any more, so the suite seeds what an older build left behind through the SDK, the way
 * `paylinkEmailSwap.relayer.test.ts` creates its links — but as the wallet's account, rebuilt here
 * from the material the suite reads out of the browser: the cached master secret key and the
 * virtual authenticator's passkey private key (`SoftwareWebauthnKey` signs as that passkey would).
 * The escrow's bound sender is therefore the browser account, and the wallet's own Reclaim path
 * is what refunds it; this process never refunds.
 *
 * Protocol: the first stdin line is the seed request, `{"msk","passkeyPrivateKeyPkcs8",
 * "expectedAddress"}`; events go out as `E2E_EVENT <json>` lines (`seeded`, `status`, `error`);
 * further stdin commands — `status` reports whether the escrow is spent, `exit` ends the process.
 * Runs under the suite's own coordinator identity (the `E2E_*` environment the harness gives it).
 *
 * Run: pnpm --dir packages/sdk exec tsx test/sandbox/legacyEmailEscrow.ts
 */
import { createPrivateKey } from "node:crypto"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { createPublicClient, fallback, http, keccak256, toBytes } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { foundry } from "viem/chains"
import { ZKJWT_VKEY_HASH } from "@obsidion/core/constants"
import {
  DEFAULT_CONTRACTS,
  PaylinkService,
  TokenService,
  encodePaylinkInline,
  loadTeeSigner,
} from "../../src/index.js"
import { OidcKeyRegistryServer } from "../../src/services/OidcKeyRegistryServer.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import {
  GOOGLE_CLIENT_ID,
  getChainTimestamp,
  restoreFetch,
  setupTest,
  waitForPaylinkDepositMined,
} from "../utils/index.js"
import {
  TEST_RAIL_REGISTERED,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import { liveSwapSandbox } from "../utils/liveSwapSandbox.js"
import { fundOxideDeposit } from "../utils/oxideDeposit.js"
import { SoftwareWebauthnKey } from "../utils/softwareWebauthn.js"

const __dirname = fileURLToPath(new URL(".", import.meta.url))
const EMAIL = "friend@example.com"
const AMOUNT = 20n * 10n ** 18n
/** Short enough for the suite to warp past inside the coordinator's two-hour ceiling. */
const CLAIM_WINDOW_SECONDS = 1200n

/** What the suite reads out of the browser to stand in for its wallet here. */
export interface SeedRequest {
  /** The wallet's cached master secret key, hex. */
  msk: string
  /** The virtual authenticator's passkey private key, PKCS#8 base64 as CDP hands it out. */
  passkeyPrivateKeyPkcs8: string
  /** The wallet's own account address; the rebuilt account must derive exactly this. */
  expectedAddress: string
}

export interface SeededLegacyEmailEscrow {
  event: "seeded"
  fragment: string
  secret: string
  fallbackSecret: string
  txHash: string
  /** Display units. */
  amount: string
  email: string
  fromClaimable: number
  untilClaimable: number
  refundableUntil: number
  /** The escrow's bound sender: the browser wallet's account. */
  sender: string
  tokenAddress: string
}

function emit(event: object) {
  process.stdout.write(`E2E_EVENT ${JSON.stringify(event)}\n`)
}

/** The 32-byte P-256 scalar inside a PKCS#8 key. */
function p256Scalar(pkcs8Base64: string): Uint8Array {
  const jwk = createPrivateKey({
    key: Buffer.from(pkcs8Base64, "base64"),
    format: "der",
    type: "pkcs8",
  }).export({ format: "jwk" })
  if (jwk.crv !== "P-256" || !jwk.d) throw new Error("The passkey private key is not a P-256 key")
  const scalar = Buffer.from(jwk.d, "base64url")
  const out = new Uint8Array(32)
  out.set(scalar, 32 - scalar.length)
  return out
}

async function main() {
  const lines = createInterface({ input: process.stdin })
  const first = await new Promise<string | undefined>((done) => {
    lines.once("line", (line) => done(line))
    lines.once("close", () => done(undefined))
  })
  if (!first) throw new Error("No seed request on stdin")
  const request = JSON.parse(first) as SeedRequest

  const { tuple, portal } = await liveSwapSandbox()
  const { wallet, node, accounts, contractService, sponsoredFeePaymentMethod } = await setupTest()
  const tokenAddress = AztecAddress.fromStringUnsafe(tuple.l2Token)
  await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, tokenAddress)
  const signerClient = createPublicClient({
    chain: foundry,
    transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
  }) as unknown as Parameters<typeof loadTeeSigner>[2]
  const signer = await loadTeeSigner(tuple.enclaveUrl, portal, signerClient)

  const deployer = accounts[0]!
  const registryServer = new OidcKeyRegistryServer(
    wallet as unknown as ConstructorParameters<typeof OidcKeyRegistryServer>[0],
    deployer,
    poseidon2Hash([BigInt(await node.getBlockNumber())]).toString(),
    contractService,
  )
  const registry = await registryServer.deployOidcKeyRegistryAndInitialize(GOOGLE_CLIENT_ID)
  // The escrow class the wallet ships; the link names it, and the browser resolves it by that id.
  contractService.overrideArtifact(
    DEFAULT_CONTRACTS.paylinkEmail,
    loadContractArtifact(
      JSON.parse(
        readFileSync(
          resolve(
            __dirname,
            "../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
          ),
          "utf-8",
        ),
      ) as NoirCompiledContract,
    ),
  )

  // The browser wallet's account, rebuilt from its master secret and its passkey: the same
  // derivation the wallet runs, so the address must come out the same.
  const passkey = new SoftwareWebauthnKey(p256Scalar(request.passkeyPrivateKeyPkcs8))
  const account = await wallet.createObsidionAccount(Fr.fromString(request.msk), passkey.provider())
  const address = account.getAddress().toString()
  if (address.toLowerCase() !== request.expectedAddress.toLowerCase()) {
    throw new Error(
      `Rebuilt account ${address} is not the wallet's ${request.expectedAddress}: the master ` +
        "secret or passkey material does not match",
    )
  }

  // The deposit's fee sponsor is this process's own ClaimFPC fixture; the wallet's later refund
  // rides the deployment's rail the account already subscribed to.
  const fixture = await setupClaimFPC(
    wallet,
    deployer,
    sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
  )
  const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
  const { witness } = await makeNameClaimWitness(
    account.getAddress(),
    toBytes(keccak256(toBytes(address))),
    generatePrivateKey(),
  )
  const sponsor: ClaimSponsorContext = {
    fpcAddress: fixture.fpcAddress,
    fpcArtifact: fixture.fpcArtifact,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
    subscribe: { gate: nameClaimGate(witness) },
  }
  const token = await TokenService.create(wallet, account, tokenAddress, signer)
  const paylink = new PaylinkService(
    wallet,
    account,
    token,
    contractService,
    registry.address,
    signer,
  )

  // Funds the escrow takes from this account: a fresh L1 deposit stored in this PXE, so nothing
  // the browser's PXE holds is spent from here.
  const deposit = await fundOxideDeposit(address, AMOUNT)
  await (
    await token.getTokenContract()
  ).methods.store_deposit!(
    new Fr(BigInt(deposit.leafIndex)),
    BigInt(deposit.amount),
    account.getAddress(),
    Fr.fromString(deposit.messageSecret),
  ).simulate({ from: account.getAddress() })

  // A legacy window: refundable only once the claim window has closed.
  const now = BigInt(await getChainTimestamp(node))
  const window = {
    fromClaimable: 0n,
    untilClaimable: now + CLAIM_WINDOW_SECONDS,
    refundableUntil: 0n,
  }
  const link = await paylink.createSponsoredPaylink(
    {
      amount: AMOUNT,
      token: tokenAddress,
      masterSecret: Fr.random(),
      email: {
        address: EMAIL,
        registryAddress: registry.address,
        vkeyHash: Fr.fromString(ZKJWT_VKEY_HASH),
      },
      window,
    },
    sponsor,
  )
  await waitForPaylinkDepositMined(node, link)
  const seeded: SeededLegacyEmailEscrow = {
    event: "seeded",
    fragment: encodePaylinkInline(link),
    secret: link.secret.toString(),
    fallbackSecret: link.fallbackSecret.toString(),
    txHash: link.txHash,
    amount: (AMOUNT / 10n ** 18n).toString(),
    email: EMAIL,
    fromClaimable: Number(window.fromClaimable),
    untilClaimable: Number(window.untilClaimable),
    refundableUntil: Number(window.refundableUntil),
    sender: address,
    tokenAddress: tokenAddress.toString(),
  }
  emit(seeded)

  for await (const line of lines) {
    const command = line.trim()
    if (command === "exit") break
    if (command === "status") emit({ event: "status", spent: await paylink.isPaylinkClaimed(link) })
  }
}

main()
  .then(() => {
    restoreFetch()
    process.exit(0)
  })
  .catch((error: unknown) => {
    emit({ event: "error", message: error instanceof Error ? error.message : String(error) })
    process.exit(1)
  })
