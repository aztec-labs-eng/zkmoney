import { memoryStore, type DepositTokens, type SpotAsset } from "@obsidion/front-core/headless"
import { afterEach, expect, it, vi } from "vitest"
import { decodeFunctionData, encodeFunctionResult, parseAbi, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import { openInvestDeposits } from "../src/app/investDeposit"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const WETH = address("e0")
const WBTC = address("b0")
const PORTALS: Record<string, Address> = { [WETH]: address("e7"), [WBTC]: address("b7") }

const spot = (id: string, underlying: Address) =>
  ({ id, decimals: 18, held: { underlying, portal: PORTALS[underlying] } } as unknown as SpotAsset)
const coin = (symbol: string, token: Address) => ({
  address: token,
  symbol,
  decimals: 18,
  settlesIn: token,
  swapped: false,
})

const L1 = parseAbi([
  "function rowFor(address token, address sipaFactory) view returns (address, address, uint128, uint128)",
  "function TX_AMOUNT_CAP() view returns (uint256)",
])

/** The forwarding table and the portals' caps, as the L1 node serves them. */
const serveL1 = async (_url: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body))
  const one = ({ id, params }: { id: number; params: [{ data: Hex }] }) => {
    const { functionName, args } = decodeFunctionData({ abi: L1, data: params[0].data })
    const result =
      functionName === "rowFor"
        ? encodeFunctionResult({
            abi: L1,
            functionName,
            result: [PORTALS[args[0].toLowerCase()]!, address("be"), 0n, 1n],
          })
        : encodeFunctionResult({ abi: L1, functionName, result: 10n ** 18n })
    return { jsonrpc: "2.0", id, result }
  }
  return Response.json(Array.isArray(body) ? body.map(one) : one(body))
}

/** The account's deposit sheet over fakes, whose `wallet` each request waits for last. */
function open(wallet: { ready(): Promise<unknown> }) {
  const read = <T>(value: T) => ({ read: async () => value })
  const none = { records: [], loaded: true, hydrated: true, failed: false }
  const tokens = { options: [coin("WETH", WETH), coin("WBTC", WBTC)] } as unknown as DepositTokens
  const deployment = {
    forwardingTable: address("fb"),
    bridges: [WETH, WBTC].map((token) => ({
      token,
      underlying: token,
      portal: PORTALS[token],
    })),
  }
  const session = {
    identity: memoryStore({ value: { handle: "alice", address: `0x${"a1".repeat(32)}` } }),
    registrations: { view: memoryStore(none) },
    withdrawals: { list: memoryStore(none) },
    sipaDeposits: { view: memoryStore(none) },
    sipaAddresses: {
      depositAddress: async () => ({ address: address("c1"), name: "alice", source: "pool" }),
    },
    sipaPipeline: { observedAt: memoryStore(undefined) },
    wallet,
    page: {
      now: () => 0,
      config: { l1Chain: foundry, l1RpcUrl: "http://l1.test/" },
      chain: {
        oxideDeployment: read({
          deployment,
          pinned: {
            underlying: WETH,
            tuple: {
              depositSIPAFactory: address("d1"),
              registrationSIPAFactory: address("d2"),
              addPasskeySIPAFactory: address("d3"),
            },
          },
        }),
        tokenMetadata: () => read({ symbol: "", decimals: 18 }),
      },
      platform: {
        telemetry: { event: () => {} },
        errors: { report: () => {}, message: String },
        now: () => 0,
      },
    },
  }
  return openInvestDeposits(
    session as unknown as Parameters<typeof openInvestDeposits>[0],
    read(tokens) as unknown as Parameters<typeof openInvestDeposits>[1],
    read([spot("eth", WETH), spot("btc", WBTC)]) as unknown as Parameters<
      typeof openInvestDeposits
    >[2],
    {},
  )
}

afterEach(() => vi.unstubAllGlobals())

it("keeps the newest request's deposit when an older one finishes reading after it", async () => {
  vi.stubGlobal("fetch", serveL1)
  const built = { node: { getL1Constants: async () => ({ l1GenesisTime: 0n, slotDuration: 72 }) } }
  let release = (_wallet: typeof built) => {}
  const slow = new Promise<typeof built>((resolve) => (release = resolve))
  const ready = vi.fn(async () => built).mockReturnValueOnce(slow)
  const deposits = open({ ready })

  const older = deposits.deposit({ id: "eth" })
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
  await deposits.deposit({ id: "btc" })
  release(built)

  await expect(older).rejects.toMatchObject({ code: "aborted" })
  expect(deposits.view.get()?.id).toBe("btc")
  deposits.close()
})
