/**
 * Requires `pnpm sandbox:up --no-ticker` with a vault holding (the default), the mock TEE and the
 * real oxide-relayer. Each move is one burn to the `MultiStepExecutor`, sponsored through a
 * ClaimFPC; the relayer releases it, and the route deposits into the other bridge's portal, where
 * the account claims it.
 * Run: pnpm --dir packages/sdk exec vitest run -c vitest.relayer.config.ts test/sandbox/vaultMoves.relayer.test.ts
 */
import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { DA_GAS_PER_FIELD } from "@aztec-labs/constants"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import {
  oxideManifestEntries,
  pinnedHoldings,
  pinnedOxideDeployment,
  type ExecutorHolding,
} from "@obsidion/core/oxide"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { createPublicClient, erc20Abi, fallback, http, keccak256, toBytes } from "viem"
import type { Address, Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  EcdsaK256AlphaAuthProvider,
  HOLDING_ADAPTERS,
  TokenService,
  buildMove,
  encodeWithdrawalMemo,
  hasClaimFpcSubscription,
  loadTeeSigner,
  quoteMove,
  readHoldingRoute,
} from "../../src/index.js"
import type { MoveDirection } from "../../src/index.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
import { fundOxideDeposit } from "../utils/relayer/oxideDeposit.js"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpc/claimFpcFixture.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"

const FUNDED = 20n * 10n ** 18n

const l1 = createPublicClient({
  chain: foundry,
  transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
})

/** The sandbox's vault holdings, as core reads them from the manifest it serves. */
async function sandboxVaults(): Promise<ExecutorHolding[]> {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest: unknown = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const pinned = pinnedOxideDeployment(manifest, {
    portal: process.env.OXIDE_PORTAL ?? entries.at(-1)!.portal,
  })
  const vaults = pinnedHoldings(pinned).holdings.filter(
    (h): h is ExecutorHolding => h.rail === "executor",
  )
  if (!vaults.length) throw new Error("The sandbox serves no vault holding")
  return vaults
}

const vaults = await sandboxVaults()

it.each(vaults.map((h) => [h.id, h] as const))(
  "moves DAI into %s and back through the running relayer",
  async (_, holding) => {
    const baseTuple = holding.base.tuple
    const heldTuple = holding.held.tuple
    const route = await readHoldingRoute(l1, HOLDING_ADAPTERS, holding)
    const { executor } = route.deployment
    shareStackTokenImmutables(l1, baseTuple, heldTuple)
    const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
    try {
      const fixture = await setupClaimFPC(
        wallet,
        accounts[0]!,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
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
      // The first sponsored burn subscribes the account; later ones ride the subscription.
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
      const tokenService = async (tuple: typeof baseTuple) =>
        TokenService.create(
          wallet,
          account,
          AztecAddress.fromStringUnsafe(tuple.l2Token),
          await loadTeeSigner(
            tuple.enclaveUrl,
            tuple.portal as Hex,
            l1 as unknown as Parameters<typeof loadTeeSigner>[2],
          ),
        )
      const base = await tokenService(baseTuple)
      const held = await tokenService(heldTuple)
      const recoveryAccount = privateKeyToAccount(generatePrivateKey()).address
      const balance = (token: Address, holder: Address) =>
        l1.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [holder],
        })

      const funded = await fundOxideDeposit(account.getAddress().toString(), FUNDED)
      await base.claimSweptDeposit({
        inboxIndex: BigInt(funded.leafIndex),
        amount: BigInt(funded.amount),
        recipient: account.getAddress(),
        sharedSecretSalt: Fr.fromString(funded.messageSecret),
      })

      /** The burn's L2 gas and DA gas, read off its block and tx effect. */
      const burnGas = async (txHash: string) => {
        const hash = TxHash.fromString(txHash)
        const receipt = await node.getTxReceipt(hash)
        const block = await node.getBlock(BlockNumber(Number(receipt.blockNumber)))
        const fees = block!.header.globalVariables.gasFees
        const effect = (await node.getTxEffect(hash))!.data
        const da = BigInt(effect.getNumBlobFields() * DA_GAS_PER_FIELD)
        const l2 = (BigInt(receipt.transactionFee!) - da * fees.feePerDaGas) / fees.feePerL2Gas
        return { l2, da }
      }

      /** Burns `amount` into the route and claims the deposit it makes. */
      const move = async (direction: MoveDirection, amount: bigint) => {
        const moving = direction === "in"
        const [sourceTuple, destination] = moving ? [baseTuple, heldTuple] : [heldTuple, baseTuple]
        const nonce = Fr.random().toString() as Hex
        const recoveryMemo = encodeWithdrawalMemo({ vaultMove: { nonce } })
        const quoted = await quoteMove(l1, route, {
          direction,
          amount,
          eth: { chainId: BigInt(await l1.getChainId()) },
          recoveryMemo,
        })
        const secret = Fr.random()
        const recipientCommitment = (
          await computeRecipientCommitment(secret, account.getAddress())
        ).toString() as Hex
        const { operation } = buildMove(route, {
          direction,
          minOut: quoted.minOut,
          conversionMinOut: quoted.conversionMinOut,
          recipientCommitment,
          from: account.getAddress(),
          amount,
          proverTip: 0n,
          relayerTip: quoted.relayerTip,
          recovery: { salt: Fr.random(), account: recoveryAccount },
          recoveryMemo,
        })
        const fromBlock = await l1.getBlockNumber()
        const burn = await (moving ? base : held).exitToL1PrivateSponsored(
          EthAddress.fromString(executor),
          amount.toString(),
          await sponsor(),
          {
            userAccount: account,
            useRawAmount: true,
            proverTip: 0n,
            withdrawal: {
              tuple: sourceTuple,
              l1,
              multiStep: { operation, executor: holding.executor },
            },
          },
        )
        const deposit = await vi.waitFor(
          async () => {
            await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
            const [log] = await l1.getContractEvents({
              address: destination.portal as Address,
              abi: OxidePortalAbi,
              eventName: "Deposit",
              args: { recipientCommitment },
              fromBlock,
            })
            if (!log) throw new Error(`the ${direction} route has not deposited yet`)
            return log
          },
          { timeout: 360_000, interval: 10_000 },
        )
        const release = await l1.getTransactionReceipt({ hash: deposit.transactionHash })
        const gas = await burnGas(burn.txHash)
        console.log(
          `move ${direction} on ${holding.id}: burn L2 gas ${gas.l2}, DA gas ${gas.da}; ` +
            `release gas ${release.gasUsed}, quoted ${quoted.gasUsed} (route ${quoted.routeGas})`,
        )
        expect(await balance(sourceTuple.token as Address, executor)).toBe(0n)
        await waitForBridgeMessage(node, Fr.fromHexString(deposit.args.key!))
        await (moving ? held : base).claimSweptDeposit({
          inboxIndex: deposit.args.index!,
          amount: deposit.args.amount!,
          recipient: account.getAddress(),
          sharedSecretSalt: secret,
        })
        return { quoted, deposited: deposit.args.amount! }
      }

      const mainBefore = await base.getBalance()
      const moveIn = await move("in", FUNDED)
      expect(moveIn.deposited).toBeGreaterThanOrEqual(moveIn.quoted.minOut)
      expect(await held.getBalance()).toBe(moveIn.deposited)
      expect(await base.getBalance()).toBe(mainBefore - FUNDED)

      const moveOut = await move("out", moveIn.deposited)
      expect(moveOut.deposited).toBeGreaterThanOrEqual(moveOut.quoted.conversionMinOut)
      expect(await held.getBalance()).toBe(0n)
      expect(await base.getBalance()).toBe(mainBefore - FUNDED + moveOut.deposited)
    } finally {
      await wallet.stop()
    }
  },
  1_200_000,
)
