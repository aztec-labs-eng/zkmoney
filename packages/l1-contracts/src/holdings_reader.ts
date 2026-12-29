// `HoldingsReader.sol` as an `eth_call`: the call names no recipient and carries the contract's creation code with the
// addresses to read as constructor arguments, so nothing is deployed.
import {
  type Address,
  type Hex,
  concatHex,
  decodeAbiParameters,
  encodeDeployData,
  hexToBytes,
  isAddress,
  parseAbiParameters,
  zeroAddress,
} from 'viem';

import { HoldingsReaderAbi, HoldingsReaderBytecode } from './abis/HoldingsReader.js';

const ANSWER = parseAbiParameters('uint256 timestamp, uint256[] held, bytes failed');

/** The `data` of an `eth_call` that reads what each of `holders` holds of each of `tokens` and of ether. */
export function encodeHoldingsRead(tokens: readonly Address[], holders: readonly Address[]): Hex {
  // The contract cuts the packed bytes every 20, so an address of another length would shift every one after it.
  if (!holders.every(holder => isAddress(holder, { strict: false }))) {
    throw new Error('a holder is not a 20-byte address');
  }
  return encodeDeployData({
    abi: HoldingsReaderAbi,
    bytecode: HoldingsReaderBytecode,
    args: [tokens, concatHex(holders)],
  });
}

/**
 * What the call `encodeHoldingsRead(tokens, holders)` makes answered: the block's time, and each holder's balance of
 * each token and of ether, which is under the zero address. Holders and tokens are keyed in lower case, and a read that
 * failed is absent. Throws on an answer that does not have the shape of one to that call.
 */
export function decodeHoldingsRead(
  answer: Hex,
  tokens: readonly Address[],
  holders: readonly Address[],
): { timestamp: bigint; balances: Map<string, Map<string, bigint>> } {
  const [timestamp, held, failed] = decodeAbiParameters(ANSWER, answer);
  const columns = [...tokens, zeroAddress].map(token => token.toLowerCase());
  const reads = holders.length * columns.length;
  const failures = hexToBytes(failed);
  if (failures.length !== Math.ceil(reads / 8) || held.length % 2 !== 0) {
    throw new Error(`not the answer to a read of ${holders.length} holders`);
  }
  const amounts = new Map<number, bigint>();
  for (let i = 0; i < held.length; i += 2) {
    amounts.set(Number(held[i]), held[i + 1]!);
  }
  const balances = new Map(
    holders.map((holder, row) => {
      const balancesOf = new Map<string, bigint>();
      columns.forEach((token, column) => {
        const read = row * columns.length + column;
        if (!((failures[read >> 3]! >> (read & 7)) & 1)) {
          balancesOf.set(token, amounts.get(read) ?? 0n);
        }
      });
      return [holder.toLowerCase(), balancesOf];
    }),
  );
  return { timestamp, balances };
}
