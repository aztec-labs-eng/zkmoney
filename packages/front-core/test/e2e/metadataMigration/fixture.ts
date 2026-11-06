import { createHash } from "node:crypto"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import {
  CANONICAL_ENTRY_POINT_V08,
  claimName,
  deployAccount,
  deployDepositSubsidy,
  deployOperationExecutor,
  encodeAddAuthKey,
  EntryPointAbi,
  TestERC20Abi,
  TestERC20Bytecode,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  setUserRecord,
  signDomainAuth,
  updateRegistrationController,
  MigrationSubsidyAbi,
  OxidePortalAbi,
  type UserRecordArg,
} from "@oxide/l1-contracts"
import { deployMigrationExecutor } from "@oxide/l1-contracts/deploy/deploy_migration_executor.js"
import type { MetadataDestination } from "@obsidion/sdk"
import { createWalletClient, http, keccak256, toHex, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { p256 } from "@noble/curves/p256"
import { toWebAuthnAuthArg } from "../../../src/oxide/oxideWebAuthn"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { claimSipaDeposits } from "../../../src/oxide/sipaClaim"
import { scanSipaDeposits } from "../../../src/oxide/sipaScan"
import type { SipaRow } from "../../../src/oxide/sipaRows"
import { mintTestTokens } from "../../../../sdk/test/utils/tee/oxidePortalHarness.js"
import { deriveStealthKey } from "../../../src/oxide/oxideAccountKeys"
import { openDatabase } from "../../../src/engine/database"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import {
  claimedSweepsTotal,
  createSipaDeposits,
  directDepositKey,
  sipaSweepsReceived,
} from "../../../src/engine/sipaDeposits"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { deployCanonicalEntryPoint } from "../../../../sdk/src/sandbox/entryPoint.js"

export const METADATA_DOMAIN_KEY = `0x${"22".repeat(32)}` as Hex
/** Chainlink's mainnet ETH/USD feed address, where the relayer's price oracle reads. */
export const ETH_USD_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

/** The harness with a registration controller, NamePortal and account factory, gated by the test domain owner. */
export async function setupMigrationSandbox(v5Source = false): Promise<OxideTokenSandbox> {
  const relayerPrivateKey = v5Source ? generatePrivateKey() : undefined
  let existingTestToken: Address | undefined
  if (relayerPrivateKey) {
    // The pinned v5 runner grants itself minting rights through owner() and addMinter().
    const client = createExtendedL1Client([L1_URL], relayerPrivateKey, foundry)
    await client.request({
      method: "anvil_setBalance" as never,
      params: [client.account.address, toHex(10n ** 21n)] as never,
    })
    const token = await deployL1Contract(client, TestERC20Abi, TestERC20Bytecode, [
      "BOLD",
      "BOLD",
      client.account.address,
    ])
    existingTestToken = token.address.toString() as Address
    const hash = await client.writeContract({
      address: existingTestToken,
      abi: TestERC20Abi,
      functionName: "addMinter",
      args: [client.account.address],
    })
    await client.waitForTransactionReceipt({ hash })
  }
  const domainOwner = privateKeyToAccount(METADATA_DOMAIN_KEY).address
  const sandbox = await setupOxideTokenSandbox({
    existingTestToken,
    relayerPrivateKey,
    registration: {
      domainOwner,
      feeBeneficiary: domainOwner,
      registrationMin: 0n,
      registrationFee: 5n * 10n ** 17n,
    },
  })
  // The account pins the canonical EntryPoint, which runs its record update.
  await deployCanonicalEntryPoint(sandbox.oxideStack.relayerWallet, sandbox.oxideStack.publicClient)
  return sandbox
}

function l1Client(sandbox: OxideTokenSandbox) {
  return createExtendedL1Client([L1_URL], sandbox.oxideStack.relayerPrivateKey, foundry)
}

/**
 * A named OxideAccount, registered the way Oxide's own migration fixture does: the domain owner briefly acts as the
 * registration controller, claims the name and writes the record, and hands the controller back.
 */
export async function registerMigrationIdentity(
  sandbox: OxideTokenSandbox,
  args: { bootstrapKey: Hex; nameHash: Hex; record?: UserRecordArg },
) {
  const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
  const bootstrap = privateKeyToAccount(args.bootstrapKey)
  const domainOwner = privateKeyToAccount(METADATA_DOMAIN_KEY)
  await publicClient.request({
    method: "anvil_setBalance" as never,
    params: [domainOwner.address, toHex(10n ** 20n)] as never,
  })
  const owner = (
    await deployAccount(relayerWallet, publicClient, d.accountFactory!, bootstrap.address, {
      waitForReceipt: true,
    } as never)
  ).account
  const asDomainOwner = createWalletClient({
    account: domainOwner,
    chain: foundry,
    transport: http(L1_URL),
  })
  await updateRegistrationController(
    relayerWallet,
    publicClient,
    d.nameRegistry,
    domainOwner.address,
  )
  await claimName(
    asDomainOwner,
    publicClient,
    d.nameRegistry,
    args.nameHash,
    owner,
    await signDomainAuth(domainOwner, {
      chainId: BigInt(foundry.id),
      nameRegistry: d.nameRegistry,
      nameHash: args.nameHash,
      userAddress: owner,
      nonce: BigInt(args.nameHash),
      deadline: 9_999_999_999n,
    }),
  )
  if (args.record)
    await setUserRecord(asDomainOwner, publicClient, d.accountMetadataRegistry, owner, args.record)
  await updateRegistrationController(
    relayerWallet,
    publicClient,
    d.nameRegistry,
    d.registrationController!,
  )
  return { owner, bootstrap }
}

/** A $1 ETH/USD feed at Chainlink's address, as the sandbox stub has, so the relayer's profit policy accepts a fee. */
export async function installEthUsdFeed(sandbox: OxideTokenSandbox) {
  const { publicClient } = sandbox.oxideStack
  const feed = await deployL1Contract(
    l1Client(sandbox),
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, 10n ** 8n],
  )
  await publicClient.request({
    method: "anvil_setCode" as never,
    params: [
      ETH_USD_FEED,
      await publicClient.getCode({ address: feed.address.toString() }),
    ] as never,
  })
  for (const [slot, value] of [
    [0n, 8n],
    [1n, 10n ** 8n],
  ] as const) {
    await publicClient.request({
      method: "anvil_setStorageAt" as never,
      params: [ETH_USD_FEED, toHex(slot, { size: 32 }), toHex(value, { size: 32 })] as never,
    })
  }
  return feed
}

/**
 * The destination's sweep path: a deposit subsidy and an operation executor for the harness portal. The relayer
 * prices gas off a $1 ETH feed, as the sandbox stub does, so its profit policy accepts the sweep fee.
 */
export async function deployMigrationSweep(sandbox: OxideTokenSandbox) {
  const { relayerWallet, l1Deployment: d } = sandbox.oxideStack
  const client = l1Client(sandbox)
  const feed = await installEthUsdFeed(sandbox)
  const operationExecutor = await deployOperationExecutor(client)
  const depositSubsidy = await deployDepositSubsidy(
    client,
    EthAddress.fromString(relayerWallet.account!.address),
    EthAddress.fromString(d.tokenPortal),
    operationExecutor,
    feed.address,
    EthAddress.fromString(d.sipaFactory),
  )
  return {
    depositSubsidy: depositSubsidy.toString() as Address,
    operationExecutor: operationExecutor.toString() as Address,
  }
}

/** The subsidy config Oxide's own direct-migration harness sets: profit, cap per operation, least migrated. */
const MIGRATION_SUBSIDY_CONFIG = [10n ** 17n, 50n * 10n ** 18n, 10n ** 18n] as const
const MIGRATION_SUBSIDY_FUNDING = 1_000n * 10n ** 18n

/**
 * A `MigrationExecutor` from `sourcePortal` into the harness portal, as the destination deploys one before the freeze,
 * and the manifest feature that publishes it. Its subsidy pays in the harness token, accepts only the sweep's
 * `OperationExecutor`, and is configured and funded, so the relayer runs a migration at a profit.
 */
/** A destination bridge a migration lands in: Main's (`mainBridge`) or a holding's. */
export interface DestinationBridge {
  id: string
  portal: string
  token: string
  l2Token: string
  symbol: string
}

export function mainBridge(sandbox: OxideTokenSandbox): DestinationBridge {
  const d = sandbox.oxideStack.l1Deployment
  return {
    id: "harness",
    portal: d.tokenPortal,
    token: d.testToken,
    l2Token: sandbox.tokenContract.address.toString(),
    symbol: "TST",
  }
}

export async function deployMigrationExecutorFeature(
  sandbox: OxideTokenSandbox,
  args: {
    sourcePortal: Address
    sweep: Awaited<ReturnType<typeof deployMigrationSweep>>
    /** The ETH/USD feed the subsidy prices gas with (`installEthUsdFeed`). */
    priceFeed: Address
    destination?: DestinationBridge
  },
) {
  const bridge = args.destination ?? mainBridge(sandbox)
  const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
  const client = l1Client(sandbox)
  const code = await publicClient.getCode({ address: args.sweep.operationExecutor })
  if (!code) throw new Error(`OperationExecutor ${args.sweep.operationExecutor} has no code`)
  const deployed = await deployMigrationExecutor(client, {
    sourcePortal: EthAddress.fromString(args.sourcePortal),
    destinationPortal: EthAddress.fromString(bridge.portal),
    payoutToken: EthAddress.fromString(d.testToken),
    subsidyOwner: EthAddress.fromString(client.account.address),
    operationExecutorCodeHash: keccak256(code),
    priceFeed: EthAddress.fromString(args.priceFeed),
  })
  const executor = deployed.executor.toString() as Address
  const subsidy = deployed.subsidy.toString() as Address
  const hash = await client.writeContract({
    address: subsidy,
    abi: MigrationSubsidyAbi,
    functionName: "setConfig",
    args: [...MIGRATION_SUBSIDY_CONFIG],
  })
  await client.waitForTransactionReceipt({ hash })
  await mintTestTokens(
    relayerWallet,
    publicClient,
    d.testToken as Address,
    subsidy,
    MIGRATION_SUBSIDY_FUNDING,
  )
  const id = `fea-migration-${bridge.id}`
  const feature = {
    project: "migration",
    bridges: { destination: bridge.id },
    contracts: { migrationExecutor: executor, migrationExecutorSubsidy: subsidy },
    variables: {
      sourcePortal: args.sourcePortal,
      payoutToken: d.testToken,
      operationExecutorCodeHash: keccak256(code),
    },
  }
  return {
    executor,
    subsidy,
    /** The deployment's `features`, as the manifest lists them. */
    features: { [id]: feature },
    /** The destination deployment as the wallet parses it: what `migrationRouteFor` reads. */
    deployment: {
      features: [{ id, ...feature }],
      bridges: [
        {
          id: bridge.id,
          underlying: bridge.token,
          token: bridge.token,
          portal: bridge.portal,
          l2Token: bridge.l2Token,
          tuple: {} as OxideEnvTuple,
        },
      ],
    },
  }
}

export function migrationDestination(
  sandbox: OxideTokenSandbox,
  sweep: Awaited<ReturnType<typeof deployMigrationSweep>>,
): MetadataDestination {
  const d = sandbox.oxideStack.l1Deployment
  return {
    chainId: BigInt(foundry.id),
    rollupVersion: sandbox.rollupVersion,
    nameRegistry: d.nameRegistry,
    metadataRegistry: d.accountMetadataRegistry,
    controller: d.registrationController!,
    factory: d.sipaFactory,
    forwardingTable: d.forwardingTable,
    portal: d.tokenPortal,
    namePortal: d.namePortal!,
    token: d.testToken,
    ...sweep,
  }
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest()

/**
 * A P-256 key the fixture installs on the account, signing as a passkey would: the record update's
 * signature passes the deployed account's real WebAuthn check.
 */
export async function recordUpdateSigner(sandbox: OxideTokenSandbox, owner: Address) {
  const { publicClient: client, relayerWallet: wallet } = sandbox.oxideStack
  const scalar = 987654321n
  const point = p256.ProjectivePoint.BASE.multiply(scalar).toAffine()
  const publicKey = { qx: toHex(point.x, { size: 32 }), qy: toHex(point.y, { size: 32 }) }
  await client.request({ method: "anvil_impersonateAccount" as never, params: [owner] as never })
  try {
    await client.request({
      method: "anvil_setBalance" as never,
      params: [owner, toHex(10n ** 18n)] as never,
    })
    const hash = await wallet.sendTransaction({
      account: owner,
      chain: wallet.chain,
      to: owner,
      data: encodeAddAuthKey(publicKey, "0x"),
    })
    if ((await client.waitForTransactionReceipt({ hash })).status !== "success")
      throw new Error("Fixture passkey installation failed")
  } finally {
    await client.request({
      method: "anvil_stopImpersonatingAccount" as never,
      params: [owner] as never,
    })
    // The account pays nothing for its record update, so it holds nothing.
    await client.request({ method: "anvil_setBalance" as never, params: [owner, "0x0"] as never })
  }
  const sign = async (challenge: Hex) => {
    const clientDataJSON = JSON.stringify({
      type: "webauthn.get",
      challenge: Buffer.from(challenge.slice(2), "hex").toString("base64url"),
      origin: "https://wallet.example",
    })
    const authenticatorData = Buffer.concat([
      sha(Buffer.from("wallet.example")),
      Buffer.from([5, 0, 0, 0, 1]),
    ])
    const signature = p256
      .sign(sha(Buffer.concat([authenticatorData, sha(Buffer.from(clientDataJSON))])), scalar)
      .toCompactHex()
    return toWebAuthnAuthArg({
      signature: `0x${signature}` as Hex,
      webauthn: {
        authenticatorData: toHex(authenticatorData),
        clientDataJSON,
        challengeIndex: clientDataJSON.indexOf('"challenge"'),
        typeIndex: clientDataJSON.indexOf('"type"'),
      },
    })
  }
  return { passkey: publicKey, sign }
}

/** What the EntryPoint charged the account for the user operation `userOpHash`. */
export async function userOperationCost(
  sandbox: OxideTokenSandbox,
  userOpHash: Hex,
  fromBlock: bigint,
): Promise<bigint> {
  const [execution] = (await sandbox.oxideStack.publicClient.getContractEvents({
    address: CANONICAL_ENTRY_POINT_V08,
    abi: EntryPointAbi,
    eventName: "UserOperationEvent",
    args: { userOpHash },
    fromBlock,
  } as never)) as unknown as { args: { actualGasCost: bigint } }[]
  if (!execution) throw new Error(`User operation ${userOpHash} has not run`)
  return execution.args.actualGasCost
}

/** A deposit store and database of its own, as each device keeps. */
function deviceStore() {
  const db = openDatabase(memoryBackend())
  return { db, store: createSipaDeposits({ db, account: true }) }
}

/**
 * The deposit rail over `recipient`'s SIPAs on the sandbox, as the wallet routes run it: `received` runs one full
 * pass, which observes and claims, then reads the SIPA's record; `swept` reads the record the last pass wrote.
 */
export function sandboxDepositRail(
  sandbox: OxideTokenSandbox,
  o: {
    wallet: OxideTokenSandbox["wallet"]
    tokenService?: OxideTokenSandbox["tokenService"]
    recipient: AztecAddress
    recoveryAccount: Address
    /** The recipient account's own key: the rail finds already-spent deposits by its nullifiers. */
    masterNullifierHidingKey: GrumpkinScalar
    /** Only a legacy-eoa SIPA's recovery address uses it; account-protocol SIPAs recover to `recoveryAccount`. */
    stealthSecret: Fr
    /** The bridge it claims on; Main's when absent. */
    bridge?: DestinationBridge
  },
): Record<"received" | "swept", (sipa: Address) => Promise<boolean>> & {
  directDepositClaimed(recipientCommitment: Hex): Promise<bigint>
} {
  const { publicClient, l1Deployment: d } = sandbox.oxideStack
  const { db, store } = deviceStore()
  const bridge = o.bridge ?? mainBridge(sandbox)
  const tuple = {
    portal: bridge.portal,
    token: bridge.token,
    l2Token: bridge.l2Token,
    rollupVersion: sandbox.rollupVersion.toString(),
    sipaFactory: d.sipaFactory,
    forwardingTable: d.forwardingTable,
    accountFactory: d.accountFactory,
    accountMetadataRegistry: d.accountMetadataRegistry,
    depositSIPAImplementation: d.depositSIPAImplementation,
    registrationSIPAImplementation: d.registrationSIPAImplementation,
    sipaRecoveryProtocol: "account",
  } as OxideEnvTuple
  const rows = [
    {
      portal: bridge.portal as Address,
      l2Token: tuple.l2Token,
      token: {
        address: bridge.token as Address,
        symbol: bridge.symbol,
        decimals: sandbox.tokenDecimals,
      },
      swapped: [],
      intents: ["deposit", "registration", "metadata"],
    },
  ] as SipaRow[]
  // The two tasks' passes, one after the other.
  const pass = async () => {
    await scanSipaDeposits({
      publicClient: publicClient as never,
      wallet: o.wallet as never,
      node: o.wallet.node as never,
      masterNullifierHidingKey: o.masterNullifierHidingKey,
      discover: true,
      networkId: o.wallet.networkId,
      store,
      db,
      tuple,
      recipient: o.recipient,
      stealthPublicKey: deriveStealthKey(o.stealthSecret).publicKey,
      recoveryAccount: o.recoveryAccount,
      rows,
      txAmountCap: (row) =>
        publicClient.readContract({
          address: row.portal,
          abi: OxidePortalAbi,
          functionName: "TX_AMOUNT_CAP",
        }),
      l1ChainId: foundry.id,
    })
    await claimSipaDeposits({
      store,
      node: o.wallet.node as never,
      recipient: o.recipient,
      tuple,
      rows,
      tokenServiceFor: async () => o.tokenService ?? sandbox.tokenService,
    })
  }
  const received = async (sipa: Address) => {
    await pass()
    return sipaSweepsReceived(await store.get(sipa))
  }
  return {
    received,
    swept: async (sipa: Address) => !!(await store.get(sipa))?.sweepTxHash,
    // A frozen batch's deposit has no SIPA: the pass learns of it from its L2 announcement.
    directDepositClaimed: async (recipientCommitment: Hex) => {
      await pass()
      return claimedSweepsTotal(await store.get(directDepositKey(recipientCommitment)))
    },
  }
}
