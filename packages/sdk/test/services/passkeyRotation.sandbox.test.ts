/**
 * A backup passkey rotation against the sandbox L1: named accounts on a fresh oxide stack with their
 * own deposit subsidy and executor, no PXE. The sweep that installs the key, the direct run that
 * leaves the sweep nothing to do, the consumed nonce that makes a conflict, and the revert that keeps
 * the funds when the record check fails.
 *
 * Run:
 *   pnpm test:sandbox test/services/passkeyRotation.sandbox.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import { secp256k1 } from "@noble/curves/secp256k1"
import { L1_SETTLED_DEPTH, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  CANONICAL_ENTRY_POINT_V08,
  getUserOpHash,
  handleOps,
  packU128LimbsToBytes32,
  type PackedUserOperation,
} from "@obsidion/l1-contracts/entrypoint.js"
import {
  DepositSubsidyAbi,
  EntryPointAbi,
  ErrorsAbi,
  OperationExecutorAbi,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  OxideAccountAbi,
  SIPAFactoryAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import { OxidePortalEventsAbi } from "@oxide/l1-contracts/events.js"
import { ADD_PASSKEY_SWEEP_FEE } from "@obsidion/l1-contracts/deploy/deploy_forwarding_table.js"
import { SipaIntent } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  blessSIPAImplementation,
  deployDepositSubsidy,
  deployOperationExecutor,
} from "@obsidion/l1-contracts/deploy/index.js"
import {
  claimName,
  signDomainAuth,
  updateRegistrationController,
} from "@obsidion/l1-contracts/name_registry.js"
import {
  deployAccount,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeR1UserOpSignature,
  getAuthKeys,
  type R1PublicKeyArg,
} from "@obsidion/l1-contracts/account.js"
import { deployAddPasskeySIPA } from "@obsidion/l1-contracts/deploy/deploy_sipa_implementations.js"
import {
  setUserRecord,
  type UserRecordArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { buildAddPasskeyUserOp } from "@obsidion/app-client/add_passkey.js"
import { encodeOperationExecute } from "@obsidion/app-client/l1_operation_quote.js"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  concatHex,
  createPublicClient,
  decodeErrorResult,
  createWalletClient,
  decodeEventLog,
  decodeFunctionData,
  encodeAbiParameters,
  erc20Abi,
  hexToBytes,
  http,
  keccak256,
  parseAbiParameters,
  parseGwei,
  slice,
  stringToHex,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { quoteBackupSweep } from "../../src/oxide/tip/l1OperationQuote.js"
import {
  BackupSetConflictError,
  MAX_BACKUP_CREDENTIAL_ID_BYTES,
  backupKeyEntry,
  buildBackupSweep,
  fundingAmount,
  prepareBackupRotation,
  readAccountState,
  readRotationFundability,
  verifyPersistedRotation,
  verifyWebAuthnUserOpSignature,
  type BackupPasskeyAdd,
  type BackupRotationTuple,
  type PersistedRotation,
  type PreparedBackupRotation,
  type RotationLocalTruth,
} from "../../src/services/passkeyRotation.js"
import {
  readBlessedImplementations,
  readSweepRouteLiveness,
  readAddPasskeySIPAImplementation,
} from "../../src/services/sipa/sipaIntents.js"
import { deployCanonicalEntryPoint } from "../../src/sandbox/entryPoint.js"
import { L1_RPC_URL, SANDBOX_URL, TIMEOUT } from "../utils/index.js"
import { readSweepEvents } from "../utils/oxide/sipaSweeps.js"
import { SoftwareWebauthnKey } from "../utils/wallet/softwareWebauthn.js"
import {
  HARNESS_WITHDRAWAL_FEE,
  aztecL1WiringFromNodeInfo,
  deploySandboxOxidePortalStack,
  mintTestTokens,
  type DeploymentResultWithNitro,
} from "../utils/tee/oxidePortalHarness.js"
import { r1Key, signUserOpHash, webAuthnAuthArg } from "../utils/wallet/userOpSignature.js"

const ONE_ETH = 10n ** 18n
const TIP = ADD_PASSKEY_SWEEP_FEE
const MIN_CREDITED = ONE_ETH
const SUBSIDY_CAP = 10_000n * ONE_ETH
const SUBSIDY_FUNDS = 10_000n * ONE_ETH
/** A subsidy that pays: a profit the add-passkey fee caps, a cap that never binds, a credit floor. */
const LIVE_SUBSIDY = { profit: TIP, max: SUBSIDY_CAP, minCredited: MIN_CREDITED }
/**
 * The gas price the quotes and the priced sweep run at, so the relayer's gas cost is a real number against the
 * tip. Mainnet's target: the subsidy's profit is capped by the sweep fee, so the gas it leaves the relayer to cover
 * has to fit in that fee, which holds here and not at ten times the price. Passed per call, never set on anvil:
 * other sandbox files run against the same chain at the same time.
 */
const QUOTE_GAS_PRICE = parseGwei("5")
const SETUP_TIMEOUT = 900_000
/** A reverting call mined on purpose; skips gas estimation, which would refuse it. */
const FORCED_GAS = 3_000_000n
const ZERO_WORD = `0x${"00".repeat(32)}` as Hex
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

let publicClient: PublicClient
let relayerWallet: WalletClient
let relayer: Address
let domainOwner: ReturnType<typeof privateKeyToAccount>
let asDomainOwner: WalletClient
let l1: DeploymentResultWithNitro
let rollupVersion: bigint
let depositSubsidy: Address
let operationExecutor: Address
let tuple: BackupRotationTuple
let deployBlock: bigint

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const rpc = (method: string, params: unknown[] = []) =>
  publicClient.request({ method, params } as never) as Promise<unknown>

async function requireSandbox(): Promise<void> {
  try {
    await createAztecNodeClient(SANDBOX_URL).getNodeInfo()
  } catch (err) {
    throw new Error(`No Aztec node at ${SANDBOX_URL} (AZTEC_NODE_URL): ${String(err)}`)
  }
  try {
    await createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) }).getChainId()
  } catch (err) {
    throw new Error(`No L1 RPC at ${L1_RPC_URL} (SANDBOX_L1_RPC_URL): ${String(err)}`)
  }
}

async function configureSubsidy(config: {
  profit: bigint
  max: bigint
  minCredited: bigint
}): Promise<void> {
  const hash = await relayerWallet.writeContract({
    address: depositSubsidy,
    abi: DepositSubsidyAbi,
    functionName: "setDepositConfig",
    args: [config.profit, config.max, config.minCredited],
    account: relayerWallet.account!,
    chain: foundry,
  })
  expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
}

const tokenBalance = (holder: Address) =>
  publicClient.readContract({
    address: l1.testToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [holder],
  })

const liveness = () =>
  readSweepRouteLiveness(publicClient, {
    forwardingTable: l1.forwardingTable,
    token: l1.testToken,
    depositSubsidy,
    intent: SipaIntent.AddPasskey,
  })

interface NamedAccount {
  owner: Address
  rootKey: SoftwareWebauthnKey
  record: UserRecordArg
  oneKey: AztecAddress
  twoKey: AztecAddress
  truth: RotationLocalTruth
}

/**
 * A named account with one passkey, registered the way oxide's own fixture does: the domain owner
 * acts as the controller for the claim and the record, then hands the controller back.
 */
async function namedAccount(): Promise<NamedAccount> {
  const rootKey = new SoftwareWebauthnKey()
  const bootstrap = privateKeyToAccount(generatePrivateKey())
  const { account: owner } = await deployAccount(
    relayerWallet,
    publicClient,
    l1.accountFactory!,
    bootstrap.address,
    { waitForReceipt: true },
  )
  const [oneKey, twoKey] = await Promise.all([AztecAddress.random(), AztecAddress.random()])
  const point = secp256k1.ProjectivePoint.BASE.multiply(BigInt(owner)).toAffine()
  const record: UserRecordArg = {
    l2Address: oneKey.toString() as Hex,
    rollupVersion,
    publicKey: { x: point.x, y: point.y },
    resolverOperator: relayer,
  }
  const nameHash = keccak256(stringToHex(`backup-${owner}`))
  await updateRegistrationController(
    relayerWallet,
    publicClient,
    l1.nameRegistry,
    domainOwner.address,
  )
  await claimName(
    asDomainOwner,
    publicClient,
    l1.nameRegistry,
    nameHash,
    owner,
    await signDomainAuth(domainOwner, {
      chainId: BigInt(foundry.id),
      nameRegistry: l1.nameRegistry,
      nameHash,
      userAddress: owner,
      nonce: BigInt(nameHash),
      deadline: 9_999_999_999n,
    }),
  )
  await setUserRecord(asDomainOwner, publicClient, l1.accountMetadataRegistry, owner, record)
  await updateRegistrationController(
    relayerWallet,
    publicClient,
    l1.nameRegistry,
    l1.registrationController!,
  )

  await rpc("anvil_impersonateAccount", [owner])
  try {
    await rpc("anvil_setBalance", [owner, toHex(ONE_ETH)])
    const hash = await relayerWallet.sendTransaction({
      account: owner,
      chain: foundry,
      to: owner,
      data: encodeAddAuthKey(r1Key(rootKey), "0x"),
    })
    expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
  } finally {
    await rpc("anvil_stopImpersonatingAccount", [owner])
  }

  return {
    owner,
    rootKey,
    record,
    oneKey,
    twoKey,
    truth: {
      derive: (keys: readonly R1PublicKeyArg[]) => (keys.length === 1 ? oneKey : twoKey),
      publicKey: record.publicKey,
    },
  }
}

interface Rotation {
  account: NamedAccount
  backup: SoftwareWebauthnKey
  add: BackupPasskeyAdd
  prepared: PreparedBackupRotation
  signature: Hex
  persisted: PersistedRotation
  operation: BroadcastL1Operation
  /** What the SIPA holds once the funding withdrawal settles. */
  held: bigint
  credited: bigint
}

/** The wallet's envelope layout: version 1, slot `first`, then a nonzero body, 62 bytes in all. */
const BACKUP_ENVELOPE = `0x0100${"ab".repeat(60)}` as Hex
/** A credential id at the cap a backup may carry, nonzero throughout: the sweep is metered at its longest. */
const credentialIdFor = (owner: Address): Hex =>
  concatHex(
    Array.from({ length: MAX_BACKUP_CREDENTIAL_ID_BYTES / 32 }, (_, i) =>
      keccak256(toHex(`credential-${owner}-${i}`)),
    ),
  )

/** Prepare, sign and build the sweep of a backup key for `account`, and size its funding. */
async function rotationFor(account: NamedAccount): Promise<Rotation> {
  const backup = new SoftwareWebauthnKey()
  const add: BackupPasskeyAdd = {
    pubkey: r1Key(backup),
    credentialId: credentialIdFor(account.owner),
    envelope: BACKUP_ENVELOPE,
  }
  const prepared = await prepareBackupRotation(publicClient, {
    tuple,
    owner: account.owner,
    rootKey: r1Key(account.rootKey),
    recordExpected: { l2Address: account.record.l2Address, rollupVersion },
    add,
    recipient: account.twoKey,
  })
  const signature = await signUserOpHash(account.rootKey, prepared.rotation.userOpHash)
  const persisted: PersistedRotation = {
    owner: account.owner,
    intent: prepared.rotation.intent,
    sharedSecretSalt: prepared.rotation.sharedSecretSalt,
    nonce: prepared.rotation.intent.nonce,
    builtOver: prepared.builtOver,
    expectedKeys: prepared.expectedKeys,
    implementation: prepared.implementation,
    deployArgs: prepared.rotation.deployArgs,
    sipa: prepared.rotation.sipa,
    add,
    signature,
  }
  const operation = await buildBackupSweep(publicClient, prepared.rotation, signature, tuple)
  const funding = await fundingAmount(publicClient, {
    tuple,
    plainWithdrawalExecutor: l1.plainWithdrawalExecutor,
    proverTip: 0n,
  })
  const { withdrawalFee, proverTip, relayerTip } = funding.breakdown
  return {
    account,
    backup,
    add,
    prepared,
    signature,
    persisted,
    operation,
    held: funding.amount - withdrawalFee - proverTip - relayerTip,
    credited: funding.credited,
  }
}

const operationCall = (operation: BroadcastL1Operation) => ({
  target: operation.target.toString() as Address,
  calldata: toHex(operation.calldata),
  payoutToken: operation.payoutToken.toString() as Address,
})

/**
 * The relayer runs the operation through the executor, as it does a broadcast one. The relayer
 * sends the node's estimate as the gas limit; anvil's has come in under a sweep's real use, so the
 * stand-in adds a margin and logs the gap. A revert is replayed at its block and named.
 */
async function executeSweep(
  operation: BroadcastL1Operation,
  gasPrice?: bigint,
): Promise<TransactionReceipt> {
  const data = encodeOperationExecute("gas-to-cover", operationCall(operation), 0n)
  const estimate = await publicClient.estimateGas({ account: relayer, to: operationExecutor, data })
  const hash = await relayerWallet.sendTransaction({
    to: operationExecutor,
    data,
    gas: (estimate * 3n) / 2n,
    ...(gasPrice === undefined ? {} : { gasPrice }),
    account: relayerWallet.account!,
    chain: foundry,
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  console.log(`[rotation] sweep gas: estimated=${estimate} used=${receipt.gasUsed}`)
  if (receipt.status === "reverted") {
    const reason = await publicClient
      .call({
        to: operationExecutor,
        data,
        account: relayer,
        gasPrice: receipt.effectiveGasPrice,
        blockNumber: receipt.blockNumber - 1n,
      })
      .then(() => "no revert on replay")
      .catch((err: unknown) => {
        const raw = err instanceof BaseError ? /0x[0-9a-f]{8,}/i.exec(err.message)?.[0] : undefined
        if (!raw) return (err as Error).message
        try {
          const decoded = decodeErrorResult({
            abi: [...ErrorsAbi, ...DepositSubsidyAbi, ...EntryPointAbi, ...OperationExecutorAbi],
            data: raw as Hex,
          })
          return `${decoded.errorName}(${(decoded.args ?? []).map(String).join(", ")})`
        } catch {
          return raw
        }
      })
    throw new Error(`sweep ${hash} reverted: ${reason}`)
  }
  return receipt
}

/** The subsidy's revert for the sweep as it stands, by name. */
async function sweepRevert(operation: BroadcastL1Operation): Promise<string> {
  const { args } = decodeFunctionData({ abi: DepositSubsidyAbi, data: toHex(operation.calldata) })
  try {
    await publicClient.simulateContract({
      address: depositSubsidy,
      abi: [...DepositSubsidyAbi, ...ErrorsAbi],
      functionName: "deployAndSweepForSubsidy",
      args: args as never,
      account: relayer,
    })
    return "no revert"
  } catch (err) {
    const reverted =
      err instanceof BaseError
        ? (err.walk(
            (e) => e instanceof ContractFunctionRevertedError,
          ) as ContractFunctionRevertedError | null)
        : null
    return reverted?.data?.errorName ?? (err as Error).message
  }
}

/** The sweep sent anyway and mined as a revert. */
async function forcedSweep(operation: BroadcastL1Operation): Promise<TransactionReceipt> {
  const hash = await relayerWallet.sendTransaction({
    to: depositSubsidy,
    data: toHex(operation.calldata),
    gas: FORCED_GAS,
    account: relayerWallet.account!,
    chain: foundry,
  })
  return publicClient.waitForTransactionReceipt({ hash })
}

function portalDeposits(receipt: TransactionReceipt) {
  return receipt.logs
    .filter((log) => same(log.address, l1.tokenPortal))
    .flatMap((log) => {
      try {
        const { args } = decodeEventLog({
          abi: OxidePortalEventsAbi,
          eventName: "Deposit",
          topics: log.topics,
          data: log.data,
        })
        return [args as { recipientCommitment: Hex; amount: bigint; key: Hex; index: bigint }]
      } catch {
        return []
      }
    })
}

/** The chain as a quote sees it: every block it reads or simulates priced at QUOTE_GAS_PRICE. */
const quoteClient = () =>
  ({
    ...publicClient,
    getBlock: async (args?: Parameters<PublicClient["getBlock"]>[0]) => ({
      ...(await publicClient.getBlock(args)),
      baseFeePerGas: QUOTE_GAS_PRICE,
    }),
    simulateBlocks: (args: { blocks: { blockOverrides?: object }[] }) =>
      publicClient.simulateBlocks({
        ...args,
        blocks: args.blocks.map((block) => ({
          ...block,
          blockOverrides: { ...block.blockOverrides, baseFeePerGas: QUOTE_GAS_PRICE },
        })),
      } as never),
  } as unknown as PublicClient)

const quote = (rotation: Rotation) =>
  quoteBackupSweep(quoteClient(), {
    operation: rotation.operation,
    executor: operationExecutor,
    sender: relayer,
    sipa: rotation.prepared.rotation.sipa,
    token: l1.testToken,
    depositSubsidy,
    funding: rotation.held,
  })

const fundability = (rotation: Rotation) =>
  readRotationFundability(publicClient, {
    ...rotation.prepared,
    metadataRegistry: l1.accountMetadataRegistry,
  })

const verify = (rotation: Rotation) =>
  verifyPersistedRotation(publicClient, rotation.persisted, tuple, rotation.account.truth)

/** Mines the settled depth, so an operation just applied reads `applied`. */
const settle = () => rpc("anvil_mine", [toHex(L1_SETTLED_DEPTH)])

beforeAll(async () => {
  await requireSandbox()
  const node = createAztecNodeClient(SANDBOX_URL)
  const nodeInfo = await node.getNodeInfo()
  const wiring = aztecL1WiringFromNodeInfo(nodeInfo)
  rollupVersion = wiring.rollupVersion

  publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const relayerPrivateKey = generatePrivateKey()
  const relayerAccount = privateKeyToAccount(relayerPrivateKey)
  relayer = relayerAccount.address
  domainOwner = privateKeyToAccount(generatePrivateKey())
  for (const funded of [relayer, domainOwner.address]) {
    await rpc("anvil_setBalance", [funded, toHex(1000n * ONE_ETH)])
  }
  relayerWallet = createWalletClient({
    account: relayerAccount,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })
  asDomainOwner = createWalletClient({
    account: domainOwner,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })
  const extended = createExtendedL1Client([L1_RPC_URL], relayerPrivateKey, foundry)
  await deployCanonicalEntryPoint(relayerWallet, publicClient)

  const teeSigner = LocalTeeSigner.random({
    l1Portal: EthAddress.ZERO,
    l2Token: AztecAddress.ZERO,
    teeRegistry: EthAddress.ZERO,
  })
  const l1Block = await publicClient.getBlock()
  deployBlock = l1Block.number
  l1 = await deploySandboxOxidePortalStack(
    relayerWallet,
    publicClient,
    wiring,
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey: teeSigner.encryptionPublicKey,
    },
    {
      relayerPrivateKey,
      l1Chain: foundry,
      l1RpcUrl: L1_RPC_URL,
      l1ChainTimestampMillis:
        Math.max(Number(l1Block.timestamp), Math.ceil(Date.now() / 1000)) * 1000,
      registration: {
        domainOwner: domainOwner.address,
        feeBeneficiary: domainOwner.address,
        registrationMin: 0n,
        registrationFee: TIP,
      },
      // No PXE here: the portal binds to an L2 token address nothing publishes.
      publishL2Token: () => AztecAddress.random(),
    },
  )

  const feed = await deployL1Contract(extended, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
    8,
    3000_00000000n,
  ])
  operationExecutor = (await deployOperationExecutor(extended)).toString() as Address
  depositSubsidy = (
    await deployDepositSubsidy(
      extended,
      EthAddress.fromString(relayer),
      EthAddress.fromString(l1.tokenPortal),
      EthAddress.fromString(operationExecutor),
      feed.address,
      EthAddress.fromString(l1.sipaFactory),
    )
  ).toString() as Address
  tuple = {
    rollupVersion,
    metadataRegistry: l1.accountMetadataRegistry,
    factory: l1.sipaFactory,
    forwardingTable: l1.forwardingTable,
    namePortal: l1.namePortal!,
    portal: l1.tokenPortal,
    token: l1.testToken,
    depositSubsidy,
    operationExecutor,
  }
}, SETUP_TIMEOUT)

describe("backup passkey rotation on the sandbox L1", () => {
  let one: Rotation
  let oneBefore: Awaited<ReturnType<typeof readAccountState>>
  let oneApplied: TransactionReceipt

  it(
    "finds the route live on its row alone, whatever the subsidy pays or holds",
    async () => {
      await configureSubsidy({ profit: 0n, max: 0n, minCredited: 0n })
      expect(await liveness()).toMatchObject({
        live: true,
        row: { sweepTip: TIP, beneficiaryFee: 0n },
        config: { targetRelayerProfit: 0n, maxSubsidyPerOperation: 0n, minCreditedAmount: 0n },
        balance: 0n,
      })
      // The subsidy stays empty until the test that meters its payment funds it.
      await configureSubsidy(LIVE_SUBSIDY)
      expect(await liveness()).toMatchObject({
        live: true,
        config: {
          targetRelayerProfit: TIP,
          maxSubsidyPerOperation: SUBSIDY_CAP,
          minCreditedAmount: MIN_CREDITED,
        },
        balance: 0n,
      })
    },
    TIMEOUT,
  )

  it(
    "prepares a one-key account's rotation, sizes its funding, and verifies the signed record",
    async () => {
      const account = await namedAccount()
      one = await rotationFor(account)

      expect(one.prepared.expectedKeys).toEqual([{ key: r1Key(account.rootKey), metadata: "0x" }])
      expect(same(one.prepared.implementation, l1.addPasskeySIPAImplementation)).toBe(true)
      expect(one.prepared.rotation.intent.nonce).toBe(0n)
      expect(one.prepared.rotation.newRecord.l2Address).toBe(account.twoKey.toString())

      const funding = await fundingAmount(publicClient, {
        tuple,
        plainWithdrawalExecutor: l1.plainWithdrawalExecutor,
        proverTip: 0n,
      })
      expect(funding.breakdown).toMatchObject({
        withdrawalFee: HARNESS_WITHDRAWAL_FEE,
        relayerTip: WITHDRAW_RELAYER_TIP,
        sweepTip: TIP,
        beneficiaryFee: 0n,
      })
      expect(one.held).toBe(one.credited + TIP)

      expect(await fundability(one)).toBe("fundable")
      const verdict = await verify(one)
      expect(verdict).toMatchObject({ verdict: "verified", keyIndex: 0n })
      oneBefore = await readAccountState(publicClient, account.owner, {
        metadataRegistry: l1.accountMetadataRegistry,
      })
      expect(oneBefore).toMatchObject({ nonce: 0n, record: account.record })
      expect(oneBefore.keys).toHaveLength(1)
    },
    TIMEOUT,
  )

  it(
    "quotes the sweep unprofitable on the tip alone: an empty subsidy pays nothing",
    async () => {
      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1.testToken,
        one.prepared.rotation.sipa,
        one.held,
      )

      const tipOnly = await quote(one)
      console.log(
        `[rotation] tip only: payout=${tipOnly.payout} floor=${tipOnly.floor} gasToCover=${tipOnly.gasToCover} base=${tipOnly.baseFeePerGas}`,
      )
      expect(tipOnly.payout).toBe(TIP)
      expect(tipOnly.payout).toBeLessThan(tipOnly.floor)
    },
    TIMEOUT,
  )

  it(
    "sweeps with nothing from the subsidy: the key is installed, the record repointed, the two-key address credited, the relayer paid the tip",
    async () => {
      const { account, prepared, add } = one
      // As prod runs the add: the subsidy pays no profit, caps at zero, and holds nothing.
      await configureSubsidy({ profit: 0n, max: 0n, minCredited: 0n })
      expect(await tokenBalance(depositSubsidy)).toBe(0n)
      const relayerBefore = await tokenBalance(relayer)

      try {
        oneApplied = await executeSweep(one.operation)
      } finally {
        await configureSubsidy(LIVE_SUBSIDY)
      }
      expect(oneApplied.status).toBe("success")

      const keys = await getAuthKeys(publicClient, account.owner)
      expect(keys).toEqual([{ key: r1Key(account.rootKey), metadata: "0x" }, backupKeyEntry(add)])
      // Prefix, envelope, then the raw credential id.
      expect(hexToBytes(keys[1]!.metadata)).toHaveLength(33 + 62 + MAX_BACKUP_CREDENTIAL_ID_BYTES)
      const after = await readAccountState(publicClient, account.owner, {
        metadataRegistry: l1.accountMetadataRegistry,
      })
      expect(after.nonce).toBe(1n)
      expect(after.record).toEqual(prepared.rotation.newRecord)

      const sweeps = await readSweepEvents(publicClient, prepared.rotation.sipa, deployBlock)
      expect(sweeps).toHaveLength(1)
      expect(sweeps[0]!.amount).toBe(one.credited)
      const deposits = portalDeposits(oneApplied)
      expect(deposits).toHaveLength(1)
      expect(deposits[0]!.recipientCommitment.toLowerCase()).toBe(
        prepared.rotation.intent.recipientCommitment.toLowerCase(),
      )
      expect(deposits[0]!.amount).toBe(one.credited)
      expect(await tokenBalance(prepared.rotation.sipa)).toBe(0n)
      expect((await tokenBalance(relayer)) - relayerBefore).toBe(TIP)

      await settle()
      expect(await fundability(one)).toBe("applied")
      // The snapshot taken before the sweep still reads as it was.
      const pinned = await readAccountState(publicClient, account.owner, {
        metadataRegistry: l1.accountMetadataRegistry,
        at: oneBefore.blockHash,
      })
      expect(pinned).toEqual(oneBefore)
      expect((await verify(one)).verdict).toBe("verified")
    },
    TIMEOUT,
  )

  it(
    "a funded subsidy quotes the sweep profitable and pays a relayer transaction its gas, less at most a fifth for refunds, and nothing below the credit floor",
    async () => {
      const rotation = await rotationFor(await namedAccount())
      const { sipa } = rotation.prepared.rotation
      await mintTestTokens(relayerWallet, publicClient, l1.testToken, sipa, rotation.held)
      await mintTestTokens(relayerWallet, publicClient, l1.testToken, depositSubsidy, SUBSIDY_FUNDS)
      const call = operationCall(rotation.operation)
      // The subsidy pays only a code-free EOA's call to the executor, at the call's gas price. The
      // executor returns the fee plus the subsidy.
      const payoutAt = async (gasPrice: bigint) =>
        (
          await publicClient.simulateContract({
            address: operationExecutor,
            abi: OperationExecutorAbi,
            functionName: "execute",
            args: [call.target, call.calldata, call.payoutToken, 0n, 0n, 0n],
            account: relayer,
            gasPrice,
          })
        ).result
      const reimbursement = async () => (await payoutAt(QUOTE_GAS_PRICE)) - TIP
      try {
        await configureSubsidy({ ...LIVE_SUBSIDY, minCredited: rotation.credited + 1n })
        expect(await reimbursement()).toBe(0n)
        await configureSubsidy({ ...LIVE_SUBSIDY, minCredited: rotation.credited })
        expect(await reimbursement()).toBeGreaterThan(0n)
        const subsidized = await quote(rotation)
        console.log(
          `[rotation] subsidized: payout=${subsidized.payout} floor=${subsidized.floor} gasToCover=${subsidized.gasToCover} base=${subsidized.baseFeePerGas}`,
        )
        expect(subsidized.payout).toBeGreaterThan(TIP)
        expect(subsidized.payout).toBeGreaterThanOrEqual(subsidized.floor)

        const subsidyBefore = await tokenBalance(depositSubsidy)
        const receipt = await executeSweep(rotation.operation, QUOTE_GAS_PRICE)
        const paid = subsidyBefore - (await tokenBalance(depositSubsidy))
        const read = (functionName: string, args: unknown[] = []) =>
          publicClient.readContract({
            address: depositSubsidy,
            abi: DepositSubsidyAbi,
            functionName,
            args,
            blockNumber: receipt.blockNumber,
          } as never) as Promise<bigint>
        const [ceiling, allowance] = await Promise.all([
          read("$sweepGasCeilings", [SipaIntent.AddPasskey]),
          read("SWEEP_GAS_DEPLOY_ALLOWANCE"),
        ])
        // The subsidy for `gas`, priced as the sweep's own block priced it. The profit equals the fee,
        // so it is the gas cost alone.
        const quoteFor = async (gas: bigint) =>
          (
            await publicClient.simulateContract({
              address: depositSubsidy,
              abi: DepositSubsidyAbi,
              functionName: "quoteSubsidy",
              args: [TIP, gas],
              account: relayer,
              gasPrice: receipt.effectiveGasPrice,
              blockNumber: receipt.blockNumber,
            })
          ).result
        console.log(
          `[rotation] meter: used=${receipt.gasUsed} ceiling=${ceiling + allowance} paid=${paid}`,
        )
        expect(receipt.gasUsed).toBeLessThan(ceiling + allowance)
        expect(paid).toBeGreaterThan(0n)
        // Never more than the transaction cost: the subsidy prices no gas the EVM refunds.
        expect(paid).toBeLessThanOrEqual(await quoteFor(receipt.gasUsed))
        // Never less than four fifths of it: the subsidy subtracts at most the EVM's refund cap.
        expect(paid).toBeGreaterThanOrEqual(await quoteFor((receipt.gasUsed * 4n) / 5n))
        expect(await getAuthKeys(publicClient, rotation.account.owner)).toHaveLength(2)
      } finally {
        await configureSubsidy(LIVE_SUBSIDY)
      }
    },
    TIMEOUT,
  )

  it(
    "judges every signature vector as the account does",
    async () => {
      const { account, prepared, backup } = one
      const hash = prepared.rotation.userOpHash
      const op = {
        ...buildAddPasskeyUserOp(prepared.rotation.intent, tuple),
        signature: "0x" as Hex,
      }
      const keys = await getAuthKeys(publicClient, account.owner)
      const auth = await webAuthnAuthArg(account.rootKey, hash)
      const withFlags = (flags: number) =>
        `${auth.authenticatorData.slice(0, 66)}${flags
          .toString(16)
          .padStart(2, "0")}${auth.authenticatorData.slice(68)}` as Hex
      const clientData = Buffer.from(auth.clientDataJSON, "utf8")
      const authData = Buffer.from(hexToBytes(auth.authenticatorData))
      const authDataWithFlags = (flags: number) => {
        const shaped = Buffer.from(authData)
        shaped[32] = flags
        return shaped
      }
      /** An assertion signed over `bytes` as its client data and `signedAuthData`, its fields at the indexes given. */
      const signedAt = async (
        bytes: Buffer,
        at: { challengeIndex: bigint; typeIndex: bigint },
        signedAuthData = authData,
      ) => {
        const signed = await account.rootKey.signClientData(bytes, signedAuthData)
        return concatHex([
          ZERO_WORD,
          encodeAbiParameters(
            parseAbiParameters("bytes32, bytes32, uint256, uint256, bytes, bytes"),
            [
              toHex(signed.signature.subarray(0, 32)),
              toHex(signed.signature.subarray(32)),
              at.challengeIndex,
              at.typeIndex,
              toHex(signed.authenticatorData),
              toHex(bytes),
            ],
          ),
        ])
      }
      /** `signedAt`, the indexes of the real assertion moved by `shift`. */
      const signedOver = (bytes: Buffer, shift: bigint, signedAuthData = authData) =>
        signedAt(
          bytes,
          { challengeIndex: auth.challengeIndex + shift, typeIndex: auth.typeIndex + shift },
          signedAuthData,
        )
      // The account reads the type field from the string's memory, where the index wraps into the
      // length word: client data of a length ending in the field's opening quote, opening with the
      // rest of the field, passes at the last index.
      const typeAtWrap = (1n << 256n) - 1n
      const throughLengthWord = Buffer.alloc(0x122, 0x20)
      throughLengthWord.write(
        `type":"webauthn.get",${auth.clientDataJSON.match(/"challenge":"[^"]*"/)![0]}`,
      )
      const vectors: Record<string, Hex> = {
        "root key": await signUserOpHash(account.rootKey, hash),
        "backup key at its index": await signUserOpHash(backup, hash, 1n),
        "root key under the backup's index": await signUserOpHash(account.rootKey, hash, 1n),
        "index past the keys": await signUserOpHash(account.rootKey, hash, 2n),
        "a key not on the account": await signUserOpHash(new SoftwareWebauthnKey(), hash),
        "another hash": await signUserOpHash(account.rootKey, keccak256(hash)),
        "no user verification": encodeR1UserOpSignature(0n, {
          ...auth,
          authenticatorData: withFlags(0x01),
        }),
        "no user presence": encodeR1UserOpSignature(0n, {
          ...auth,
          authenticatorData: withFlags(0x04),
        }),
        "backed up without eligibility": encodeR1UserOpSignature(0n, {
          ...auth,
          authenticatorData: withFlags(0x15),
        }),
        "high s": encodeR1UserOpSignature(0n, {
          ...auth,
          s: toHex(P256_N - BigInt(auth.s), { size: 32 }),
        }),
        "type index off by one": encodeR1UserOpSignature(0n, {
          ...auth,
          typeIndex: auth.typeIndex + 1n,
        }),
        "challenge index off by one": encodeR1UserOpSignature(0n, {
          ...auth,
          challengeIndex: auth.challengeIndex + 1n,
        }),
        "short authenticator data": encodeR1UserOpSignature(0n, {
          ...auth,
          authenticatorData: auth.authenticatorData.slice(0, 74) as Hex,
        }),
        "a byte-order mark before the client data": encodeR1UserOpSignature(0n, {
          ...auth,
          clientDataJSON: `\uFEFF${auth.clientDataJSON}`,
        }),
        // Encoded as bytes, which a string cannot carry: the account takes the raw bytes.
        "a byte after the client data no string holds": concatHex([
          ZERO_WORD,
          encodeAbiParameters(
            parseAbiParameters("bytes32, bytes32, uint256, uint256, bytes, bytes"),
            [
              auth.r,
              auth.s,
              auth.challengeIndex,
              auth.typeIndex,
              auth.authenticatorData,
              `${stringToHex(auth.clientDataJSON)}ff`,
            ],
          ),
        ]),
        // Signed over bytes no string holds: the account accepts them, so the sdk must too.
        "a signed byte-order mark before the client data": await signedOver(
          Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), clientData]),
          3n,
        ),
        "a signed byte after the client data": await signedOver(
          Buffer.concat([clientData, Buffer.from([0xff])]),
          0n,
        ),
        // Signed with the flags as given: only the flag policy can refuse these.
        "signed without user verification": await signedOver(
          clientData,
          0n,
          authDataWithFlags(0x01),
        ),
        "signed without user presence": await signedOver(clientData, 0n, authDataWithFlags(0x04)),
        "signed backed up without eligibility": await signedOver(
          clientData,
          0n,
          authDataWithFlags(0x15),
        ),
        "signed backup eligible": await signedOver(clientData, 0n, authDataWithFlags(0x0d)),
        "signed backed up": await signedOver(clientData, 0n, authDataWithFlags(0x1d)),
        "signed short authenticator data": await signedOver(
          clientData,
          0n,
          authData.subarray(0, 36),
        ),
        "type index at the wrap": encodeR1UserOpSignature(0n, { ...auth, typeIndex: typeAtWrap }),
        "signed type read through the length word": await signedAt(throughLengthWord, {
          challengeIndex: 21n,
          typeIndex: typeAtWrap,
        }),
        "signed type read through a length word one short": await signedAt(
          throughLengthWord.subarray(0, 0x121),
          { challengeIndex: 21n, typeIndex: typeAtWrap },
        ),
        "no key index": "0x",
        "undecodable assertion": `0x${"00".repeat(32)}dead`,
      }
      // The account looks the key up by the signature's index; the sdk takes the key it is given.
      const local = (signature: Hex) => {
        const index =
          hexToBytes(signature).length >= 32 ? Number(BigInt(slice(signature, 0, 32))) : -1
        const key = keys[index]?.key
        return !!key && verifyWebAuthnUserOpSignature(signature, key, hash).valid
      }
      const onChain = async (signature: Hex) => {
        const { result } = await publicClient.simulateContract({
          address: account.owner,
          abi: OxideAccountAbi,
          functionName: "validateUserOp",
          args: [{ ...op, signature }, hash, 0n],
          account: CANONICAL_ENTRY_POINT_V08,
        })
        return result === 0n
      }
      const verdicts: Record<string, { sdk: boolean; account: boolean }> = {}
      for (const [name, signature] of Object.entries(vectors))
        verdicts[name] = { sdk: local(signature), account: await onChain(signature) }
      for (const [name, verdict] of Object.entries(verdicts))
        expect({ name, sdk: verdict.sdk }).toEqual({ name, sdk: verdict.account })
      expect(verdicts["root key"]).toEqual({ sdk: true, account: true })
      expect(verdicts["backup key at its index"]).toEqual({ sdk: true, account: true })
      expect(verdicts["high s"]).toEqual({ sdk: false, account: false })
      expect(verdicts["a signed byte-order mark before the client data"]).toEqual({
        sdk: true,
        account: true,
      })
      expect(verdicts["a signed byte after the client data"]).toEqual({ sdk: true, account: true })
      expect(verdicts["signed without user verification"]).toEqual({ sdk: false, account: false })
      expect(verdicts["signed without user presence"]).toEqual({ sdk: false, account: false })
      expect(verdicts["signed backed up without eligibility"]).toEqual({
        sdk: false,
        account: false,
      })
      expect(verdicts["signed backup eligible"]).toEqual({ sdk: true, account: true })
      expect(verdicts["signed backed up"]).toEqual({ sdk: true, account: true })
      expect(verdicts["signed short authenticator data"]).toEqual({ sdk: false, account: false })
      expect(verdicts["type index at the wrap"]).toEqual({ sdk: false, account: false })
      expect(verdicts["signed type read through the length word"]).toEqual({
        sdk: true,
        account: true,
      })
      expect(verdicts["signed type read through a length word one short"]).toEqual({
        sdk: false,
        account: false,
      })
    },
    TIMEOUT,
  )

  it(
    "a rotation run through the entry point is applied before any sweep; the sweep then only credits",
    async () => {
      const two = await rotationFor(await namedAccount())
      const { account, prepared, signature } = two

      const run = await handleOps(
        relayerWallet,
        publicClient,
        CANONICAL_ENTRY_POINT_V08,
        [{ ...buildAddPasskeyUserOp(prepared.rotation.intent, tuple), signature }],
        relayer,
        { waitForReceipt: true },
      )
      expect(run.receipt?.status).toBe("success")
      expect(await getAuthKeys(publicClient, account.owner)).toHaveLength(2)
      await settle()
      expect(await fundability(two)).toBe("applied")

      // Nothing to sweep yet: the SIPA holds nothing.
      expect(await sweepRevert(two.operation)).toBe("SIPA__EmptyBalance")

      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1.testToken,
        prepared.rotation.sipa,
        two.held,
      )
      const receipt = await executeSweep(two.operation)
      expect(receipt.status).toBe("success")
      const sweeps = await readSweepEvents(publicClient, prepared.rotation.sipa, deployBlock)
      expect(sweeps.map((sweep) => sweep.amount)).toEqual([two.credited])
      expect(portalDeposits(receipt).map((deposit) => deposit.amount)).toEqual([two.credited])
      // No second install, no second nonce.
      expect(await getAuthKeys(publicClient, account.owner)).toHaveLength(2)
      expect(
        (
          await readAccountState(publicClient, account.owner, {
            metadataRegistry: l1.accountMetadataRegistry,
          })
        ).nonce,
      ).toBe(1n)
    },
    TIMEOUT,
  )

  it(
    "a consumed nonce is a conflict, and a forced sweep fails its record check and keeps the funds",
    async () => {
      const three = await rotationFor(await namedAccount())
      const { account, prepared } = three

      // Another operation of the root key takes the nonce the rotation was built on.
      const op: PackedUserOperation = {
        sender: account.owner,
        nonce: 0n,
        initCode: "0x",
        callData: encodeExecuteBatch([]),
        accountGasLimits: packU128LimbsToBytes32(400_000n, 100_000n),
        preVerificationGas: 0n,
        gasFees: ZERO_WORD,
        paymasterAndData: "0x",
        signature: "0x",
      }
      const signature = await signUserOpHash(
        account.rootKey,
        await getUserOpHash(publicClient, CANONICAL_ENTRY_POINT_V08, op),
      )
      const run = await handleOps(
        relayerWallet,
        publicClient,
        CANONICAL_ENTRY_POINT_V08,
        [{ ...op, signature }],
        relayer,
        { waitForReceipt: true },
      )
      expect(run.receipt?.status).toBe("success")

      const conflict = await fundability(three).catch((e: unknown) => e)
      expect(conflict).toBeInstanceOf(BackupSetConflictError)
      expect((conflict as Error).message).toMatch(/nonce is 1/)
      // The record itself is still sound; only the chain moved under it.
      expect((await verify(three)).verdict).toBe("verified")

      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1.testToken,
        prepared.rotation.sipa,
        three.held,
      )
      expect(await sweepRevert(three.operation)).toBe("AddPasskeySIPA__RecordNotSet")
      const forced = await forcedSweep(three.operation)
      expect(forced.status).toBe("reverted")
      expect(await tokenBalance(prepared.rotation.sipa)).toBe(three.held)
      expect(await getAuthKeys(publicClient, account.owner)).toHaveLength(1)
      expect(await readSweepEvents(publicClient, prepared.rotation.sipa, deployBlock)).toEqual([])
    },
    TIMEOUT,
  )

  it(
    "a record rewritten after the build is overwritten by the sweep: only the nonce guards the operation",
    async () => {
      const four = await rotationFor(await namedAccount())
      const { account, prepared } = four

      // The controller rewrites the record between the build and the sweep; the nonce stands.
      const rewritten: UserRecordArg = { ...account.record, resolverOperator: domainOwner.address }
      await updateRegistrationController(
        relayerWallet,
        publicClient,
        l1.nameRegistry,
        domainOwner.address,
      )
      await setUserRecord(
        asDomainOwner,
        publicClient,
        l1.accountMetadataRegistry,
        account.owner,
        rewritten,
      )
      await updateRegistrationController(
        relayerWallet,
        publicClient,
        l1.nameRegistry,
        l1.registrationController!,
      )

      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1.testToken,
        prepared.rotation.sipa,
        four.held,
      )
      const receipt = await executeSweep(four.operation)
      expect(receipt.status).toBe("success")
      expect(await getAuthKeys(publicClient, account.owner)).toHaveLength(2)
      const { record } = await readAccountState(publicClient, account.owner, {
        metadataRegistry: l1.accountMetadataRegistry,
      })
      expect(record?.l2Address.toLowerCase()).toBe(account.twoKey.toString().toLowerCase())
      expect(same(record!.resolverOperator, relayer)).toBe(true)
      const sweeps = await readSweepEvents(publicClient, prepared.rotation.sipa, deployBlock)
      expect(sweeps.map((sweep) => sweep.amount)).toEqual([four.credited])
    },
    TIMEOUT,
  )

  it(
    "refuses a sweep whose funding does not clear the relayer's charges",
    async () => {
      const short = await rotationFor(await namedAccount())
      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1.testToken,
        short.prepared.rotation.sipa,
        TIP / 2n,
      )
      expect(await sweepRevert(short.operation)).toBe("SIPA__SweepBelowCharges")
      expect(await tokenBalance(short.prepared.rotation.sipa)).toBe(TIP / 2n)
      expect(await fundability(short)).toBe("fundable")
    },
    TIMEOUT,
  )

  it(
    "a newer blessing keeps earlier rotations verified and marks unfunded ones superseded; their clone sweeps once deployed by hand",
    async () => {
      const previous = l1.addPasskeySIPAImplementation
      // Prepared on the implementation about to be superseded, not yet funded.
      const stale = await rotationFor(await namedAccount())
      const next = await deployAddPasskeySIPA(relayerWallet, publicClient, {
        accountFactory: l1.accountFactory!,
        nameRegistry: l1.nameRegistry,
        namePortal: l1.namePortal!,
      })
      await blessSIPAImplementation(relayerWallet, publicClient, l1.sipaFactory, next)

      expect(same(await readAddPasskeySIPAImplementation(publicClient, l1.sipaFactory), next)).toBe(
        true,
      )
      const blessed = await readBlessedImplementations(
        publicClient,
        l1.sipaFactory,
        SipaIntent.AddPasskey,
        deployBlock,
      )
      expect(blessed.map((a) => a.toLowerCase())).toEqual([
        next.toLowerCase(),
        previous.toLowerCase(),
      ])
      expect((await verify(one)).verdict).toBe("verified")

      const fresh = await rotationFor(await namedAccount())
      expect(same(fresh.prepared.implementation, next)).toBe(true)
      expect((await verify(fresh)).verdict).toBe("verified")

      expect((await verify(stale)).verdict).toBe("verified")
      expect(await fundability(stale)).toBe("superseded")
      // Funded anyway: the subsidy deploys the current implementation's clone and finds it empty.
      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1.testToken,
        stale.prepared.rotation.sipa,
        stale.held,
      )
      expect(await sweepRevert(stale.operation)).toBe("SIPA__EmptyBalance")

      // Recovery: deploy the clone the rotation was prepared on, then sweep it in place.
      const { deployArgs, sipa } = stale.prepared.rotation
      const deployed = await relayerWallet.writeContract({
        address: l1.sipaFactory,
        abi: SIPAFactoryAbi,
        functionName: "deploySIPA",
        args: [
          deployArgs.implementation,
          deployArgs.intentHash,
          deployArgs.recoveryCommitment,
          deployArgs.rollupVersion,
          deployArgs.resweepable,
          deployArgs.forwardingTable,
        ],
        account: relayerWallet.account!,
        chain: foundry,
      })
      await publicClient.waitForTransactionReceipt({ hash: deployed })
      const { args } = decodeFunctionData({
        abi: DepositSubsidyAbi,
        data: toHex(stale.operation.calldata),
      })
      const [, , , , token, payee, intentData, proofs] = args as unknown as [
        Address,
        number,
        Hex,
        boolean,
        Address,
        Address,
        Hex,
        Hex,
      ]
      const swept = await relayerWallet.writeContract({
        address: depositSubsidy,
        abi: DepositSubsidyAbi,
        functionName: "sweepForSubsidy",
        args: [sipa, token, payee, intentData, proofs],
        gas: FORCED_GAS,
        account: relayerWallet.account!,
        chain: foundry,
      })
      const receipt = await publicClient.waitForTransactionReceipt({ hash: swept })
      expect(receipt.status).toBe("success")
      expect(await getAuthKeys(publicClient, stale.account.owner)).toHaveLength(2)
      expect(await tokenBalance(sipa)).toBe(0n)
      expect(portalDeposits(receipt).map((deposit) => deposit.amount)).toEqual([stale.credited])
      await settle()
      expect(await fundability(stale)).toBe("applied")
    },
    TIMEOUT,
  )
})
