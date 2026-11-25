// @vitest-environment node
/**
 * Legacy SIPA parity for the ERC-1167 clone derivation, intent shape. Deploys the legacy SIPAFactory and its
 * DepositSIPA implementation (the end-to-end fixture's bytecode) on an L1 sim of its own, and asserts three
 * derivations agree for two intents, a deposit-shaped `intentHash` and a registration commitment
 * (`keccak256(registrationData)`): the offline `computeSIPAAddress`, an independent viem CREATE2 over the OZ 5.6.1
 * clone init code, and the factory's own `predictSIPA`.
 */

import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodePacked,
  getContractAddress,
  http,
  keccak256,
  parseAbiParameters,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { deployContract, deployMockLegacyDepositPool } from "@obsidion/l1-contracts/deploy/index.js"
import { predictLegacySIPA } from "@obsidion/l1-contracts/legacy_sipa.js"
import { startL1Sim } from "@obsidion/l1-sim"
import { computeSIPAAddress } from "../../../../src/core/services/deposits/sipa"
import {
  encodeRegistrationData,
  registrationCommitment,
} from "../../../../src/oxide/oxideRegistrationData"
import type { RegistrationIntent } from "@obsidion/core/types"

const deployer = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)

const BASE = {
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
}

// A representative record, so the registration `intentHash` is a real keccak256(registrationData).
const RECORD: RegistrationIntent = {
  owner: "0x00000000000000000000000000000000000000a1",
  nameHash: `0x${"11".repeat(32)}`,
  record: {
    l2Address: `0x${"cd".repeat(32)}`,
    rollupVersion: BASE.rollupVersion,
    publicKey: { x: 5n, y: 7n },
    resolverOperator: "0x00000000000000000000000000000000000000e0",
  },
  fee: 1n,
  beneficiary: "0x00000000000000000000000000000000000000b5",
  recipientCommitment: `0x${"ef".repeat(32)}`,
  namePortalRecipient: `0x${"00".repeat(32)}`,
}

/** Independent viem reconstruction of the OZ `Clones._cloneCodeWithImmutableArgs` init code. */
function cloneInitCode(implementation: Address, args: Hex): Hex {
  const argsByteLength = (args.length - 2) / 2
  return encodePacked(
    ["bytes1", "uint16", "bytes17", "address", "bytes15", "bytes"],
    [
      "0x61",
      argsByteLength + 0x2d,
      "0x3d81600a3d39f3363d3d373d3d3d363d73",
      implementation,
      "0x5af43d82803e903d91602b57fd5bf3",
      args,
    ],
  )
}

/** abi.encode(SIPA.Args) — the four intent-shape words, `intentHash` first. */
function abiEncodedArgs(intentHash: Buffer, resweepable: boolean): Hex {
  return encodeAbiParameters(parseAbiParameters("bytes32, address, uint256, bool"), [
    `0x${intentHash.toString("hex")}` as Hex,
    BASE.recoveryAddress.toString() as `0x${string}`,
    BASE.rollupVersion,
    resweepable,
  ])
}

let stop: (() => Promise<void>) | undefined
let client: PublicClient
let registry: Address
let implementation: Address

beforeAll(async () => {
  const l1 = await startL1Sim({ hardfork: "osaka" })
  stop = l1.stop
  // The L1 sim mines each transaction as it arrives: viem's default for a chain with no block time
  // polls a receipt every 4s.
  const pollingInterval = 50
  client = createPublicClient({ chain: foundry, pollingInterval, transport: http(l1.rpcUrl) })
  const wallet: WalletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    pollingInterval,
    transport: http(l1.rpcUrl),
  })
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        "../../../../../../vendor/oxide/yarn-project/end-to-end/src/test_utils/fixtures/legacy_sipa.json",
        import.meta.url,
      ),
      "utf8",
    ),
  )
  const pool = await deployMockLegacyDepositPool(wallet, client, BASE.rollupVersion)
  registry = await deployContract(
    wallet,
    client,
    fixture.contracts.SIPAFactory.abi,
    fixture.contracts.SIPAFactory.bytecode,
    [deployer.address],
  )
  implementation = await deployContract(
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
      address: registry,
      abi: fixture.contracts.SIPAFactory.abi,
      functionName: "bless",
      args: [implementation],
    }),
  })
}, 120_000)
afterAll(async () => {
  await stop?.()
})

/** The address each derivation gives for one intent: offline, independent viem CREATE2, the factory's own. */
async function derivations(intentHash: Buffer, resweepable: boolean) {
  const offline = computeSIPAAddress({
    sipaFactory: EthAddress.fromString(registry),
    implementation: EthAddress.fromString(implementation),
    intentHash,
    ...BASE,
    resweepable,
  }).toString()
  const viem = getContractAddress({
    opcode: "CREATE2",
    from: registry,
    salt: `0x${"00".repeat(32)}`,
    bytecode: cloneInitCode(implementation, abiEncodedArgs(intentHash, resweepable)),
  })
  const onChain = await predictLegacySIPA(client, registry, {
    implementation,
    intentHash: `0x${intentHash.toString("hex")}`,
    recoveryAddress: BASE.recoveryAddress.toString() as Address,
    rollupVersion: BASE.rollupVersion,
    resweepable,
  })
  return [offline, viem, onChain].map((address) => address.toLowerCase())
}

describe("legacy SIPA parity against a deployed SIPAFactory", () => {
  it("offline == viem CREATE2 == predictSIPA for a deposit intent", async () => {
    const intentHash = Buffer.from(
      "2d2b85117fb7b9c18c24f74d964a952070dc83713469c0493c8ac1bcbed0e171",
      "hex",
    )
    const [offline, viem, onChain] = await derivations(intentHash, true)
    expect(offline).toBe(viem)
    expect(offline).toBe(onChain)
  })

  it("offline == viem CREATE2 == predictSIPA for a registration intent (intentHash = keccak256(record))", async () => {
    const commitment = registrationCommitment(RECORD)
    // Sanity: the commitment is keccak256 of the encoded record.
    expect(commitment).toBe(keccak256(encodeRegistrationData(RECORD)))
    const intentHash = Buffer.from(commitment.slice(2), "hex")
    // A registration SIPA is one-shot (resweepable = false).
    const [offline, viem, onChain] = await derivations(intentHash, false)
    expect(offline).toBe(viem)
    expect(offline).toBe(onChain)
  })
})
