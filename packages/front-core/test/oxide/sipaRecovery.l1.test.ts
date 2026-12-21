// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployMulticall3 } from "@aztec-labs/ethereum/contracts"
import { createLogger } from "@aztec-labs/foundation/log"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  toBytes,
  erc20Abi,
  parseEther,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  deployContract,
  deployDepositSIPAFactory,
  deployMockLegacyDepositPool,
  deployForwardingTable,
  deployOxideAccountFactory,
} from "@obsidion/l1-contracts/deploy/index.js"
import {
  predictAccountAddress,
  encodeAccountInitCode,
  getAuthKeys,
} from "@obsidion/l1-contracts/account.js"
import {
  MintableTokenAbi,
  MintableTokenBytecode,
  VerifiedDepositSIPAFactoryAbi,
  VerifiedDepositSIPAFactoryBytecode,
} from "@obsidion/l1-contracts/artifacts.js"
import { predictSIPA, readSIPAImplementation } from "@obsidion/l1-contracts/sipa_factory.js"
import { predictLegacySIPA } from "@obsidion/l1-contracts/legacy_sipa.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { startL1Sim } from "@obsidion/l1-sim"
import { buildDepositIntent, deriveRecoveryAddress, predictSipaAddress } from "@obsidion/sdk"
import {
  runSipaRecovery,
  sipaDeployArgCandidates,
  type EncodedSipaDeploy,
  type SipaRecoverCandidate,
  type SipaRecoveryDeps,
} from "../../src/oxide/sipaRecovery"
import { signAccountDigest } from "../../src/oxide/accountSignature"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import {
  createSipaDeposits,
  type SipaDeposit,
  type SipaOrigin,
} from "../../src/engine/deposits/sipaDeposits"

/** A real store holding `record` as the recovery screen finds it. */
async function savedDeposit(record: Pick<SipaDeposit, "sipaAddress"> & Partial<SipaDeposit>) {
  const store = createSipaDeposits({
    db: openDatabase(memoryBackend()),
    account: true,
    now: () => Date.now(),
  })
  await store.apply(record.sipaAddress, {
    type: "discovered",
    fields: {
      phase: "recoverable",
      recipientL2Address: "0x01",
      messageSecret: "",
      recipientHash: "",
      recoveryAddress: "",
      l1ChainId: foundry.id,
      networkId: "0x01",
      amountAtomic: (10n ** 18n).toString(),
      tokenSymbol: "TOK",
      startTime: 0,
      ...record,
    },
  })
  return store
}

const deployer = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)
const bootstrap = privateKeyToAccount(`0x${"42".repeat(32)}`)
const target = privateKeyToAccount(`0x${"77".repeat(32)}`).address
const salt = new Fr(123n)
const stealth = { scalar: 55n, publicKey: secp256k1.ProjectivePoint.BASE.multiply(55n).toAffine() }
const rollupVersion = 7n
const amount = 1000n

let stop: () => Promise<void>
let client: PublicClient
let wallet: WalletClient
let token: Address
let accountFactory: Address
let factory: Address
let forwardingTable: Address

beforeAll(async () => {
  const l1 = await startL1Sim({ hardfork: "osaka" })
  stop = l1.stop
  // The L1 sim mines each transaction as it arrives: viem's default for a chain with no block time
  // polls a receipt every 4s.
  const pollingInterval = 50
  client = createPublicClient({ chain: foundry, pollingInterval, transport: http(l1.rpcUrl) })
  wallet = createWalletClient({
    account: deployer,
    chain: foundry,
    pollingInterval,
    transport: http(l1.rpcUrl),
  })
  await deployMulticall3(
    createExtendedL1Client([l1.rpcUrl], deployer, foundry),
    createLogger("wallet-recovery"),
  )
  token = await deployContract(wallet, client, MintableTokenAbi, MintableTokenBytecode, [
    "Test",
    "T",
    18,
  ])
  accountFactory = await deployOxideAccountFactory(wallet, client)
  // Recovery never sweeps, so the table the factory pins lists no row.
  forwardingTable = await deployForwardingTable(wallet, client, {
    owner: deployer.address,
    rollupVersion,
    beneficiary: deployer.address,
    rows: [],
  })
  factory = await deployDepositSIPAFactory(wallet, client, forwardingTable)
}, 120_000)
afterAll(async () => {
  await stop?.()
})

async function balance(address: Address) {
  return client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  })
}
async function mint(address: Address) {
  await client.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      account: deployer,
      chain: foundry,
      address: token,
      abi: MintableTokenAbi,
      functionName: "mint",
      args: [address, amount],
    }),
  })
}
const readDeployed = async (address: Address) =>
  !!(await client.getCode({ address }))?.replace(/^0x$/, "")
const sendTransaction = (to: Address, data: Hex) =>
  wallet.sendTransaction({ account: deployer, chain: foundry, to, data })
const waitForReceipt = async (hash: Hex) =>
  (await client.waitForTransactionReceipt({ hash })).status === "success"
const predict = (candidate: SipaRecoverCandidate | EncodedSipaDeploy) => {
  if ("deployCall" in candidate) throw new Error("Unexpected encoded deploy")
  return predictSipaAddress(client, candidate.sipaFactory, candidate.args)
}

/** A per-type deposit factory's SIPA whose recovery `account` commits to. */
async function accountDeposit(label: string, account: Address, sipaFactory = factory) {
  const intentHash = keccak256(toBytes(label))
  const recoveryCommitment = deriveRecoveryCommitment(
    salt,
    EthAddress.fromString(account),
  ).toString() as Hex
  const sipa = await predictSIPA(client, sipaFactory, {
    intentHash,
    recoveryCommitment,
    resweepable: true,
  })
  const origin: SipaOrigin = {
    protocol: "factory",
    sipaFactory,
    implementation: await readSIPAImplementation(client, sipaFactory),
    intentHash,
    resweepable: true,
    recoveryCommitment,
    recoveryAccount: account,
    accountFactory,
    forwardingTable,
  }
  return { sipa, origin }
}

it("recovers a saved account deposit with both contracts initially undeployed, then recovers a later deposit", async () => {
  const account = await predictAccountAddress(client, accountFactory, bootstrap.address)
  const { sipa, origin } = await accountDeposit("current-recovery", account)
  const record = JSON.parse(
    JSON.stringify({
      sipaAddress: sipa,
      messageSecret: salt.toString(),
      recoveryAddress: "",
      recipientHash: new Fr(1n).toString(),
      tokenAddress: token,
      origin,
    }),
  )
  expect(await readDeployed(sipa)).toBe(false)
  expect(await readDeployed(account)).toBe(false)
  for (let attempt = 0; attempt < 2; attempt++) {
    await mint(sipa)
    const before = await balance(target)
    const store = await savedDeposit(record)
    await runSipaRecovery({
      record,
      stealthKey: stealth,
      target,
      tokens: [token],
      chainId: foundry.id,
      accountInitCode:
        attempt === 0 ? encodeAccountInitCode(accountFactory, bootstrap.address) : undefined,
      signAccount: (account, hash) =>
        signAccountDigest({
          account,
          hash,
          chainId: foundry.id,
          bootstrap,
          reader: {
            getCode: (address) => client.getCode({ address }),
            readAuthKeys: (address) => getAuthKeys(client, address),
          },
        }),
      deployment: { readDeployed, candidates: sipaDeployArgCandidates(record, []), predict },
      sendTransaction,
      waitForReceipt,
      store,
    })
    expect(await balance(target)).toBe(before + amount)
    expect(await balance(sipa)).toBe(0n)
    expect(await store.get(sipa)).toMatchObject({
      phase: "recovered",
      recoveryTxHash: expect.any(String),
    })
  }
})

it("recovers ETH and a token sent to an undeployed account deposit in one transaction", async () => {
  const account = await predictAccountAddress(client, accountFactory, bootstrap.address)
  const { sipa, origin } = await accountDeposit("eth-recovery", account)
  const record = {
    sipaAddress: sipa,
    messageSecret: salt.toString(),
    recoveryAddress: "",
    tokenAddress: zeroAddress,
    origin,
  } as never
  await waitForReceipt(
    await wallet.sendTransaction({
      account: deployer,
      chain: foundry,
      to: sipa,
      value: parseEther("0.5"),
    }),
  )
  expect(await readDeployed(sipa)).toBe(false)
  const deps: Omit<SipaRecoveryDeps, "tokens"> = {
    record,
    stealthKey: stealth,
    target,
    chainId: foundry.id,
    accountInitCode: (await readDeployed(account))
      ? undefined
      : encodeAccountInitCode(accountFactory, bootstrap.address),
    signAccount: (account, hash) =>
      signAccountDigest({
        account,
        hash,
        chainId: foundry.id,
        bootstrap,
        reader: {
          getCode: (address) => client.getCode({ address }),
          readAuthKeys: (address) => getAuthKeys(client, address),
        },
      }),
    deployment: {
      readDeployed,
      candidates: sipaDeployArgCandidates({ recipientHash: "", recoveryAddress: "", origin }, []),
      predict,
    },
    sendTransaction,
    waitForReceipt,
    store: await savedDeposit(record),
  }
  await expect(runSipaRecovery({ ...deps, tokens: [zeroAddress, token] })).rejects.toThrow()
  expect(await client.getBalance({ address: sipa })).toBe(parseEther("0.5"))
  expect(await readDeployed(sipa)).toBe(false)

  await mint(sipa)
  const before = await client.getBalance({ address: target })
  const tokensBefore = await balance(target)
  await runSipaRecovery({ ...deps, tokens: [zeroAddress, token] })

  expect(await client.getBalance({ address: sipa })).toBe(0n)
  expect(await client.getBalance({ address: target })).toBe(before + parseEther("0.5"))
  expect(await balance(sipa)).toBe(0n)
  expect(await balance(target)).toBe(tokensBefore + amount)
})

it("recovers a verified deposit above its authorization through the verified factory", async () => {
  const verifiedFactory = await deployContract(
    wallet,
    client,
    VerifiedDepositSIPAFactoryAbi,
    VerifiedDepositSIPAFactoryBytecode,
    [forwardingTable],
  )
  const account = await predictAccountAddress(client, accountFactory, bootstrap.address)
  const { sipa, origin } = await accountDeposit("verified-recovery", account, verifiedFactory)
  const authorization = {
    operationId: "authorize",
    deadline: 2_000_000_000,
    maxAmount: (amount - 1n).toString(),
    authorized: true,
  }
  const record = JSON.parse(
    JSON.stringify({
      sipaAddress: sipa,
      phase: "recoverable",
      messageSecret: salt.toString(),
      recoveryAddress: "",
      recipientHash: new Fr(1n).toString(),
      tokenAddress: token,
      origin,
      verified: { authorizations: [authorization] },
    }),
  )
  await mint(sipa)
  expect(await readDeployed(sipa)).toBe(false)
  const before = await balance(target)
  const store = await savedDeposit(record)

  await runSipaRecovery({
    record,
    stealthKey: stealth,
    target,
    tokens: [token],
    chainId: foundry.id,
    accountInitCode: (await readDeployed(account))
      ? undefined
      : encodeAccountInitCode(accountFactory, bootstrap.address),
    signAccount: (account, hash) =>
      signAccountDigest({
        account,
        hash,
        chainId: foundry.id,
        bootstrap,
        reader: {
          getCode: (address) => client.getCode({ address }),
          readAuthKeys: (address) => getAuthKeys(client, address),
        },
      }),
    deployment: { readDeployed, candidates: sipaDeployArgCandidates(record, []), predict },
    sendTransaction,
    waitForReceipt,
    store,
  })

  expect(await balance(target)).toBe(before + amount)
  expect(await balance(sipa)).toBe(0n)
  expect(
    await client.readContract({
      address: verifiedFactory,
      abi: VerifiedDepositSIPAFactoryAbi,
      functionName: "isSIPA",
      args: [sipa],
    }),
  ).toBe(true)
  expect(await store.get(sipa)).toMatchObject({ phase: "recovered" })
})

describe.each([false, true])("historical persisted deposit (resweepable=%s)", (resweepable) => {
  it("reconstructs a codeless address and moves its funds through the old recovery protocol", async () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL("../../../l1-contracts/test/fixtures/legacy_sipa.json", import.meta.url),
        "utf8",
      ),
    )
    const pool = await deployMockLegacyDepositPool(wallet, client, rollupVersion)
    const legacyFactory = await deployContract(
      wallet,
      client,
      fixture.contracts.SIPAFactory.abi,
      fixture.contracts.SIPAFactory.bytecode,
      [deployer.address],
    )
    const legacyImplementation = await deployContract(
      wallet,
      client,
      fixture.contracts.DepositSIPA.abi,
      fixture.contracts.DepositSIPA.bytecode,
      [pool, 1n],
    )
    await client.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        account: deployer,
        chain: foundry,
        address: legacyFactory,
        abi: fixture.contracts.SIPAFactory.abi,
        functionName: "bless",
        args: [legacyImplementation],
      }),
    })
    const recipientHash = new Fr(2n).toString() as Hex
    const recoveryAddress = deriveRecoveryAddress(stealth.publicKey, salt).toString() as Address
    const intent = buildDepositIntent({
      implementation: legacyImplementation,
      recipientCommitment: recipientHash,
    })
    const sipa = await predictLegacySIPA(client, legacyFactory, {
      implementation: legacyImplementation,
      intentHash: intent.intentHash,
      recoveryAddress,
      rollupVersion,
      resweepable,
    })
    const record = JSON.parse(
      JSON.stringify({
        sipaAddress: sipa,
        recipientHash,
        messageSecret: salt.toString(),
        recoveryAddress,
        tokenAddress: token,
      }),
    )
    expect(record.origin).toBeUndefined()
    expect(await readDeployed(sipa)).toBe(false)
    for (let attempt = 0; attempt < 2; attempt++) {
      await mint(sipa)
      const before = await balance(target)
      const store = await savedDeposit(record)
      await runSipaRecovery({
        record,
        stealthKey: stealth,
        target,
        tokens: [token],
        chainId: foundry.id,
        deployment: {
          readDeployed,
          candidates: sipaDeployArgCandidates(record, [
            {
              sipaFactory: legacyFactory,
              implementation: legacyImplementation,
              rollupVersion,
            },
          ]),
          predict: (candidate) => {
            if (candidate.protocol !== "legacy-eoa") throw new Error("Unexpected protocol")
            return predictLegacySIPA(client, candidate.sipaFactory, candidate.args)
          },
        },
        sendTransaction,
        waitForReceipt,
        store,
      })
      expect(await balance(target)).toBe(before + amount)
      expect(await balance(sipa)).toBe(0n)
      expect(await store.get(sipa)).toMatchObject({
        phase: "recovered",
        recoveryTxHash: expect.any(String),
      })
    }
  })
})
