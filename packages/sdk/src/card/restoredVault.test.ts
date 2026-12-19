import { afterEach, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { TokenContractArtifact } from "@aztec-labs/noir-contracts.js/Token"
import {
  computeContractAddressFromInstance,
  getContractClassFromArtifact,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { encodeArguments, FunctionType, type FunctionAbi } from "@aztec-labs/stdlib/abi"
import type { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { ContractService, Network, NodeContractServiceStorage } from "@obsidion/contracts"
import {
  cardConfigurationHashes,
  cardProgramFields,
  type CardProgramConfig,
} from "./configuration.js"
import { restoreCardVault } from "./restoredVault.js"
const { default: fixture } = await import("./fixtures/fast-withdrawal-v1.json", {
  with: { type: "json" },
})

afterEach(() => vi.restoreAllMocks())
async function context() {
  const classId = (await getContractClassFromArtifact(TokenContractArtifact)).id
  const secret = new Fr(42)
  const { publicKeys } = await deriveKeys(secret)
  const controller = AztecAddress.fromNumberUnsafe(9)
  const make = async (salt: number, immutablesHash: Fr): Promise<ContractInstanceWithAddress> => {
    const preimage = {
      version: 2 as const,
      salt: new Fr(salt),
      deployer: controller,
      currentContractClassId: classId,
      originalContractClassId: classId,
      initializationHash: Fr.ZERO,
      immutablesHash,
      publicKeys,
    }
    return { ...preimage, address: await computeContractAddressFromInstance(preimage) }
  }
  // These actual address preimages stand in for deployed contracts. No monetary success is simulated.
  const dependencies = await Promise.all([1, 2, 3, 4].map((i) => make(i, new Fr(i))))
  const [token, record, cosigner, verifier] = dependencies as [
    ContractInstanceWithAddress,
    ContractInstanceWithAddress,
    ContractInstanceWithAddress,
    ContractInstanceWithAddress,
  ]
  const program: CardProgramConfig = {
    config_version: 1n,
    posting_version: 1n,
    chain_id: new Fr(1),
    protocol_version: new Fr(6),
    rollup_id: [11n, 12n],
    program_id_hash: [13n, 14n],
    token: token.address,
    token_decimals: 6n,
    currency: 0x555344n,
    currency_decimals: 2n,
    record_registry: record.address,
    cosigner_registry: cosigner.address,
    posting_profile: 1n,
    cosigner_profile: 1n,
    credential_verifier: verifier.address,
    credential_policy: 1n,
    debit_limit: 1000000n,
    debit_window: 2592000n,
    independent_withdraw_delay: 3024000n,
    request_window: 180n,
    sponsor_controller: controller,
    portal: EthAddress.fromNumber(1),
    executor: EthAddress.fromNumber(2),
    sponsor_recipient: EthAddress.fromNumber(3),
    payout_profile: 1n,
    executor_fee: 0n,
    vault_class: classId,
    buffer_class: classId,
    token_class: classId,
    record_registry_class: classId,
    cosigner_registry_class: classId,
    credential_verifier_class: classId,
  }
  const programHash = (
    await cardConfigurationHashes({
      program,
      buffer: AztecAddress.ZERO,
      initial_cardholder: controller,
    })
  ).program
  const buffer = await make(5, programHash)
  const config = { program, buffer: buffer.address, initial_cardholder: controller }
  const hashes = await cardConfigurationHashes(config)
  const instance = await make(6, hashes.vault)
  const instances = new Map(
    [...dependencies, buffer, instance].map((value) => [value.address.toString(), value]),
  )
  const node = {
    getContract: vi.fn(async (address: AztecAddress) => instances.get(address.toString())),
  }
  const registerContract = vi.fn(async () => {})
  const wallet = { registerContract } as unknown as BaseWallet
  const contracts = new ContractService(
    new NodeContractServiceStorage(Network.TESTNET),
    undefined,
    undefined,
    Network.TESTNET,
    {
      source: "local-ledger",
      oxideEnvProfile: null,
      resolveClassArtifact: async () => TokenContractArtifact,
    },
  )
  const simulate = vi.fn(async () => ({ result: undefined }))
  vi.spyOn(Contract, "at").mockReturnValue({
    methods: { store_immutables: vi.fn(() => ({ simulate })) },
  } as unknown as Contract)
  return {
    config,
    hashes,
    secret,
    instance,
    instances,
    node,
    registerContract,
    wallet,
    contracts,
    simulate,
    descriptor: {
      address: instance.address,
      classId,
      programConfigHash: hashes.program,
      config,
      secret,
    },
  }
}

it("serializes every configuration field in the processed ABI order", async () => {
  const f = await context()
  const abi: FunctionAbi = {
    name: "store_immutables",
    functionType: FunctionType.UTILITY,
    isOnlySelf: false,
    errorTypes: {},
    isInitializer: false,
    isStatic: false,
    parameters: fixture.storeImmutablesParameters as FunctionAbi["parameters"],
    returnTypes: [],
  }
  const encoded = encodeArguments(abi, [f.config])
  expect(encoded.map((x) => x.toString())).toEqual(
    [
      ...cardProgramFields(f.config.program),
      f.config.buffer.toField(),
      f.config.initial_cardholder.toField(),
    ].map((x) => x.toString()),
  )
})
it("checks the exact address and full commitment before restoring registered Vault keys and local configuration", async () => {
  const f = await context()
  const restored = await restoreCardVault(f.wallet, f.contracts, f.node, f.descriptor)
  expect(restored.vault.address.equals(f.instance.address)).toBe(true)
  expect(f.registerContract).toHaveBeenCalledTimes(6)
  expect(f.registerContract).toHaveBeenCalledWith(f.instance, TokenContractArtifact, f.secret)
  expect(f.simulate).toHaveBeenCalledOnce()
})
it("refuses changed configuration, wrong privacy keys and upgraded dependencies before registration", async () => {
  const f = await context()
  await expect(
    restoreCardVault(f.wallet, f.contracts, f.node, {
      ...f.descriptor,
      config: { ...f.config, program: { ...f.config.program, debit_limit: 2n } },
    }),
  ).rejects.toThrow()
  await expect(
    restoreCardVault(f.wallet, f.contracts, f.node, { ...f.descriptor, secret: new Fr(43) }),
  ).rejects.toThrow()
  const dependency = f.instances.get(f.config.program.token.toString())!
  f.instances.set(dependency.address.toString(), { ...dependency, currentContractClassId: Fr.ZERO })
  await expect(restoreCardVault(f.wallet, f.contracts, f.node, f.descriptor)).rejects.toThrow()
  expect(f.registerContract).not.toHaveBeenCalled()
  expect(f.simulate).not.toHaveBeenCalled()
})
