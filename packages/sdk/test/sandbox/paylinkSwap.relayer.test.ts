import { fixtureRequest, sharedProgress, sharedStack } from "../../../../scripts/e2e/client.js"
/**
 * Requires `pnpm sandbox:up --no-ticker` in web-wallet, including mock TEE and the real
 * oxide-relayer. No manual release/deploy calls: only the relayer can deliver the L1 payout.
 * Run: pnpm --dir packages/sdk test:paylink-relayer
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { TxHash } from "@aztec/stdlib/tx"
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
import { setupTest, getChainTimestamp, waitForPaylinkDepositMined } from "../utils/index.js"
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
import { fetchPublishedWithdrawals } from "@oxide/oxide-client/published_withdrawal.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"

it("account holder claims a direct paylink as USDC through the running relayer", async () => {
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
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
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
        paylink: new PaylinkService(wallet, account, token, contractService, undefined, signer),
      }
    }
    const creator = await createAccount()
    const recipient = await createAccount()
    const amount = 20n * 10n ** 18n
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
    expect(quote.amountOut).toBeGreaterThan(0n)
    const before = await balance(usdc, l1Recipient)
    const sent = await recipient.paylink.claimSponsoredPaylinkToL1(
      link,
      EthAddress.fromString(plan.escrow),
      {
        processorTip: deductions.processorTip,
        proverTip: deductions.proverTip,
        teeUnsignedInteractions: [
          swapBroadcastCall(broadcaster, plan, { swapEscrowFactory: factory, dai: token }),
        ],
      },
      recipient.sponsor,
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
          else await sendEmptyTxs(wallet, accounts[0]!, 1, sponsoredFeePaymentMethod)
          return (await balance(usdc, l1Recipient)) - before
        },
        { timeout: 240_000, interval: 10_000 },
      )
      .toBe(quote.amountOut)
    expect(await balance(token, plan.escrow)).toBe(0n)
    expect(await recipient.paylink.isPaylinkClaimed(link)).toBe(true)
  } finally {
    await wallet.stop()
  }
}, 600_000)
