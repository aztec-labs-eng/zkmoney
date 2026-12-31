import { describe, expect, it } from 'vitest';

import { type Address, type Hex, encodeAbiParameters, zeroAddress } from 'viem';

import { decodeHoldingsRead, encodeHoldingsRead } from './holdings_reader.js';

const TOKEN = '0x6B175474E89094C44Da98b954EedeAC495271d0F' as Address;
const HOLDERS = [
  '0xAAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa',
  '0x00000000000000000000000000000000000000b2',
  '0x00000000000000000000000000000000000000c3',
  '0x00000000000000000000000000000000000000d4',
  '0x00000000000000000000000000000000000000e5',
] as Address[];

const answer = (held: bigint[], failed: Hex) =>
  encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256[]' }, { type: 'bytes' }], [7n, held, failed]);

describe('decodeHoldingsRead', () => {
  it('gives each read above zero its amount, a failed one nothing, and the rest zero', () => {
    // Reads go holder by holder, the token before ether: 0 is the first holder's token and 9 the last one's ether.
    // The bits mark reads 2 and 8, the second and the last holder's token.
    const { timestamp, balances } = decodeHoldingsRead(answer([0n, 5n, 9n, 6n], '0x0401'), [TOKEN], HOLDERS);

    const token = TOKEN.toLowerCase();
    expect(timestamp).toBe(7n);
    expect([...balances]).toEqual([
      [HOLDERS[0]!.toLowerCase(), new Map([[token, 5n], [zeroAddress, 0n]])],
      [HOLDERS[1], new Map([[zeroAddress, 0n]])],
      [HOLDERS[2], new Map([[token, 0n], [zeroAddress, 0n]])],
      [HOLDERS[3], new Map([[token, 0n], [zeroAddress, 0n]])],
      [HOLDERS[4], new Map([[zeroAddress, 6n]])],
    ]);
  });

  it.each<[string, Hex]>([
    ['nothing', '0x'],
    ['one word', `0x${'5'.padStart(64, '0')}`],
    ['fewer failure bits than reads', answer([], '0x00')],
    ['more failure bits than reads', answer([], '0x000000')],
    ['a read with no amount', answer([0n], '0x0000')],
  ])('refuses an answer of %s', (_, data) => {
    expect(() => decodeHoldingsRead(data, [TOKEN], HOLDERS)).toThrow();
  });
});

describe('encodeHoldingsRead', () => {
  it.each([
    ['padded to a word', `0x${HOLDERS[1]!.slice(2).padStart(64, '0')}`],
    ['without its leading zero', `0x${HOLDERS[1]!.slice(3)}`],
  ])('refuses an address %s, which would shift the ones after it', (_, address) => {
    expect(() => encodeHoldingsRead([TOKEN], [HOLDERS[0]!, address as Address, HOLDERS[2]!])).toThrow('20-byte');
  });
});
