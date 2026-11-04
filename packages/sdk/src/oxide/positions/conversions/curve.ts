import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { erc20Abi, getAddress, parseAbi, type Address } from "viem"
import { erc4626Reader } from "../erc4626Reader.js"
import {
  requireAdapter,
  type ConversionAdapter,
  type ConversionClient,
} from "../vaultConversion.js"
import { bufferedMinOut } from "../vaultMoveQuote.js"

/** Either exchange runs after the proof lands, hours after its quote. */
export const CURVE_BUFFER_BPS = 50n

/** The most coins a pool is read for; a pool's `coins(i)` reverts past its last. */
const MAX_COINS = 8

const poolAbi = parseAbi([
  "function coins(uint256 i) view returns (address)",
  "function get_dy(int128 i, int128 j, uint256 dx) view returns (uint256)",
])

/** The pool's coins, in index order. */
async function readCoins(client: ConversionClient, pool: Address): Promise<Address[]> {
  const coins: Address[] = []
  for (let i = 0; i < MAX_COINS; i++) {
    const coin = await client
      .readContract({ address: pool, abi: poolAbi, functionName: "coins", args: [BigInt(i)] })
      .catch(() => undefined)
    if (coin === undefined) break
    coins.push(getAddress(coin))
  }
  return coins
}

function coinIndex(coins: readonly Address[], coin: Address, pool: Address): bigint {
  const index = coins.indexOf(getAddress(coin))
  if (index < 0) throw new Error(`${coin} is not a coin of the Curve pool ${pool}`)
  return BigInt(index)
}

/**
 * A vault of one of a Curve pool's coins, from Main's token, another coin of the pool. The pool is
 * the position feature's `curvePool`; both legs exchange through it.
 */
export const curveConversion: ConversionAdapter = {
  kind: "Curve",
  async bind(client, feature, chainId, position) {
    if (!position.curvePool) throw new Error(`the ${position.id} feature names no curvePool`)
    const address = getAddress(position.curvePool)
    const { curve } = adapters({
      chainId,
      configs: { curve: { address: requireAdapter(feature, "curve") } },
    })
    const main = getAddress(position.main.underlying)
    const [coins, asset] = await Promise.all([
      readCoins(client, address),
      erc4626Reader(client, position.position.underlying as Address).asset(),
    ])
    const tokens = {
      in: { from: main, to: getAddress(asset) },
      out: { from: getAddress(asset), to: main },
    }
    const indices = {
      in: [coinIndex(coins, tokens.in.from, address), coinIndex(coins, tokens.in.to, address)],
      out: [coinIndex(coins, tokens.out.from, address), coinIndex(coins, tokens.out.to, address)],
    } as const
    const decimals = (token: Address) =>
      client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" })
    const [mainDecimals, assetDecimals] = await Promise.all([decimals(main), decimals(asset)])
    // `out` in the units of what the exchange takes.
    const scale = { in: [mainDecimals, assetDecimals], out: [assetDecimals, mainDecimals] } as const
    const pool = { address, coins }
    return {
      steps: (direction, minOut) => [curve.exchange({ pool, ...tokens[direction], minOut })],
      async quote(direction, amount) {
        const [i, j] = indices[direction]
        const out = await client.readContract({
          address,
          abi: poolAbi,
          functionName: "get_dy",
          args: [i, j, amount],
        })
        const [taken, given] = scale[direction]
        const fee = amount - (out * 10n ** BigInt(taken)) / 10n ** BigInt(given)
        return { out, fee: fee > 0n ? fee : 0n, minOut: bufferedMinOut(out, CURVE_BUFFER_BPS) }
      },
    }
  },
}
