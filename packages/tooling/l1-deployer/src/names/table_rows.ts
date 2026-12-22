import { type Address, BaseError, ContractFunctionRevertedError, type PublicClient, parseAbi } from 'viem';

import { address, record, requireValue, stringField } from '../lib/commands.js';
import { parseUnitId } from '../lib/unit_id.js';
import { zeroAddress } from './common.js';
import { rowKeyPattern } from './row_bridges.js';
import { type SipaFactories, type SipaType, sipaTypes } from './sipa_factories.js';


const decimal = /^(0|[1-9][0-9]*)$/;

export type FactoryFees = { sweepTip: string; beneficiaryFee: string };
export type TypeFees = Partial<Record<SipaType, FactoryFees>>;
export type SweepFees = Partial<Record<SipaType, Record<string, FactoryFees>>>;

export function parseFees(value: unknown, what: string): FactoryFees {
  const f = record(value, what);
  requireValue(
    Object.keys(f).length === 2 && 'sweepTip' in f && 'beneficiaryFee' in f,
    `${what} must contain only sweepTip and beneficiaryFee`,
  );
  const sweepTip = stringField(f.sweepTip, `${what}.sweepTip`, decimal);
  const beneficiaryFee = stringField(f.beneficiaryFee, `${what}.beneficiaryFee`, decimal);
  requireValue(BigInt(sweepTip) > 0n, `${what}.sweepTip must be positive`);
  requireValue(BigInt(sweepTip) < 2n ** 128n && BigInt(beneficiaryFee) < 2n ** 128n, `${what} fees must fit in 128 bits`);
  return { sweepTip, beneficiaryFee };
}

export function parseSweepFees(value: unknown): SweepFees {
  const types = record(value, 'sweep fees');
  requireValue(Object.keys(types).length > 0, 'sweep fees must list a SIPA type');
  return Object.fromEntries(
    Object.entries(types).map(([type, rows]) => {
      requireValue((sipaTypes as string[]).includes(type), `sweep fees list an unknown SIPA type: ${type}`);
      const byRow = record(rows, `${type} sweep fees`);
      requireValue(Object.keys(byRow).length > 0, `${type} sweep fees must list a row`);
      return [
        type,
        Object.fromEntries(
          Object.entries(byRow).map(([key, fees]) => {
            requireValue(rowKeyPattern.test(key), `${type} sweep fees name an invalid row key: ${key}`);
            return [key, parseFees(fees, `${type} sweep fees of row ${key}`)];
          }),
        ),
      ];
    }),
  );
}

export function sweepFeeRows(fees: SweepFees): string[] {
  return [...new Set(Object.values(fees).flatMap(rows => Object.keys(rows ?? {})))].sort();
}

export function rowTypeFees(fees: SweepFees, key: string): TypeFees {
  return Object.fromEntries(
    sipaTypes.filter(type => fees[type]?.[key] !== undefined).map(type => [type, fees[type]![key]!]),
  ) as TypeFees;
}

export type ListedFactory = FactoryFees & { sipaType: SipaType };
export type ListedFactories = Record<string, ListedFactory>;

export function parseListedFactories(value: unknown, what: string): ListedFactories {
  const raw = record(value, what);
  requireValue(Object.keys(raw).length > 0, `${what} must list at least one SIPA factory`);
  return Object.fromEntries(
    Object.entries(raw).map(([factory, listed]) => {
      stringField(factory, `${what} factory`, address);
      const { sipaType, ...fees } = record(listed, `${what}.${factory}`);
      requireValue((sipaTypes as unknown[]).includes(sipaType), `${what}.${factory} has an unknown SIPA type`);
      return [factory.toLowerCase(), { sipaType: sipaType as SipaType, ...parseFees(fees, `${what}.${factory}`) }];
    }),
  );
}

export function listedFactories(fees: TypeFees, sipaFactories: SipaFactories): ListedFactories {
  return Object.fromEntries(
    sipaTypes
      .filter(type => fees[type] !== undefined)
      .map(type => [sipaFactories[type].toLowerCase(), { sipaType: type, ...fees[type]! }]),
  );
}

export type TableRow = { bridge: string; token: string; portal: string; factories: ListedFactories };

export function parseTableRows(value: unknown, what: string): Record<string, TableRow> {
  const rows = record(value, what);
  requireValue(Object.keys(rows).length > 0, `${what} must list at least one row`);
  return Object.fromEntries(
    Object.entries(rows).map(([key, item]) => {
      requireValue(rowKeyPattern.test(key), `invalid row key in ${what}: ${key}`);
      const r = record(item, `${what} ${key}`);
      return [
        key,
        {
          bridge: parseUnitId('bridge', r.bridge, `row ${key} bridge`),
          token: stringField(r.token, `row ${key} token`, address).toLowerCase(),
          portal: stringField(r.portal, `row ${key} Portal`, address).toLowerCase(),
          factories: parseListedFactories(r.factories, `row ${key} factories`),
        },
      ];
    }),
  );
}

export function feeTokenRow(rows: Record<string, { token: string }>, feeToken: string): string {
  const keys = Object.keys(rows).filter(key => rows[key]!.token.toLowerCase() === feeToken.toLowerCase());
  requireValue(keys.length === 1, `no row holds the fee token ${feeToken}`);
  return keys[0]!;
}

export function rowFees(row: { factories: ListedFactories }, factory: string): FactoryFees | undefined {
  const listed = row.factories[factory.toLowerCase()];
  return listed && { sweepTip: listed.sweepTip, beneficiaryFee: listed.beneficiaryFee };
}

const tableAbi = parseAbi([
  'function $rows(address token) view returns (address portal)',
  'function rowFor(address token, address sipaFactory) view returns (address portal, address beneficiary, uint128 beneficiaryFee, uint128 sweepTip)',
]);

export type RowTarget = Pick<TableRow, 'token' | 'portal'> & { factories: Record<string, FactoryFees> };

function isRevert(error: unknown): boolean {
  return error instanceof BaseError && Boolean(error.walk(cause => cause instanceof ContractFunctionRevertedError));
}

async function readLiveRow(
  client: PublicClient,
  table: Address,
  row: RowTarget,
): Promise<{ portal: string; factories: Record<string, FactoryFees> }> {
  const token = row.token as Address;
  const portal = (await client.readContract({ address: table, abi: tableAbi, functionName: '$rows', args: [token] })).toLowerCase();
  const factories: Record<string, FactoryFees> = {};
  if (portal !== zeroAddress)
    for (const factory of Object.keys(row.factories))
      try {
        const [, , beneficiaryFee, sweepTip] = await client.readContract({
          address: table,
          abi: tableAbi,
          functionName: 'rowFor',
          args: [token, factory as Address],
        });
        factories[factory] = { sweepTip: sweepTip.toString(), beneficiaryFee: beneficiaryFee.toString() };
      } catch (error) {
        if (!isRevert(error)) throw error;
      }
  return { portal, factories };
}

type RowWrite = {
  key: string;
  row: RowTarget;
  listed: boolean;
  added: { sipaFactory: Address; beneficiaryFee: bigint; sweepTip: bigint }[];
};

export async function planRowWrites(client: PublicClient, table: Address, rows: Record<string, RowTarget>): Promise<RowWrite[]> {
  const code = await client.getCode({ address: table });
  const deployed = code !== undefined && code !== '0x';
  const writes: RowWrite[] = [];
  for (const [key, row] of Object.entries(rows)) {
    const live = deployed ? await readLiveRow(client, table, row) : { portal: zeroAddress, factories: {} };
    const listed = live.portal !== zeroAddress;
    requireValue(
      !listed || live.portal === row.portal.toLowerCase(),
      `row ${key} routes to Portal ${live.portal}, not ${row.portal}; a listed row keeps its Portal, so a new ` +
        'bridge needs a new forwarding table ID',
    );
    for (const [factory, fees] of Object.entries(live.factories)) {
      const target = row.factories[factory]!;
      requireValue(
        fees.sweepTip === target.sweepTip && fees.beneficiaryFee === target.beneficiaryFee,
        `row ${key} lists SIPA factory ${factory} with ${JSON.stringify(fees)}, not ${JSON.stringify(target)}; ` +
          'a listed factory keeps its fees, so a new fee needs a new forwarding table ID',
      );
    }
    const added = Object.entries(row.factories)
      .filter(([factory]) => !(factory in live.factories))
      .map(([factory, fees]) => ({
        sipaFactory: factory as Address,
        beneficiaryFee: BigInt(fees.beneficiaryFee),
        sweepTip: BigInt(fees.sweepTip),
      }));
    if (added.length > 0) writes.push({ key, row, listed, added });
  }
  return writes;
}
