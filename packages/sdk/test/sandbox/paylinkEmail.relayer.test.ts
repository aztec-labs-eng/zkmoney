/**
 * The email flavor of `paylinkSwap.relayer.test.ts`'s DAI claim: an email-locked paylink claimed as
 * DAI through the stablecoin withdrawal executor and the running relayer. The zkJWT proof binds the
 * burn's payout, the executor and the payload naming the recipient, so the payout is fixed first —
 * the order the web wallet follows before its Google popup. The zkJWT prove is the extra cost; its
 * proof is never persisted, so the shared fixture stays bound to its account.
 *
 * Requires `pnpm sandbox:up --no-ticker` in web-wallet, including mock TEE and the real
 * oxide-relayer. Run: pnpm --dir packages/sdk test:paylink-relayer paylinkEmail
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { createPublicClient, fallback, http, keccak256, toBytes, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  TokenService,
  PaylinkService,
  loadTeeSigner,
  paylinkL1Caller,
  stablecoinUserPayload,
  fetchWithdrawalIds,
  readPlainWithdrawalFee,
} from "../../src/index.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  setupTest,
  getChainTimestamp,
  waitForPaylinkDepositMined,
  restoreFetch,
  GOOGLE_CLIENT_ID,
  advanceChain,
} from "../utils/index.js"
import { fundOxideDeposit } from "../utils/relayer/oxideDeposit.js"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpc/claimFpcFixture.js"
import { liveSwapSandbox } from "../utils/relayer/liveSwapSandbox.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"
import { generateZkJwtFixtureForCaller } from "../utils/jwt/generateZkJwtFixture.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/jwt/zkJwtFixtureHelpers.js"
import { OidcKeyRegistryServer } from "../../src/services/oidc/OidcKeyRegistryServer.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"

const __dirname = fileURLToPath(new URL(".", import.meta.url))
const EMAIL = "johnny@obsidion.xyz"

it("account holder claims an email paylink as DAI through the running relayer", async () => {
  const { tuple, portal, token, client, balance } = await liveSwapSandbox()
  const executor = tuple.stablecoinWithdrawalExecutor as Address | undefined
  if (!executor || !tuple.stablecoinWithdrawalSubsidy) {
    throw new Error("Sandbox manifest has no stablecoin withdrawal executor; wipe and redeploy")
  }
  shareStackTokenImmutables(client, tuple)
  const { wallet, node, accounts, contractService, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const tokenAddress = AztecAddress.fromStringUnsafe(tuple.l2Token)
    const broadcasterAddress = AztecAddress.fromStringUnsafe(tuple.l2Broadcaster!)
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
    const createAccount = async () => {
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
      return {
        account,
        token,
        sponsor,
        paylink: new PaylinkService(
          wallet,
          account,
          token,
          contractService,
          registry.address,
          signer,
        ),
      }
    }
    const creator = await createAccount()
    const recipient = await createAccount()

    // The payout first: it is what the proof must name, and the link only needs the vkey.
    const l1Recipient =
      (process.env.E2E_L1_RECIPIENT as `0x${string}` | undefined) ??
      privateKeyToAccount(generatePrivateKey()).address
    const amount = 20n * 10n ** 18n
    const fee = await readPlainWithdrawalFee(client, EthAddress.fromString(executor))
    const withdrawal = { tuple, l1: client, stablecoin: { route: "DAI" as const } }
    const caller = await paylinkL1Caller({
      executor: EthAddress.fromString(executor),
      userPayload: stablecoinUserPayload(EthAddress.fromString(l1Recipient)),
    })
    const proof = await generateZkJwtFixtureForCaller(caller.toString(), {
      persist: false,
      ...(sharedStack() ? { iatSeconds: await getChainTimestamp(node) } : {}),
    })
    expect(Fr.fromHexString(proof.public_inputs[0]!).toBigInt()).toBe(caller.toBigInt())
    await registerFixtureRegistryEntries({
      registryServer,
      contractService,
      wallet,
      oidcKeyRegistryAddress: registry.address,
      registryArtifact: await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.oidcKeyRegistry,
      ),
      deployerAccount: deployer,
      fixture: proof,
    })

    const deposit = await fundOxideDeposit(creator.account.getAddress().toString(), amount)
    await (
      await creator.token.getTokenContract()
    ).methods.store_deposit!(
      new Fr(BigInt(deposit.leafIndex)),
      BigInt(deposit.amount),
      creator.account.getAddress(),
      Fr.fromString(deposit.messageSecret),
    ).simulate({ from: creator.account.getAddress() })
    const link = await creator.paylink.createSponsoredPaylink(
      {
        amount,
        token: tokenAddress,
        masterSecret: Fr.random(),
        email: {
          address: EMAIL,
          registryAddress: registry.address,
          vkeyHash: fixtureVkeyHash(proof),
        },
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt(await getChainTimestamp(node)) + 86400n,
          refundableUntil: 0n,
        },
      },
      creator.sponsor,
    )
    await waitForPaylinkDepositMined(node, link)
    const { zkProof } = toZkProofClaimInput(proof)
    const isClaimed = () => recipient.paylink.isPaylinkClaimed(link)

    // Bound to its recipient, the proof authorizes the same payout to no other address.
    const other = privateKeyToAccount(generatePrivateKey()).address
    await expect(
      recipient.paylink.claimSponsoredPaylinkToL1(
        link,
        EthAddress.fromString(other),
        { proverTip: 0n, withdrawal },
        recipient.sponsor,
        { zkProof },
      ),
    ).rejects.toThrow(/not bound to the withdrawal payout/)
    expect(await isClaimed()).toBe(false)

    const before = await balance(token, l1Recipient)
    const sent = await recipient.paylink.claimSponsoredPaylinkToL1(
      link,
      EthAddress.fromString(l1Recipient),
      { proverTip: 0n, withdrawal },
      recipient.sponsor,
      { zkProof },
    )
    expect(
      await fetchWithdrawalIds(node, TxHash.fromString(sent.txHash), tokenAddress),
    ).toHaveLength(1)
    const effect = await node.getTxEffect(TxHash.fromString(sent.txHash))
    expect(
      effect!.data.publicLogs.some((log) => log.contractAddress.equals(broadcasterAddress)),
    ).toBe(true)
    await expect
      .poll(
        async () => {
          await advanceChain(wallet, deployer, sponsoredFeePaymentMethod)
          return (await balance(token, l1Recipient)) - before
        },
        { timeout: 240_000, interval: 10_000 },
      )
      .toBe(amount - fee - WITHDRAW_RELAYER_TIP)
    expect(await isClaimed()).toBe(true)
  } finally {
    restoreFetch()
    await wallet.stop()
  }
}, 900_000)
