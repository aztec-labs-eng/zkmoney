import { createHash } from "node:crypto"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import { CANONICAL_ENTRY_POINT_V08 } from "@obsidion/l1-contracts/entrypoint.js"
import {
  claimName,
  signDomainAuth,
  updateRegistrationController,
} from "@obsidion/l1-contracts/name_registry.js"
import { deployAccount, encodeAddAuthKey } from "@obsidion/l1-contracts/account.js"
import {
  EntryPointAbi,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@obsidion/l1-contracts/artifacts.js"
import { TestERC20Abi, TestERC20Bytecode, OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  setUserRecord,
  type UserRecordArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { deployMigrationExecutor } from "@obsidion/l1-contracts/deploy/deploy_migration_executor.js"
import type { MetadataDestination } from "@obsidion/sdk"
import { createWalletClient, http, toHex, zeroHash, type Address, type Hex } from "viem"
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
import { deriveStealthKey } from "../../../src/oxide/oxideAccountKeys"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import {
  claimedSweepsTotal,
  createSipaDeposits,
  directDepositKey,
} from "../../../src/engine/deposits/sipaDeposits"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { deployCanonicalEntryPoint } from "../../../../sdk/src/sandbox/entryPoint.js"

export const METADATA_DOMAIN_KEY = `0x${"22".repeat(32)}` as Hex
/** The deadline of the fixture's name claims, which the destination's ClaimFPC takes as its migration cutoff. */
export const METADATA_CLAIM_DEADLINE = 9_999_999_999n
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
      deadline: METADATA_CLAIM_DEADLINE,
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

/**
 * A `MigrationExecutor` from `sourcePortal` into the harness portal, as the destination deploys one before the freeze,
 * and the manifest feature that publishes it. aztec-relay pays the relayer of a refund, so the subsidy the executor
 * creates accepts no caller and holds nothing.
 */
export async function deployMigrationExecutorFeature(
  sandbox: OxideTokenSandbox,
  sourcePortal: Address,
) {
  const d = sandbox.oxideStack.l1Deployment
  const client = l1Client(sandbox)
  const feed = await deployL1Contract(client, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
    8,
    10n ** 8n,
  ])
  const deployed = await deployMigrationExecutor(client, {
    sourcePortal: EthAddress.fromString(sourcePortal),
    destinationPortal: EthAddress.fromString(d.tokenPortal),
    payoutToken: EthAddress.fromString(d.testToken),
    subsidyOwner: EthAddress.fromString(client.account.address),
    operationExecutorCodeHash: zeroHash,
    priceFeed: feed.address,
  })
  const executor = deployed.executor.toString() as Address
  const feature = {
    project: "migration",
    bridges: { destination: "harness" },
    contracts: { migrationExecutor: executor },
    variables: { sourcePortal },
  }
  return {
    executor,
    /** The destination deployment as the wallet parses it: what `migrationRouteFor` reads. */
    deployment: {
      features: [{ id: "fea-migration-harness", ...feature }],
      bridges: [
        {
          id: "harness",
          underlying: d.testToken,
          token: d.testToken,
          portal: d.tokenPortal,
          l2Token: sandbox.tokenContract.address.toString(),
          tuple: {} as OxideEnvTuple,
        },
      ],
    },
  }
}

export function migrationDestination(sandbox: OxideTokenSandbox): MetadataDestination {
  const d = sandbox.oxideStack.l1Deployment
  return {
    chainId: BigInt(foundry.id),
    rollupVersion: sandbox.rollupVersion,
    nameRegistry: d.nameRegistry,
    metadataRegistry: d.accountMetadataRegistry,
    controller: d.registrationController!,
    generation: d.generation,
    forwardingTable: d.forwardingTable,
    portal: d.tokenPortal,
    namePortal: d.namePortal!,
    token: d.testToken,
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

/** A wallet's storage in a directory of its own: each restart of the wallet reads what the last one saved. */
export async function walletStorage() {
  const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-settlement-"))
  const file = (key: string) => join(dir, encodeURIComponent(key))
  return {
    // A key never written reads as absent.
    getItem: async (key: string) =>
      readFile(file(key), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null
        throw error
      }),
    setItem: async (key: string, value: string) => writeFile(file(key), value),
  }
}

/** A deposit store and database of its own, as each device keeps. */
function deviceStore() {
  const db = openDatabase(memoryBackend())
  return { db, store: createSipaDeposits({ db, account: true, now: () => Date.now() }) }
}

/**
 * The deposit rail over `recipient`'s deposits on the sandbox, as the wallet's tasks run it: `directDepositClaimed`
 * runs one full pass, which observes and claims, then reads what the rail claimed under the commitment.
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
  },
): { directDepositClaimed(recipientCommitment: Hex): Promise<bigint> } {
  const { publicClient, l1Deployment: d } = sandbox.oxideStack
  const { db, store } = deviceStore()
  const tuple = {
    portal: d.tokenPortal,
    token: d.testToken,
    l2Token: sandbox.tokenContract.address.toString(),
    rollupVersion: sandbox.rollupVersion.toString(),
    ...d.generation,
    accountFactory: d.accountFactory,
    accountMetadataRegistry: d.accountMetadataRegistry,
    sipaRecoveryProtocol: "account",
  } as OxideEnvTuple
  const rows = [
    {
      portal: d.tokenPortal as Address,
      l2Token: tuple.l2Token,
      token: {
        address: d.testToken as Address,
        symbol: "TST",
        decimals: sandbox.tokenDecimals,
      },
      swapped: [],
      intents: ["deposit", "registration", "metadata"],
    },
  ] as SipaRow[]
  // The two tasks' passes, one after the other.
  const pass = async () => {
    await scanSipaDeposits({
      now: () => Date.now(),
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
      now: () => Date.now(),
      store,
      wallet: o.wallet,
      node: o.wallet.node as never,
      recipient: o.recipient,
      tuple,
      rows,
      tokenServiceFor: async () => o.tokenService ?? sandbox.tokenService,
    })
  }
  return {
    // A frozen batch's deposit has no SIPA: the pass learns of it from its L2 announcement.
    directDepositClaimed: async (recipientCommitment: Hex) => {
      await pass()
      return claimedSweepsTotal(await store.get(directDepositKey(recipientCommitment)))
    },
  }
}
