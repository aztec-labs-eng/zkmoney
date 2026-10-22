/** A token service registers a token the node does not hold from the instance its immutables commit to. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import { ContractService } from "@obsidion/contracts"
import {
  predictOxideTokenInstanceWithArtifact,
  registerOxideTokenWithArtifact,
} from "@oxide/oxide-client/token_registration.js"
import { TokenService } from "../../src/services/TokenService.js"
import type { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

vi.mock("@oxide/oxide-client/token_registration.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@oxide/oxide-client/token_registration.js")>()
  return {
    ...real,
    predictOxideTokenInstanceWithArtifact: vi.fn(real.predictOxideTokenInstanceWithArtifact),
    registerOxideTokenWithArtifact: vi.fn(async () => ({})),
  }
})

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
    "../../../contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
    { with: { type: "json" } }
  )
  artifact = loadContractArtifact(json.default as NoirCompiledContract)
  counterfactual = await predictOxideTokenInstanceWithArtifact(artifact, IMMUTABLES)
  ContractService.adoptInstance({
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

beforeEach(() => {
  vi.mocked(predictOxideTokenInstanceWithArtifact).mockClear()
  vi.mocked(registerOxideTokenWithArtifact).mockClear()
})

afterEach(() => TokenService.setImmutablesSource(undefined))

const holder = AztecAddress.fromNumberUnsafe(42)
const account = { getAddress: () => holder } as never

/** A wallet whose node holds `published` and whose PXE records what it registers. */
function walletWithNode(published?: ContractInstanceWithAddress) {
  const registered: ContractInstanceWithAddress[] = []
  known = new Set(published ? [published.address.toString()] : [])
  const wallet = {
    getAccounts: async () => [{ item: holder }],
    node: { getContract: vi.fn(async () => published) },
    pxe: {
      getContractInstance: async () => undefined,
      getContractArtifact: async () => undefined,
      registerContractClass: async () => undefined,
      registerContract: async (instance: ContractInstanceWithAddress) => {
        registered.push(instance)
        known.add(instance.address.toString())
      },
    },
  }
  return { wallet: wallet as unknown as ObsidionWallet, registered, node: wallet.node }
}

describe("TokenService counterfactual tokens", () => {
  it("registers a published token from the node without predicting it", async () => {
    const published = { ...counterfactual }
    const { wallet, registered } = walletWithNode(published)
    const source = vi.fn(async () => IMMUTABLES)
    TokenService.setImmutablesSource(source)

    await TokenService.create(wallet, account, counterfactual.address)

    expect(registered).toEqual([published])
    expect(predictOxideTokenInstanceWithArtifact).not.toHaveBeenCalled()
    expect(source).not.toHaveBeenCalled()
  })

  it("registers an unpublished token from its immutables and stores them", async () => {
    const { wallet, registered, node } = walletWithNode()
    TokenService.setImmutablesSource(async () => IMMUTABLES)

    const service = await TokenService.create(wallet, account, counterfactual.address)

    expect(node.getContract).toHaveBeenCalledWith(counterfactual.address)
    expect(registered).toHaveLength(1)
    expect(registered[0]!.address).toEqual(counterfactual.address)
    expect(registered[0]!.currentContractClassId).toEqual(counterfactual.currentContractClassId)

    await service.getTokenContract()
    expect(registerOxideTokenWithArtifact).toHaveBeenCalledWith(
      wallet,
      artifact,
      IMMUTABLES,
      counterfactual.address,
    )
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
