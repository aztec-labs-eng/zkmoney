/**
 * Seeds a legacy email-locked escrow on the shared E2E stack for the browser suite that runs with
 * email paylinks off. Nothing in the wallet creates one any more, so the suite seeds what an older
 * build left behind through the SDK, as `paylinkEmailSwap.relayer.test.ts` does: an SDK account
 * this process owns funds the escrow on the deployment's token and, on request, reclaims it as its
 * sender once the claim window has closed. The wallet under test only ever reads the escrow.
 *
 * Protocol: one `E2E_EVENT <json>` line per event on stdout (`seeded`, `refunded`, `error`);
 * commands on stdin — `refund` reclaims the escrow, `exit` ends the process. Runs under the
 * suite's own coordinator identity (the `E2E_*` environment the harness gives the suite).
 *
 * Run: pnpm --dir packages/sdk exec tsx test/sandbox/legacyEmailEscrow.ts
 */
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
  EcdsaK256AlphaAuthProvider,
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

const __dirname = fileURLToPath(new URL(".", import.meta.url))
const EMAIL = "friend@example.com"
const AMOUNT = 20n * 10n ** 18n
/** Short enough for the suite to warp past inside the coordinator's two-hour ceiling. */
const CLAIM_WINDOW_SECONDS = 1200n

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
  sender: string
  tokenAddress: string
}

function emit(event: object) {
  process.stdout.write(`E2E_EVENT ${JSON.stringify(event)}\n`)
}

async function main() {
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

  const fixture = await setupClaimFPC(
    wallet,
    deployer,
    sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
  )
  const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
  const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
  const account = await wallet.createObsidionAccount(Fr.random(), auth)
  const { witness } = await makeNameClaimWitness(
    account.getAddress(),
    toBytes(keccak256(toBytes(account.getAddress().toString()))),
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

  const deposit = await fundOxideDeposit(account.getAddress().toString(), AMOUNT)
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
    sender: account.getAddress().toString(),
    tokenAddress: tokenAddress.toString(),
  }
  emit(seeded)

  for await (const line of createInterface({ input: process.stdin })) {
    const command = line.trim()
    if (command === "exit") break
    if (command !== "refund") continue
    // The sender's post-expiry reclaim: the branch the contract picks once the window has closed.
    const txHash = await paylink.refundSponsoredPaylink(link, sponsor)
    if (!(await paylink.isPaylinkClaimed(link))) throw new Error("Refund left the escrow unspent")
    emit({ event: "refunded", txHash })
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
