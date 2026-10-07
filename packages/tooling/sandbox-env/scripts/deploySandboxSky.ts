/**
 * Deploys Sky savings beside the sandbox's DAI deployment, laid out as staging's: mock USDS, DaiUsds and sUSDS, an
 * sUSDS portal with zk-sUSDS and its Broadcaster, the SkyWithdrawalExecutor that redeems the portal's withdrawals to
 * DAI, and the SkyEscrowFactory that moves funds between the two portals. Adds the `sky` manifest entry, names the
 * factory on the DAI entry and writes the Sky enclave's env file. A live Sky deployment is kept.
 *
 *   pnpm oxide:sandbox:deploy-sky
 */
import { resolve } from "path"
import { fileURLToPath } from "url"
import { EthAddress as AztecEthAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { EthAddress } from "@aztec/foundation/eth-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { OxideTokenContract, getHardcodedArtifact } from "@obsidion/contracts"
import {
  TestERC20Abi,
  TestERC20Bytecode,
  WithdrawalSubsidyAbi,
  deployOxidePortal,
  deployProverSubsidy,
  deployWithdrawalSubsidy,
} from "@oxide/l1-contracts"
import { MockDaiUsdsAbi, MockDaiUsdsBytecode } from "@oxide/l1-contracts/abis/MockDaiUsds.js"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@oxide/l1-contracts/abis/MockSUsds.js"
import {
  SkyEscrowFactoryAbi,
  SkyEscrowFactoryBytecode,
} from "@oxide/l1-contracts/abis/SkyEscrowFactory.js"
import {
  SkyWithdrawalExecutorAbi,
  SkyWithdrawalExecutorBytecode,
} from "@oxide/l1-contracts/abis/SkyWithdrawalExecutor.js"
import { BroadcasterContract } from "@oxide/noir-contracts.js/Broadcaster"
import { createPublicClient, http, type Abi, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import {
  CAPS_GLOBAL_LIMIT,
  CAPS_RATE,
  DEFAULT_AZTEC_NODE_URL,
  DEFAULT_L1_RPC_URL,
  atomicWrite,
  ensureSponsoredFpcPublished,
} from "./deploySandboxOxide.js"
import { createAztecDeploymentWallet } from "./sandboxDeploymentWallet.js"
import { envFile } from "./sandboxEnvFiles.js"
import {
  SKY_LABEL,
  readSandboxManifest,
  sandboxPortal,
  sandboxTuple,
  skyDeployment,
  withSkyDeployment,
  type SkySandboxOutputs,
} from "./sandboxManifest.js"
import { MOCK_TEE_SKY_ENV_PATH, SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"
import { SANDBOX_FPC_FUNDING_CUT } from "./sandboxRegistration.js"

// The key deploySandboxOxide.ts deploys with: it owns the DAI token, so it can make the converter a minter.
const DEFAULT_OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

type Entry = Record<string, unknown> & { portal: string }

function l1(entry: Entry, key: string): Address {
  const value = entry[key]
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`sandbox deployment ${entry.portal} has no L1 address ${key}`)
  }
  return value as Address
}

export async function deploySandboxSky(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
  ownerKey: Hex
  dai: Entry
}): Promise<SkySandboxOutputs> {
  const client = createExtendedL1Client([params.l1RpcUrl], params.ownerKey, foundry)
  const publicClient = createPublicClient({ chain: foundry, transport: http(params.l1RpcUrl) })
  const nodeInfo = await createAztecNodeClient(params.aztecNodeUrl).getNodeInfo()
  const owner = client.account.address
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[]): Promise<Address> =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address
  const daiPortal = l1(params.dai, "portal")
  const dai = l1(params.dai, "token")

  console.log("Deploying the Sky L1 contracts...")
  const deployedAtBlock = String(await publicClient.getBlockNumber())
  const usds = await deploy(TestERC20Abi, TestERC20Bytecode, ["USDS", "USDS", owner])
  const daiUsds = await deploy(MockDaiUsdsAbi, MockDaiUsdsBytecode, [dai, usds, owner])
  const sUsds = await deploy(MockSUsdsAbi, MockSUsdsBytecode, [usds, owner])
  // The converter mints each token for the other, and the vault mints the USDS its yield pays.
  for (const [token, minter] of [
    [dai, daiUsds],
    [usds, daiUsds],
    [usds, sUsds],
  ] as const) {
    const hash = await client.writeContract({
      address: token,
      abi: TestERC20Abi,
      functionName: "addMinter",
      args: [minter],
    })
    if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success") {
      throw new Error(`addMinter(${minter}) on ${token} reverted`)
    }
  }
  const portal = await deployOxidePortal(client, {
    owner: EthAddress.fromString(owner),
    fpcFunder: EthAddress.fromString(l1(params.dai, "fpcFunder")),
    fpcFundingCut: SANDBOX_FPC_FUNDING_CUT,
    certManager: EthAddress.fromString(l1(params.dai, "certManager")),
    nitroValidator: EthAddress.fromString(l1(params.dai, "nitroValidator")),
    underlying: EthAddress.fromString(sUsds),
    registry: EthAddress.fromString(nodeInfo.l1ContractAddresses.registryAddress.toString()),
    rollupVersion: BigInt(nodeInfo.rollupVersion),
    verifiers: {
      frozenNotes: EthAddress.fromString(l1(params.dai, "frozenNotesRefundVerifier")),
      frozenDeposit: EthAddress.fromString(l1(params.dai, "frozenDepositRefundVerifier")),
      unprocessedDeposit: EthAddress.fromString(l1(params.dai, "unprocessedDepositRefundVerifier")),
    },
    rate: CAPS_RATE,
    globalLimit: CAPS_GLOBAL_LIMIT,
  })
  const portalAddress = portal.address.toString() as Address
  const route = { dai, usds, sUsds, daiUsds }
  const executor = await deploy(SkyWithdrawalExecutorAbi, SkyWithdrawalExecutorBytecode, [
    portalAddress,
    route,
  ])
  const priceFeed = await publicClient.readContract({
    address: l1(params.dai, "withdrawalSubsidy"),
    abi: WithdrawalSubsidyAbi,
    functionName: "PRICE_FEED",
  })
  // The executor claims its subsidy in DAI, which the subsidy takes from the portal it names.
  const withdrawalSubsidy = await deployWithdrawalSubsidy(
    client,
    EthAddress.fromString(owner),
    EthAddress.fromString(daiPortal),
    EthAddress.fromString(executor),
    EthAddress.fromString(priceFeed as Address),
  )
  const proverSubsidy = await deployProverSubsidy(
    client,
    EthAddress.fromString(owner),
    portal.address,
  )
  const skyEscrowFactory = await deploy(SkyEscrowFactoryAbi, SkyEscrowFactoryBytecode, [
    route,
    daiPortal,
    portalAddress,
    executor,
  ])

  console.log("Deploying zk-sUSDS and its Broadcaster...")
  const { node, wallet, from, paymentMethod } = await createAztecDeploymentWallet(
    params.aztecNodeUrl,
  )
  try {
    await ensureSponsoredFpcPublished({ node, wallet, from, paymentMethod })
    const decimals = Number(
      await publicClient.readContract({
        address: sUsds,
        abi: MockSUsdsAbi,
        functionName: "decimals",
      }),
    )
    const { contract: l2Token } = await OxideTokenContract.deploy(
      wallet,
      await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
      AztecEthAddress.fromString(portalAddress),
      "sUSDS",
      "sUSDS",
      decimals,
    ).send({ from: from.getAddress(), fee: { paymentMethod } })
    await portal.initialize(l2Token.address.toField(), { waitForReceipt: true })
    const { contract: l2Broadcaster } = await BroadcasterContract.deploy(wallet).send({
      from: from.getAddress(),
      fee: { paymentMethod },
    })
    return {
      portal: portalAddress,
      underlying: sUsds,
      deployedAtBlock,
      l2Token: l2Token.address.toString(),
      l2Broadcaster: l2Broadcaster.address.toString(),
      plainWithdrawalExecutor: executor,
      withdrawalSubsidy: withdrawalSubsidy.toString(),
      proverSubsidy: proverSubsidy.toString(),
      skyEscrowFactory,
    }
  } finally {
    await wallet.stop()
  }
}

async function main(): Promise<void> {
  const l1RpcUrl = process.env.L1_RPC_URL || DEFAULT_L1_RPC_URL
  const manifestPath = resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH)
  const port = (base: number) => String(base + Number(process.env.PORT_OFFSET || "0"))
  const manifest = readSandboxManifest(manifestPath)
  const daiPortal = sandboxPortal()
  const dai = manifest.deployments.find((d) => d.portal.toLowerCase() === daiPortal.toLowerCase())
  if (!dai) throw new Error(`sandbox manifest has no deployment ${daiPortal}`)

  const live = manifest.deployments.find((d) => d.label === SKY_LABEL)
  const code =
    live &&
    (await createPublicClient({ chain: foundry, transport: http(l1RpcUrl) }).getCode({
      address: live.portal as Address,
    }))
  let entry: Entry
  if (live && code && code !== "0x") {
    entry = live
    console.log(`Sky savings already deployed at ${live.portal}`)
  } else {
    const sky = await deploySandboxSky({
      l1RpcUrl,
      aztecNodeUrl: process.env.AZTEC_NODE_URL || DEFAULT_AZTEC_NODE_URL,
      ownerKey: (process.env.L1_PRIVATE_KEY || DEFAULT_OWNER_KEY) as Hex,
      dai,
    })
    entry = skyDeployment(
      dai,
      sky,
      `${process.env.OXIDE_SANDBOX_HOST_URL || "http://localhost"}:${port(5072)}/rpc`,
    )
    const next = withSkyDeployment(manifest, daiPortal, entry, sky.skyEscrowFactory)
    sandboxTuple(next, daiPortal)
    sandboxTuple(next, sky.portal)
    atomicWrite(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
    console.log(`Wrote Sky savings (portal ${sky.portal}) into ${manifestPath}`)
  }
  atomicWrite(
    MOCK_TEE_SKY_ENV_PATH,
    envFile({
      PORTAL_ADDRESS: entry.portal,
      L1_CHAIN_ID: String(entry.chainId),
      L2_TOKEN_ADDRESS: String(entry.l2Token),
      ROLLUP_VERSION: String(entry.rollupVersion),
      OXIDE_TEE_LISTEN_PORT: port(5002),
      OXIDE_PROXY_HTTP_PORT: port(5072),
      OXIDE_PROXY_TCP_PORT: port(5002),
      OXIDE_LOCAL_DEV_PCR0_HEX: `0x${String(entry.pcr0)}`,
    }),
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
