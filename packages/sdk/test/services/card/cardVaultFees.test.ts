import type { ContractArtifact, FunctionAbi } from "@aztec-labs/aztec.js/abi"
import { FunctionType } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees, GasSettings } from "@aztec-labs/stdlib/gas"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Network } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import type { CardVaultHandle } from "../../../src/services/card/cardVaultKeys"
import { CardVaultService } from "../../../src/services/card/CardVaultService"

const address = (n: bigint) => new AztecAddress(new Fr(n))
const USER = address(1n)
const SPONSOR = address(2n)
const vault = { address: address(3n) } as CardVaultHandle

const u128 = { kind: "integer", sign: "unsigned", width: 128 } as const
const setCaps: FunctionAbi = {
  name: "set_caps",
  functionType: FunctionType.PRIVATE,
  isOnlySelf: false,
  isStatic: false,
  isInitializer: false,
  parameters: [
    { name: "per_txn", type: u128, visibility: "private" },
    { name: "per_day", type: u128, visibility: "private" },
  ],
  returnTypes: [],
  errorTypes: {},
}
const artifact = {
  name: "Vault",
  functions: [setCaps],
  nonDispatchPublicFunctions: [],
} as unknown as ContractArtifact

/** Stops a send once the wallet has its payload: nothing past it concerns the fee. */
class Captured extends Error {}

function world(opts: { network: Network; sponsor?: AztecAddress }) {
  const sent: { payload: ExecutionPayload; from: AztecAddress }[] = []
  const wallet = {
    contractService: {
      getContractRecord: async () => ({ address: opts.sponsor, meta: undefined }),
      getNetwork: () => opts.network,
      registerContractWithAddress: async () => undefined,
    },
    getGasSettings: async () =>
      GasSettings.fallback({ maxFeesPerGas: new GasFees(1, 1), gasLimits: new Gas(10, 10) }),
    sendTx: async (payload: ExecutionPayload, { from }: { from: AztecAddress }) => {
      sent.push({ payload, from })
      throw new Captured()
    },
  }
  const service = new CardVaultService(
    wallet as never,
    { getAddress: () => USER } as never,
    {} as never,
    artifact,
    {} as never,
  )
  return { sent, service }
}

describe("the fee of a Vault transaction", () => {
  it("is paid by the network's SponsorFPC, with the user's account as the Vault's caller", async () => {
    const { sent, service } = world({ network: Network.TESTNET, sponsor: SPONSOR })
    const { txHash, txPromise } = await service.setCaps(vault, 1n, 2n)
    const [hash] = await Promise.allSettled([txHash, txPromise])
    expect(hash).toMatchObject({ status: "rejected", reason: expect.any(Captured) })

    const { payload, from } = sent[0]!
    expect(from).toEqual(USER)
    expect(payload.feePayer).toEqual(SPONSOR)
    expect(payload.calls.map(({ name, to }) => [name, to])).toEqual([
      ["fee_entrypoint_private", SPONSOR],
      ["set_caps", vault.address],
    ])
  })

  it.each([
    ["the network publishes no SponsorFPC", { network: Network.TESTNET }],
    ["the network is mainnet", { network: Network.MAINNET, sponsor: SPONSOR }],
  ])("is refused as unavailable when %s", async (_, opts) => {
    const { sent, service } = world(opts)
    await expect(service.setCaps(vault, 1n, 2n)).rejects.toMatchObject({
      code: "card.vaultUnavailable",
    })
    expect(sent).toEqual([])
  })
})
