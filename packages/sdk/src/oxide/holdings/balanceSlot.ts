/** Where a token keeps its balances, so a simulation can fund a holder by state override. */
import {
  encodeAbiParameters,
  erc20Abi,
  keccak256,
  numberToHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"

/** Storage slots probed for the token's `balanceOf` mapping. DAI keeps it at 2, OpenZeppelin's ERC20 at 0. */
const BALANCE_SLOT_CANDIDATES = 32
const BALANCE_SLOT_MARKER = 1n << 128n
const BALANCE_PROBE_HOLDER = "0x1111111111111111111111111111111111111111" as Address

/** `keccak256(abi.encode(key, slot))`: where a Solidity `mapping(address => uint256)` at `slot` keeps `key`. */
export function mappingSlot(key: Address, slot: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [key, slot]))
}

/**
 * The storage slot of `token`'s `balanceOf` mapping, found by overriding every candidate slot with a
 * distinct marker in one `eth_call` and reading which one `balanceOf` returns.
 */
export async function findBalanceOfSlot(
  client: Pick<PublicClient, "readContract">,
  token: Address,
): Promise<bigint> {
  const stateDiff = Array.from({ length: BALANCE_SLOT_CANDIDATES }, (_, slot) => ({
    slot: mappingSlot(BALANCE_PROBE_HOLDER, BigInt(slot)),
    value: numberToHex(BALANCE_SLOT_MARKER + BigInt(slot), { size: 32 }),
  }))
  const read = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [BALANCE_PROBE_HOLDER],
    stateOverride: [{ address: token, stateDiff }],
  })
  const slot = read - BALANCE_SLOT_MARKER
  if (slot < 0n || slot >= BigInt(BALANCE_SLOT_CANDIDATES)) {
    throw new Error(
      `${token}: balanceOf does not read a Solidity mapping in storage slots 0-${
        BALANCE_SLOT_CANDIDATES - 1
      }, ` + "so a holder cannot be funded by state override",
    )
  }
  return slot
}
