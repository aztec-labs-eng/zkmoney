// aztec-relay on the running sandbox: the contracts its manifest names are the ones on chain, and the stack's relayer
// runs a relay request made on the ledger.
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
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
import {
  FPCFunderFeePoolAbi,
  FeePoolAbi,
  RelayFunderFeePoolAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import {
  buildRelayParams,
  identifyRelayRequest,
  priceRelay,
  readRelayQuote,
  relayDeadline,
} from "@obsidion/sdk"
import {
  createPublicClient,
  encodeFunctionData,
  http,
  toHex,
  zeroAddress,
  type Address,
} from "viem"
import { foundry } from "viem/chains"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { readServed, servedProfileUrl } from "../scripts/holdings/served"
import { depositRelayBalance } from "../scripts/lib/sandboxRelay"
import { fundedDepositorKey } from "../scripts/lib/sandboxTokenDeposit"
import { createAztecDeploymentWallet } from "../scripts/sandboxDeploymentWallet"

/** The gas limit the suite asks for a sweep of the mock sweeper. */
const SWEEP_GAS_LIMIT = 100_000n
const RELAY_WAIT = { timeout: 120_000, interval: 1_000 }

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
const relayFunder = named(tuple.relayFunder, "relayFunder") as Address
// The deployment's fees, which the l1-observer and the L2 deployer read off the manifest.
const manifest: unknown = await (await fetch(served.oxide.manifestUrl)).json()
const fees = named(
  oxideManifestEntries(manifest).find(
    (entry) => lower(String(entry.portal)) === lower(served.main.portal),
  )?.fees as Record<"fpcBeneficiary" | "feeAsset" | "feePool" | "fpcFunderFeePool", Address>,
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

  it("lists both funders on the FeePool, each paying the wallet's ClaimFPC", async () => {
    const pool = { address: fees.feePool, abi: FeePoolAbi } as const
    const fpcFunder = { address: fees.fpcFunderFeePool, abi: FPCFunderFeePoolAbi } as const
    const funder = { address: relayFunder, abi: RelayFunderFeePoolAbi } as const
    expect({
      token: lower(await l1.readContract({ ...pool, functionName: "TOKEN" })),
      fpcFunderListed: await l1.readContract({
        ...pool,
        functionName: "isListed",
        args: [fees.fpcFunderFeePool],
      }),
      relayFunderListed: await l1.readContract({
        ...pool,
        functionName: "isListed",
        args: [relayFunder],
      }),
      fpcFunderPool: lower(await l1.readContract({ ...fpcFunder, functionName: "FEE_POOL" })),
      fpcFunderPays: lower(await l1.readContract({ ...fpcFunder, functionName: "L2_BENEFICIARY" })),
      relayFunderPool: lower(await l1.readContract({ ...funder, functionName: "FEE_POOL" })),
      relayFunderVault: lower(await l1.readContract({ ...funder, functionName: "RELAY_VAULT" })),
      relayFunderPays: lower(await l1.readContract({ ...funder, functionName: "APP" })),
    }).toEqual({
      token: lower(fees.feeAsset),
      fpcFunderListed: true,
      relayFunderListed: true,
      fpcFunderPool: lower(fees.feePool),
      fpcFunderPays: lower(claimFpc),
      relayFunderPool: lower(fees.feePool),
      relayFunderVault: lower(relayVault),
      relayFunderPays: lower(claimFpc),
    })
    expect(lower(fees.fpcBeneficiary)).toBe(lower(claimFpc))
  })

  it("holds a relay balance for the wallet's ClaimFPC", async () => {
    expect(await relayBalanceOf(AztecAddress.fromStringUnsafe(claimFpc))).toBeGreaterThan(0n)
  })

  it("runs a relay request made on the ledger, and the RelayExecutor records its receipt", async () => {
    const { wallet, from, paymentMethod } = deployer()
    const app = from.getAddress()
    const client = createExtendedL1Client(
      [served.l1RpcUrl],
      await fundedDepositorKey(served.l1RpcUrl),
      foundry,
    )
    const deployed = await client.waitForTransactionReceipt({
      hash: await client.deployContract({ abi: MockSweeperAbi, bytecode: MockSweeperBytecode }),
    })
    const sweeper = named(deployed.contractAddress ?? undefined, "MockSweeper")
    const id = toHex(randomBytes(32))
    const quote = await readRelayQuote(node, l1)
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
