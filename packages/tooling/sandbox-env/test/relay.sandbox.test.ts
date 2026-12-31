// aztec-relay on the running sandbox: the contracts its manifest names are the ones on chain, and the stack's relayer
// runs a relay request made on the ledger.
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import {
  MockSweeperAbi,
  MockSweeperBytecode,
  RelayExecutorAbi,
  RelayVaultAbi,
} from "@aztec-relay/l1-contracts"
import { toRequestRelayCall } from "@aztec-relay/relay-lib"
import {
  RelayLedgerContract,
  ensureContractRegisteredInPXE,
  getRelayLedgerArtifact,
} from "@obsidion/contracts"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import { FeeSplitterAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  buildRelayParams,
  claimBaseFee,
  identifyRelayRequest,
  priceRelay,
  readRelayQuote,
  relayDeadline,
  waitForSandboxL1ToL2Message,
} from "@obsidion/sdk"
import { PORTAL_CONSTANT_SECRET } from "@oxide/oxide-lib/oxide_constants.gen.js"
import {
  createPublicClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Address,
} from "viem"
import { foundry } from "viem/chains"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { readServed, servedProfileUrl } from "../scripts/holdings/served"
import {
  creditRelayBalance,
  depositRelayBalance,
  feeAssetTokens,
  mined,
} from "../scripts/lib/sandboxRelay"
import { fundedDepositorKey } from "../scripts/lib/sandboxTokenDeposit"
import { createAztecDeploymentWallet } from "../scripts/sandboxDeploymentWallet"

/** The gas limit the suite asks for a sweep of the mock sweeper. */
const SWEEP_GAS_LIMIT = 100_000n
const RELAY_WAIT = { timeout: 120_000, interval: 1_000 }
const FEE_JUICE_PORTAL_ABI = parseAbi([
  "event DepositToAztecPublic(bytes32 indexed to, uint256 amount, bytes32 secretHash, bytes32 key, uint256 index)",
])

/** A field the stack must serve. */
function named<T>(value: T | undefined, field: string): T {
  if (value === undefined) throw new Error(`the sandbox serves no ${field}`)
  return value
}
const lower = (value: string) => value.toLowerCase()

const served = await readServed(servedProfileUrl())
// The relay contracts as the wallet reads them off its pinned bridge.
const { tuple } = served.main
const relayLedger = named(tuple.relayLedger, "relayLedger")
const relayVault = named(tuple.relayVault, "relayVault") as Address
const relayExecutor = named(tuple.relayExecutor, "relayExecutor") as Address
const oxideWithdrawer = named(tuple.oxideWithdrawer, "oxideWithdrawer") as Address
// The deployment's fees, which the l1-observer and the L2 deployer read off the manifest.
const manifest: unknown = await (await fetch(served.oxide.manifestUrl)).json()
const fees = named(
  oxideManifestEntries(manifest).find(
    (entry) => lower(String(entry.portal)) === lower(served.main.portal),
  )?.fees as Record<"fpcBeneficiary" | "feeAsset" | "feeSplitter", Address>,
  "fees",
)
const claimFpc = named(served.contracts.contracts.claimFpc?.address, "ClaimFPC")

const l1 = createPublicClient({ chain: foundry, transport: http(served.l1RpcUrl) })
const node = createAztecNodeClient(served.nodeUrl)
const ledgerAddress = AztecAddress.fromStringUnsafe(relayLedger)
const stateDir = mkdtempSync(join(tmpdir(), "sandbox-relay-"))
let l2: Awaited<ReturnType<typeof createAztecDeploymentWallet>> | undefined
const deployer = () => named(l2, "L2 wallet")
const ledger = async () =>
  RelayLedgerContract.at(ledgerAddress, await getRelayLedgerArtifact(), deployer().wallet)

/** What `app` can still spend on relays, as the ledger holds it. */
async function relayBalanceOf(app: AztecAddress): Promise<bigint> {
  const { result } = await (await ledger()).methods
    .balance_of(app)
    .simulate({ from: deployer().from.getAddress() })
  return BigInt(result as bigint)
}

/** The fee juice that `owner` holds. */
async function feeJuiceOf(owner: AztecAddress): Promise<bigint> {
  const { result } = await FeeJuiceContract.withWallet(deployer().wallet)
    .methods.balance_of_public(owner)
    .simulate({ from: deployer().from.getAddress() })
  return BigInt(result as bigint)
}

/** An L1 account of its own, with ETH for gas. */
const fundedL1Client = async () =>
  createExtendedL1Client([served.l1RpcUrl], await fundedDepositorKey(served.l1RpcUrl), foundry)

beforeAll(async () => {
  l2 = await createAztecDeploymentWallet(node, { dataDirectory: join(stateDir, "pxe") })
  await ensureContractRegisteredInPXE(l2.wallet.pxe, node, ledgerAddress, getRelayLedgerArtifact)
})

afterAll(async () => {
  await l2?.wallet.stop()
  rmSync(stateDir, { recursive: true, force: true })
})

describe("aztec-relay on the sandbox", () => {
  it("names a RelayVault of its executor, its ledger and the node's rollup", async () => {
    const rollup = (await node.getL1ContractAddresses()).rollupAddress.toString()
    const vault = { address: relayVault, abi: RelayVaultAbi } as const
    expect({
      executor: lower(await l1.readContract({ ...vault, functionName: "EXECUTOR" })),
      ledger: lower(await l1.readContract({ ...vault, functionName: "LEDGER" })),
      vaultRollup: lower(await l1.readContract({ ...vault, functionName: "ROLLUP" })),
      feeAsset: lower(await l1.readContract({ ...vault, functionName: "AZTEC" })),
      executorRollup: lower(
        await l1.readContract({
          address: relayExecutor,
          abi: RelayExecutorAbi,
          functionName: "ROLLUP",
        }),
      ),
    }).toEqual({
      executor: lower(relayExecutor),
      ledger: lower(relayLedger),
      vaultRollup: lower(rollup),
      feeAsset: lower(fees.feeAsset),
      executorRollup: lower(rollup),
    })
    expect(await l1.getCode({ address: oxideWithdrawer })).toMatch(/^0x.+/)
  })

  it("names a ledger of the class the wallet registers, bound to its vault", async () => {
    const instance = await node.getContract(ledgerAddress)
    expect({
      classId: instance?.currentContractClassId.toString(),
      vault: instance?.immutablesHash.toBigInt(),
    }).toEqual({
      classId: (await getContractClassFromArtifact(await getRelayLedgerArtifact())).id.toString(),
      vault: BigInt(relayVault),
    })
  })

  it("names a FeeSplitter that pays the wallet's ClaimFPC through the vault", async () => {
    const feeSplitter = { address: fees.feeSplitter, abi: FeeSplitterAbi } as const
    expect({
      feeAsset: lower(await l1.readContract({ ...feeSplitter, functionName: "FEE_ASSET" })),
      vault: lower(await l1.readContract({ ...feeSplitter, functionName: "RELAY_VAULT" })),
      fpc: lower(await l1.readContract({ ...feeSplitter, functionName: "FPC" })),
    }).toEqual({
      feeAsset: lower(fees.feeAsset),
      vault: lower(relayVault),
      fpc: lower(claimFpc),
    })
    expect(lower(fees.fpcBeneficiary)).toBe(lower(claimFpc))
  })

  it("splits the FeeSplitter's AZTEC into the ClaimFPC's relay balance and fee juice", async () => {
    const { wallet, from, paymentMethod } = deployer()
    const fpc = AztecAddress.fromStringUnsafe(claimFpc)
    const client = await fundedL1Client()
    const feeSplitter = { address: fees.feeSplitter, abi: FeeSplitterAbi } as const
    const tokens = await feeAssetTokens(client, node)
    await tokens.mint(fees.feeSplitter)
    const held = await tokens.getL1TokenBalance(fees.feeSplitter)
    const relayAmount =
      (held * (await l1.readContract({ ...feeSplitter, functionName: "RELAY_BPS" }))) / 10_000n
    const before = { relay: await relayBalanceOf(fpc), feeJuice: await feeJuiceOf(fpc) }

    const receipt = await mined(
      client,
      await client.writeContract({ ...feeSplitter, functionName: "split" }),
    )
    expect(await tokens.getL1TokenBalance(fees.feeSplitter)).toBe(0n)

    // Each deposit reaches the ClaimFPC only once its message is consumed on the L2.
    const sender = { from: from.getAddress(), fee: { paymentMethod } }
    await creditRelayBalance({
      node,
      nodeUrl: served.nodeUrl,
      l2: { wallet, from, paymentMethod },
      relay: { relayLedger },
      receipt,
    })
    const [deposit] = parseEventLogs({ abi: FEE_JUICE_PORTAL_ABI, logs: receipt.logs })
    const { amount, key, index } = named(deposit, "fee juice deposit").args
    await waitForSandboxL1ToL2Message(node, Fr.fromHexString(key), {
      timeoutSeconds: 5 * 60,
      nodeUrl: served.nodeUrl,
    })
    await FeeJuiceContract.withWallet(wallet)
      .methods.claim(fpc, amount, new Fr(PORTAL_CONSTANT_SECRET), index)
      .send(sender)

    expect({
      relay: (await relayBalanceOf(fpc)) - before.relay,
      feeJuice: (await feeJuiceOf(fpc)) - before.feeJuice,
    }).toEqual({ relay: relayAmount, feeJuice: held - relayAmount })
  })

  it("holds a relay balance for the wallet's ClaimFPC", async () => {
    expect(await relayBalanceOf(AztecAddress.fromStringUnsafe(claimFpc))).toBeGreaterThan(0n)
  })

  it("runs a relay request made on the ledger, and the RelayExecutor records its receipt", async () => {
    const { wallet, from, paymentMethod } = deployer()
    const app = from.getAddress()
    const client = await fundedL1Client()
    const deployed = await client.waitForTransactionReceipt({
      hash: await client.deployContract({ abi: MockSweeperAbi, bytecode: MockSweeperBytecode }),
    })
    const sweeper = named(deployed.contractAddress ?? undefined, "MockSweeper")
    const id = toHex(randomBytes(32))
    const quote = await readRelayQuote(node, { l1, claimBaseFee: () => claimBaseFee(l1) })
    const params = buildRelayParams(
      {
        to: sweeper,
        data: encodeFunctionData({ abi: MockSweeperAbi, functionName: "sweep", args: [id] }),
      },
      {
        gasLimit: SWEEP_GAS_LIMIT,
        price: priceRelay(quote.inputs, { waitsForProof: false, withLatencyTip: false }),
        deadline: relayDeadline(quote.chainNow),
      },
    )
    const { requestId, maxCost } = identifyRelayRequest(app, params)
    // The ledger holds a request's max cost out of its app's balance.
    await depositRelayBalance({
      client,
      node,
      nodeUrl: served.nodeUrl,
      l2: { wallet, from, paymentMethod },
      relay: { relayLedger, relayVault },
      app,
      amount: maxCost,
    })

    const { method, args } = toRequestRelayCall(params)
    await (await ledger()).methods[method](...args).send({ from: app, fee: { paymentMethod } })

    await vi.waitFor(async () => {
      const [relayer] = await l1.readContract({
        address: relayExecutor,
        abi: RelayExecutorAbi,
        functionName: "receipts",
        args: [requestId],
      })
      expect(relayer).not.toBe(zeroAddress)
    }, RELAY_WAIT)
    expect(
      await l1.readContract({
        address: sweeper,
        abi: MockSweeperAbi,
        functionName: "swept",
        args: [id],
      }),
    ).toBe(true)
  })
})
