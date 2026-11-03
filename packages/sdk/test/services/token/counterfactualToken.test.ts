/** A token service registers a token the node does not hold from the instance its immutables commit to. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractArtifact, FunctionCall } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import { ContractService } from "@obsidion/contracts"
import { predictOxideTokenInstanceWithArtifact } from "../../../src/oxide/token/tokenRegistration.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"

const IMMUTABLES: OxideTokenImmutables = {
  portal: EthAddress.fromNumber(1),
  teeRegistry: EthAddress.fromNumber(2),
  name: "Counterfactual",
  symbol: "CF",
  decimals: 18,
  maxNoteAmount: 10n ** 24n,
}

let artifact: ContractArtifact
let counterfactual: ContractInstanceWithAddress
/** The instances the current wallet's node or PXE holds. */
let known = new Set<string>()

beforeAll(async () => {
  const json = await import(
    "../../../../contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
    { with: { type: "json" } }
  )
  artifact = loadContractArtifact(json.default as NoirCompiledContract)
  counterfactual = await predictOxideTokenInstanceWithArtifact(artifact, IMMUTABLES)
  vi.spyOn(ContractService, "getInstance").mockReturnValue({
    registerContractWithName: async () => undefined,
    // As in profile mode: an address-anchored lookup needs the instance.
    getArtifactForContract: async (_name: string, address?: AztecAddress) => {
      if (address && !known.has(address.toString()))
        throw new Error("Historical contract instance is missing")
      return artifact
    },
    getContractWithArtifactAndAddress: async (address: AztecAddress) => ({ address }),
  } as unknown as ContractService)
})

afterAll(() => vi.restoreAllMocks())

afterEach(() => TokenService.setImmutablesSource(undefined))

const holder = AztecAddress.fromNumberUnsafe(42)
const account = { getAddress: () => holder } as never

/** A wallet whose node holds `published`, and which records what it registers and the utilities it runs. */
function walletWithNode(published?: ContractInstanceWithAddress) {
  const registered: ContractInstanceWithAddress[] = []
  const utilities: FunctionCall[] = []
  known = new Set(published ? [published.address.toString()] : [])
  const register = async (instance: ContractInstanceWithAddress) => {
    registered.push(instance)
    known.add(instance.address.toString())
  }
  const wallet = {
    getAccounts: async () => [{ item: holder }],
    node: { getContract: vi.fn(async () => published) },
    pxe: {
      getContractInstance: async () => undefined,
      getContractArtifact: async () => undefined,
      registerContractClass: async () => undefined,
      registerContract: register,
    },
    registerContract: async (instance: ContractInstanceWithAddress) => {
      await register(instance)
      return instance
    },
    executeUtility: async (call: FunctionCall) => {
      utilities.push(call)
      return { result: undefined, offchainEffects: [] }
    },
  }
  return { wallet: wallet as unknown as ObsidionWallet, registered, utilities, node: wallet.node }
}

describe("TokenService counterfactual tokens", () => {
  it("registers a published token from the node without reading its immutables", async () => {
    const published = { ...counterfactual }
    const { wallet, registered } = walletWithNode(published)
    const source = vi.fn(async () => IMMUTABLES)
    TokenService.setImmutablesSource(source)

    await TokenService.create(wallet, account, counterfactual.address)

    expect(registered).toEqual([published])
    expect(source).not.toHaveBeenCalled()
  })

  it("registers an unpublished token from its immutables and stores them", async () => {
    const { wallet, registered, utilities, node } = walletWithNode()
    TokenService.setImmutablesSource(async () => IMMUTABLES)

    const service = await TokenService.create(wallet, account, counterfactual.address)

    expect(node.getContract).toHaveBeenCalledWith(counterfactual.address)
    expect(registered).toHaveLength(1)
    expect(registered[0]!.address).toEqual(counterfactual.address)
    expect(registered[0]!.currentContractClassId).toEqual(counterfactual.currentContractClassId)

    await service.getTokenContract()
    expect(utilities.map((call) => [call.name, call.to])).toEqual([
      ["store_immutables", counterfactual.address],
    ])
  })

  it("refuses immutables that do not give the token", async () => {
    const { wallet, registered } = walletWithNode()
    TokenService.setImmutablesSource(async () => ({ ...IMMUTABLES, symbol: "OTHER" }))

    await expect(TokenService.create(wallet, account, counterfactual.address)).rejects.toThrow(
      `Token ${counterfactual.address} is not published, and its immutables give`,
    )
    expect(registered).toEqual([])
  })

  it("refuses an unpublished token without an immutables source", async () => {
    const { wallet } = walletWithNode()

    await expect(TokenService.create(wallet, account, counterfactual.address)).rejects.toThrow(
      /Contract not found on-chain/,
    )
  })
})
