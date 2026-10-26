/**
 * A funded L2 account on the live sandbox that burns into the AI call demo's `CallExecutor` under a verified payload
 * and waits for the running relayer. Requires `pnpm sandbox:up`, which deploys the demo (oxide's `ai_call`
 * experiment) beside DAI.
 */
import { expect, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  createPublicClient,
  erc20Abi,
  getAddress,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { extractPinnedOxideEnvTuple, oxideManifestEntries } from "@obsidion/core/oxide"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { buildCallPayload, type OutputCheck } from "@oxide/experiments/ai_call/call_payload.js"
import type { CallProposal } from "@oxide/experiments/ai_call/planner.js"
import type { CuratedToken, Registry } from "@oxide/experiments/ai_call/registry.js"
import { readSandboxLive } from "@oxide/experiments/ai_call/sandbox_interactions.js"
import {
  sandboxRegistry,
  type AiCallSandboxDemo,
} from "@oxide/experiments/ai_call/sandbox_registry.js"
import {
  rpcSimulation,
  verifyProposal,
  type VerifyContext,
} from "@oxide/experiments/ai_call/verifier.js"
import { AiCallToggleSwapAbi } from "@oxide/l1-contracts/abis/AiCallToggleSwap.js"
import { CallExecutorAbi } from "@oxide/l1-contracts/abis/CallExecutor.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { withdrawalExecutionAmount } from "@oxide/oxide-lib/executor.js"
import {
  EcdsaK256AlphaAuthProvider,
  TokenService,
  hasClaimFpcSubscription,
  loadTeeSigner,
} from "../../src/index.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
import { fundOxideDeposit } from "../utils/oxideDeposit.js"
import { shareStackTokenImmutables } from "../utils/oxideTokenSandbox.js"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpcFixture.js"

export const ONE = 10n ** 18n
/** The withdrawal of each call, before fees. */
export const AMOUNT = 50n * ONE
export const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"

export async function liveAiCallSandbox() {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const manifest = await (await fetch(url)).json()
  const entries = oxideManifestEntries(manifest)
  const portal = process.env.OXIDE_PORTAL ?? (entries.at(-1)?.portal as string)
  const entry = entries.find(
    (d) => typeof d.portal === "string" && d.portal.toLowerCase() === portal.toLowerCase(),
  )
  const demo = entry?.aiCallDemo as AiCallSandboxDemo | undefined
  if (!demo || !entry?.callExecutor) throw new Error("The sandbox has no AI call demo")
  const dai = extractPinnedOxideEnvTuple(manifest, { portal }).tuple
  return { dai, demo, executor: getAddress(entry.callExecutor as string) }
}

export type CallOptions = {
  /** The curated token of the output check. */
  output: CuratedToken
  /** The L1 recipient. The default is a new address. */
  recipient?: Address
  /** The registry to verify against. The default is the sandbox registry. */
  registry?: Registry
  /** The values of the protocol's request data, such as an airdrop proof. */
  requestData?: Record<string, unknown>
  /** Use the toggle as the Tier B contract the user named. */
  external?: boolean
  beforeRelay?: () => Promise<void>
}

/** Reads the value that an output check asserts: a view call, an ETH balance, or an ERC-20 balance. */
export async function readOutput(
  client: ReturnType<typeof createPublicClient>,
  check: Pick<OutputCheck, "token" | "account" | "query">,
): Promise<bigint> {
  if (check.query !== "0x") {
    const { data } = await client.call({ to: check.token, data: check.query })
    return data && data.length >= 66 ? BigInt(data.slice(0, 66)) : 0n
  }
  if (check.token === zeroAddress) return client.getBalance({ address: check.account })
  return client.readContract({
    address: check.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [check.account],
  })
}

/**
 * Creates and funds a new L2 account on the live sandbox with `funded` DAI. `callThroughRelayer` verifies a proposal,
 * burns `AMOUNT` into the executor under its payload, and waits for the relayer. Call `stop` at the end.
 */
export async function fundedHarness(funded = 120n * ONE) {
  const { dai, demo, executor } = await liveAiCallSandbox()
  const client = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  shareStackTokenImmutables(client as never, dai)
  const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 40 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const account = await wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
    )
    const { witness } = await makeNameClaimWitness(
      account.getAddress(),
      toBytes(keccak256(toBytes(account.getAddress().toString()))),
      generatePrivateKey(),
    )
    const sponsor = async (): Promise<ClaimSponsorContext> => {
      const base = {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }
      const subscribed = await hasClaimFpcSubscription(
        wallet,
        fixture.fpcAddress,
        fixture.fpcArtifact,
        account.getAddress(),
        rail.railId,
      )
      return subscribed ? base : { ...base, subscribe: { gate: nameClaimGate(witness) } }
    }
    const main = await TokenService.create(
      wallet,
      account,
      AztecAddress.fromStringUnsafe(dai.l2Token),
      await loadTeeSigner(dai.enclaveUrl, dai.portal as Hex, client as never),
    )
    const deposit = await fundOxideDeposit(account.getAddress().toString(), funded)
    await main.claimSweptDeposit({
      inboxIndex: BigInt(deposit.leafIndex),
      amount: BigInt(deposit.amount),
      recipient: account.getAddress(),
      sharedSecretSalt: Fr.fromString(deposit.messageSecret),
    })

    const daiAddress = getAddress(dai.token)
    const sandboxLive = () => readSandboxLive(client as never, daiAddress, demo)
    const registry = sandboxRegistry(daiAddress, demo, await sandboxLive())

    /** Verifies `proposal`, burns into the executor under its payload, and waits for the relayer. */
    const callThroughRelayer = async (proposal: CallProposal, options: CallOptions) => {
      const recipient = options.recipient ?? privateKeyToAccount(generatePrivateKey()).address
      const executorAmount = withdrawalExecutionAmount(AMOUNT, 0n)
      const salt = Fr.random()
      const block = await client.getBlock()
      const ctx: VerifyContext = {
        registry: options.registry ?? registry,
        external: options.external
          ? { address: demo.toggle, abi: AiCallToggleSwapAbi as Abi, origin: "sandbox" }
          : undefined,
        executor,
        asset: { address: daiAddress, symbol: "DAI", decimals: 18 },
        executorAmount,
        outcome: { token: options.output, recipient },
        relayerTip: WITHDRAW_RELAYER_TIP,
        fallbackRelayerTip: WITHDRAW_RELAYER_TIP / 2n,
        fallbackRecipientCommitment: (
          await computeRecipientCommitment(salt, account.getAddress())
        ).toString() as Hex,
        postFreezeFallbackRecipient: recipient,
        deadline: block.timestamp + 7n * 86_400n,
        minGas: 400_000n,
        requestData: options.requestData,
      }
      const verdict = await verifyProposal(rpcSimulation(client as never), proposal, ctx)
      expect(verdict.problems).toEqual([])
      const payload = verdict.payload!
      const { userPayload } = buildCallPayload(payload, executorAmount)

      const fromBlock = await client.getBlockNumber()
      await main.exitToL1PrivateSponsored(
        EthAddress.fromString(recipient),
        AMOUNT.toString(),
        await sponsor(),
        {
          userAccount: account,
          useRawAmount: true,
          proverTip: 0n,
          withdrawal: {
            tuple: dai,
            l1: client as never,
            call: { executor: EthAddress.fromString(executor), userPayload },
          },
        },
      )
      await options.beforeRelay?.()
      const outcome = await vi.waitFor(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          const logs = await client.getLogs({ address: executor, fromBlock })
          const [event] = parseEventLogs({ abi: CallExecutorAbi, logs })
          if (!event) throw new Error("the relayer has not run the call yet")
          return event
        },
        { timeout: 600_000, interval: 10_000 },
      )
      return {
        recipient,
        payload,
        verdict,
        outcome,
        salt,
        fromBlock,
        commitment: ctx.fallbackRecipientCommitment,
      }
    }

    /** Claims the fallback redeposit under `commitment`, and returns its amount. */
    const claimDeposit = async (args: { commitment: Hex; fromBlock: bigint; salt: Fr }) => {
      const [redeposit] = await client.getContractEvents({
        address: dai.portal as Address,
        abi: OxidePortalAbi,
        eventName: "Deposit",
        args: { recipientCommitment: args.commitment },
        fromBlock: args.fromBlock,
      })
      expect(redeposit).toBeDefined()
      await waitForBridgeMessage(node, Fr.fromHexString(redeposit!.args.key!))
      await main.claimSweptDeposit({
        inboxIndex: redeposit!.args.index!,
        amount: redeposit!.args.amount!,
        recipient: account.getAddress(),
        sharedSecretSalt: args.salt,
      })
      return redeposit!.args.amount!
    }

    const stop = () => wallet.stop()
    return {
      client,
      dai: daiAddress,
      demo,
      executor,
      registry,
      sandboxLive,
      main,
      callThroughRelayer,
      claimDeposit,
      stop,
    }
  } catch (err) {
    await wallet.stop()
    throw err
  }
}
