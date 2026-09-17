import { fixtureRequest, sharedProgress, sharedStack } from "../../../../scripts/e2e/client.js"
/**
 * The email flavor of `paylinkSwap.relayer.test.ts`: an email-locked paylink claimed as USDC
 * through the running relayer. The zkJWT proof names the burn destination, and on a swap route
 * that is the escrow, so the leg is planned first and the proof is bound to its address — the
 * order the web wallet follows before its Google popup. The zkJWT prove is the extra cost; its
 * proof is never persisted, so the shared fixture stays bound to its account.
 *
 * Requires `pnpm sandbox:up --no-ticker` in web-wallet, including mock TEE and the real
 * oxide-relayer. Run: pnpm --dir packages/sdk test:paylink-relayer paylinkEmailSwap
 */
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { TxHash } from "@aztec/stdlib/tx"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { createPublicClient, fallback, http, keccak256, toBytes } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  TokenService,
  PaylinkService,
  loadTeeSigner,
  SIPABroadcasterContract,
  getSipaBroadcasterArtifact,
  planSwapOnWithdraw,
  readFpcFundingCut,
  SwapOnWithdrawSimulator,
  swapBroadcastCall,
  sendEmptyTxs,
} from "../../src/index.js"
import {
  setupTest,
  getChainTimestamp,
  waitForPaylinkDepositMined,
  restoreFetch,
  GOOGLE_CLIENT_ID,
} from "../utils/index.js"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpcFixture.js"
import { liveSwapSandbox } from "../utils/liveSwapSandbox.js"
import { generateZkJwtFixtureForCaller } from "../utils/generateZkJwtFixture.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/zkJwtFixtureHelpers.js"
import { fetchPublishedWithdrawals } from "@oxide/oxide-client/published_withdrawal.js"
import { OidcKeyRegistryServer } from "../../src/services/OidcKeyRegistryServer.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"

const __dirname = fileURLToPath(new URL(".", import.meta.url))
const EMAIL = "johnny@obsidion.xyz"

it("account holder claims an email paylink as USDC through the running relayer", async () => {
  const {
    tuple,
    portal,
    token,
    broadcaster: broadcasterL2,
    client,
    factory,
    usdc,
    balance,
  } = await liveSwapSandbox()
  const { wallet, node, accounts, contractService, sponsoredFeePaymentMethod } = await setupTest()
  try {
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
    const amount = 20n * 10n ** 18n

    // The leg first: its escrow is what the proof must name, and the link only needs the vkey.
    const l1Recipient =
      (process.env.E2E_L1_RECIPIENT as `0x${string}` | undefined) ??
      privateKeyToAccount(generatePrivateKey()).address
    const deductions = {
      processorTip: 10n ** 17n,
      proverTip: 0n,
      fpcFundingCut: await readFpcFundingCut(client, portal),
    }
    const quote = await new SwapOnWithdrawSimulator(client, {
      swapEscrowFactory: factory,
      operationExecutor: tuple.operationExecutor as `0x${string}`,
      token,
    }).simulate({ output: "USDC", amount, recipient: l1Recipient, deductions })
    expect(quote.amountOut).toBeGreaterThan(0n)
    const plan = planSwapOnWithdraw({
      swapEscrowFactory: factory,
      output: "USDC",
      l1Recipient,
      recoveryAddress: l1Recipient,
      nonce: Fr.random().toString() as `0x${string}`,
      amount,
      ...deductions,
      relayerTip: quote.relayerTip,
    })
    const proof = await generateZkJwtFixtureForCaller(plan.escrow, {
      persist: false,
      ...(sharedStack() ? { iatSeconds: await getChainTimestamp(node) } : {}),
    })
    expect(Fr.fromHexString(proof.public_inputs[0]!).toBigInt()).toBe(
      EthAddress.fromString(plan.escrow).toField().toBigInt(),
    )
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

    const { stdout } = sharedStack()
      ? {
          stdout:
            "DEPOSIT_PARAMS: " +
            JSON.stringify(
              await fixtureRequest("deposit", {
                to: creator.account.getAddress().toString(),
                amount: amount.toString(),
              }),
            ),
        }
      : await promisify(execFile)(
          "pnpm",
          [
            "exec",
            "tsx",
            "scripts/fundSandboxOxideDeposit.ts",
            creator.account.getAddress().toString(),
            amount.toString(),
          ],
          {
            cwd: fileURLToPath(new URL("../../../backend/", import.meta.url)),
            timeout: 240_000,
            maxBuffer: 16 * 1024 * 1024,
          },
        )
    const match = stdout.match(/DEPOSIT_PARAMS: (\{.*\})/)
    if (!match) throw new Error(`Funding returned no deposit parameters: ${stdout.slice(-2000)}`)
    const deposit = JSON.parse(match[1]!)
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
    const broadcasterAddress = AztecAddress.fromStringUnsafe(broadcasterL2)
    const artifact = await getSipaBroadcasterArtifact()
    const instance = await node.getContract(broadcasterAddress)
    if (!instance) throw new Error("Sandbox broadcaster is not deployed")
    await wallet.registerContract(instance, artifact)
    const broadcaster = SIPABroadcasterContract.at(broadcasterAddress, artifact, wallet)
    const { zkProof } = toZkProofClaimInput(proof)
    const tips = { processorTip: deductions.processorTip, proverTip: deductions.proverTip }
    const isClaimed = () => recipient.paylink.isPaylinkClaimed(link)

    // Bound to the escrow, the proof authorizes no other destination — not even the wallet the
    // swap pays out to.
    await expect(
      recipient.paylink.claimSponsoredPaylinkToL1(
        link,
        EthAddress.fromString(l1Recipient),
        tips,
        recipient.sponsor,
        { zkProof },
      ),
    ).rejects.toThrow(/not bound to the withdrawal destination/)
    expect(await isClaimed()).toBe(false)

    const before = await balance(usdc, l1Recipient)
    const sent = await recipient.paylink.claimSponsoredPaylinkToL1(
      link,
      EthAddress.fromString(plan.escrow),
      {
        ...tips,
        teeUnsignedInteractions: [
          swapBroadcastCall(broadcaster, plan, { swapEscrowFactory: factory, dai: token }),
        ],
      },
      recipient.sponsor,
      { zkProof },
    )
    const { withdrawals: published } = await fetchPublishedWithdrawals(
      node,
      TxHash.fromString(sent.txHash),
      tokenAddress,
    )
    expect(published).toHaveLength(1)
    expect(published[0]!.l1Recipient.toString().toLowerCase()).toBe(plan.escrow.toLowerCase())
    expect(published[0]!.amount).toBe(amount)
    expect(published[0]!.processorTip).toBe(deductions.processorTip)
    expect(published[0]!.proverTip).toBe(0n)
    const effect = await node.getTxEffect(TxHash.fromString(sent.txHash))
    expect(
      effect!.data.publicLogs.some((log) => log.contractAddress.equals(broadcasterAddress)),
    ).toBe(true)
    await expect
      .poll(
        async () => {
          if (sharedStack()) await sharedProgress()
          else await sendEmptyTxs(wallet, deployer, 1, sponsoredFeePaymentMethod)
          return (await balance(usdc, l1Recipient)) - before
        },
        { timeout: 240_000, interval: 10_000 },
      )
      .toBe(quote.amountOut)
    expect(await balance(token, plan.escrow)).toBe(0n)
    expect(await isClaimed()).toBe(true)
  } finally {
    restoreFetch()
    await wallet.stop()
  }
}, 900_000)
