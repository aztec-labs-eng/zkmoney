import { describe, expect, it } from 'vitest';
import { type Address, type PublicClient, getContractAddress } from 'viem';

import type { DeploymentManifest } from './deployment_manifest.js';
import { readL1Stats } from './l1_stats.js';
import {
  ACCOUNT_FACTORY,
  FPC_FUNDER,
  PORTAL,
  SIPA_FACTORY,
  SOURCE_PORTAL,
  TOKEN,
  ZERO_ADDRESS,
  entry,
  manifestOf,
  migrationManifestOf,
  portalTokensOf,
} from './test_helpers.js';

const PORTAL_B = '0x0000000000000000000000000000000000000003' as Address;
const PORTAL_C = '0x0000000000000000000000000000000000000013' as Address;
const SIPA_FACTORY_B = '0x0000000000000000000000000000000000000014' as Address;
const ACCOUNT_FACTORY_B = '0x0000000000000000000000000000000000000015' as Address;
const NAME_REGISTRY_B = '0x0000000000000000000000000000000000000016' as Address;
const FPC_FUNDER_B = '0x0000000000000000000000000000000000000019' as Address;
const OTHER_TOKEN = '0x0000000000000000000000000000000000000021' as Address;

describe('readL1Stats', () => {
  it('sums balances and deployment counts over every entry at one block', async () => {
    const client = new FakeL1Client({
      balances: {
        [PORTAL]: 2_000_000n,
        [PORTAL_B]: 3_000_000n,
        [FPC_FUNDER]: 6_000_000n,
        [FPC_FUNDER_B]: 60_000_000n,
      },
      fpcQuotes: { [FPC_FUNDER]: [6_000_000n, 600_000n], [FPC_FUNDER_B]: [60_000_000n, 6_000_000n] },
      frozenPortals: [PORTAL],
    });

    await expect(readL1Stats(client as unknown as PublicClient, twoEntryManifest())).resolves.toEqual({
      blockNumber: 123n,
      baseFeePerGas: 7_000_000_000n,
      maxPriorityFeePerGas: 1_500_000_000n,
      deployedAccountCount: 3,
      deployedSipaCount: 5,
      frozenPortalCount: 1,
      portalCount: 2,
      tokens: [
        {
          address: TOKEN,
          decimals: 6,
          symbol: 'TST',
          portalBalance: 5_000_000n,
          fpcFunderBalance: 66_000_000n,
          fpcFunderBounty: 6_600_000n,
        },
      ],
      labels: [
        {
          label: 'v1',
          address: TOKEN,
          decimals: 6,
          symbol: 'TST',
          portalBalance: 2_000_000n,
          fpcFunderBalance: 6_000_000n,
          fpcFunderBounty: 600_000n,
        },
        {
          label: 'v2',
          address: TOKEN,
          decimals: 6,
          symbol: 'TST',
          portalBalance: 3_000_000n,
          fpcFunderBalance: 60_000_000n,
          fpcFunderBounty: 6_000_000n,
        },
      ],
    });
    expect(client.blockNumbers.length).toBeGreaterThan(0);
    expect(client.blockNumbers.every(blockNumber => blockNumber === 123n)).toBe(true);
  });

  it('reports each balance under the token that its contract uses', async () => {
    const manifest = twoEntryManifest();
    const client = new FakeL1Client({
      balances: {
        [PORTAL]: 2_000_000n,
        [PORTAL_B]: 3_000_000n,
        [FPC_FUNDER]: 6_000_000n,
        [FPC_FUNDER_B]: 60_000_000n,
      },
      contractTokens: { [FPC_FUNDER_B]: OTHER_TOKEN },
      tokenSymbols: { [TOKEN]: 'DAI', [OTHER_TOKEN]: 'sUSDS' },
    });

    const result = await readL1Stats(
      client as unknown as PublicClient,
      manifest,
      portalTokensOf(manifest, { [PORTAL_B]: OTHER_TOKEN }),
    );

    expect(result.tokens).toEqual([
      {
        address: TOKEN,
        decimals: 6,
        symbol: 'DAI',
        portalBalance: 2_000_000n,
        fpcFunderBalance: 6_000_000n,
        fpcFunderBounty: 0n,
      },
      {
        address: OTHER_TOKEN,
        decimals: 6,
        symbol: 'sUSDS',
        portalBalance: 3_000_000n,
        fpcFunderBalance: 60_000_000n,
        fpcFunderBounty: 0n,
      },
    ]);
  });

  it('reports a holder that two labels share under each label and counts it once in the token total', async () => {
    const manifest = manifestOf([entry(), entry({ portal: PORTAL_B, label: 'v2' })]);
    const client = new FakeL1Client({
      balances: {
        [PORTAL]: 2_000_000n,
        [PORTAL_B]: 3_000_000n,
        [FPC_FUNDER]: 6_000_000n,
      },
      fpcQuotes: { [FPC_FUNDER]: [6_000_000n, 600_000n] },
    });

    const result = await readL1Stats(client as unknown as PublicClient, manifest);

    const shared = {
      address: TOKEN,
      decimals: 6,
      symbol: 'TST',
      fpcFunderBalance: 6_000_000n,
      fpcFunderBounty: 600_000n,
    };
    expect(result.tokens).toEqual([{ ...shared, portalBalance: 5_000_000n }]);
    expect(result.labels).toEqual([
      { ...shared, label: 'v1', portalBalance: 2_000_000n },
      { ...shared, label: 'v2', portalBalance: 3_000_000n },
    ]);
  });

  it('reports no FPC funding for a label whose bridge has no FPC funder', async () => {
    const manifest = manifestOf([entry(), entry({ portal: PORTAL_B, label: 'v2', fpcFunder: undefined })]);
    const client = new FakeL1Client({
      balances: { [PORTAL]: 2_000_000n, [PORTAL_B]: 3_000_000n, [FPC_FUNDER]: 6_000_000n },
      fpcQuotes: { [FPC_FUNDER]: [6_000_000n, 600_000n] },
    });

    const result = await readL1Stats(client as unknown as PublicClient, manifest);

    expect(result.tokens).toMatchObject([{ fpcFunderBalance: 6_000_000n, fpcFunderBounty: 600_000n }]);
    expect(result.labels).toMatchObject([
      { label: 'v1', fpcFunderBalance: 6_000_000n, fpcFunderBounty: 600_000n },
      { label: 'v2', fpcFunderBalance: undefined, fpcFunderBounty: undefined },
    ]);
  });

  it('reports the FPC funders of each label apart, so an empty funder of one label shows', async () => {
    const manifest = manifestOf([
      entry({ label: 'v6' }),
      entry({ portal: PORTAL_B, label: 'v6-sky', fpcFunder: FPC_FUNDER_B }),
    ]);
    const client = new FakeL1Client({
      balances: { [PORTAL]: 2_000_000n, [FPC_FUNDER]: 1_029_000_000n },
      tokenSymbols: { [TOKEN]: 'DAI', [OTHER_TOKEN]: 'sUSDS' },
    });

    const result = await readL1Stats(
      client as unknown as PublicClient,
      manifest,
      portalTokensOf(manifest, { [PORTAL_B]: OTHER_TOKEN }),
    );

    expect(result.tokens.map(token => [token.symbol, token.fpcFunderBalance])).toEqual([
      ['DAI', 1_029_000_000n],
      ['sUSDS', undefined],
    ]);
    expect(result.labels).toMatchObject([
      { label: 'v6', symbol: 'DAI', portalBalance: 2_000_000n, fpcFunderBalance: 1_029_000_000n },
      { label: 'v6-sky', symbol: 'DAI', portalBalance: undefined, fpcFunderBalance: 0n },
      { label: 'v6-sky', symbol: 'sUSDS', portalBalance: 0n, fpcFunderBalance: undefined },
    ]);
  });

  it('rejects a client connected to another chain', async () => {
    const client = new FakeL1Client({ chainId: 1 });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).rejects.toThrow(
      'L1 RPC chain ID 1 does not match manifest chain ID 11155111',
    );
  });

  it('skips a zero FPC funder', async () => {
    const client = new FakeL1Client({ balances: { [ZERO_ADDRESS]: 1_000_000n } });
    const manifest = manifestOf([entry({ fpcFunder: ZERO_ADDRESS })]);

    await expect(readL1Stats(client as unknown as PublicClient, manifest)).resolves.toMatchObject({
      tokens: [{ address: TOKEN, fpcFunderBalance: undefined, fpcFunderBounty: undefined }],
    });
  });

  it('excludes factory constructor creations from deployment counts', async () => {
    const client = new FakeL1Client({ nonces: { [SIPA_FACTORY]: 3, [ACCOUNT_FACTORY]: 2 } });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).resolves.toMatchObject({
      deployedAccountCount: 0,
      deployedSipaCount: 0,
    });
  });

  it('counts each factory once when two entries share a registry generation', async () => {
    const client = new FakeL1Client();
    const manifest = manifestOf([
      entry(),
      entry({ portal: PORTAL_B, label: 'v2' }),
      entry({ portal: PORTAL_C, label: 'v3', depositSIPAFactory: SIPA_FACTORY_B, accountFactory: ACCOUNT_FACTORY_B }),
    ]);

    await expect(readL1Stats(client as unknown as PublicClient, manifest)).resolves.toMatchObject({
      deployedAccountCount: 3,
      deployedSipaCount: 5,
    });
    expect(client.nonceReads).toEqual([SIPA_FACTORY, SIPA_FACTORY_B, ACCOUNT_FACTORY, ACCOUNT_FACTORY_B]);
  });

  it('counts only the factories of entries that have them', async () => {
    const client = new FakeL1Client();
    const manifest = manifestOf([
      entry(),
      entry({ portal: PORTAL_B, label: 'v2', depositSIPAFactory: undefined, accountFactory: undefined }),
    ]);

    await expect(readL1Stats(client as unknown as PublicClient, manifest)).resolves.toMatchObject({
      deployedAccountCount: 2,
      deployedSipaCount: 2,
    });
    expect(client.nonceReads).toEqual([SIPA_FACTORY, ACCOUNT_FACTORY]);
  });

  it('rejects a factory address that holds no contract', async () => {
    const client = new FakeL1Client({ nonces: { [ACCOUNT_FACTORY]: 2 } });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).rejects.toThrow(
      `factory ${SIPA_FACTORY} has nonce 0 at block 123 and holds no contract`,
    );
  });

  it('counts every clone of a factory that creates nothing in its constructor', async () => {
    const client = new FakeL1Client({
      nonces: { [SIPA_FACTORY]: 4, [ACCOUNT_FACTORY]: 2 },
      constructorCreations: { [SIPA_FACTORY]: 0, [ACCOUNT_FACTORY]: 1 },
    });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).resolves.toMatchObject({
      deployedAccountCount: 0,
      deployedSipaCount: 3,
    });
  });

  it('reports token dust as zero', async () => {
    const client = new FakeL1Client({ balances: { [PORTAL]: 1n }, decimals: 18 });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).resolves.toMatchObject({
      tokens: [{ portalBalance: 0n }],
    });
  });

  it('adds a migration source portal to the escrow but not to the portal counts', async () => {
    const client = new FakeL1Client({
      balances: { [PORTAL]: 2_000_000n, [SOURCE_PORTAL]: 9_000_000n },
      frozenPortals: [SOURCE_PORTAL],
    });
    const manifest = migrationManifestOf([SOURCE_PORTAL]);

    const stats = await readL1Stats(
      client as unknown as PublicClient,
      manifest,
      new Map([
        [PORTAL, TOKEN],
        [SOURCE_PORTAL, TOKEN],
      ]),
    );

    expect(stats).toMatchObject({
      frozenPortalCount: 0,
      portalCount: 1,
      tokens: [{ address: TOKEN, portalBalance: 11_000_000n }],
      labels: [{ label: 'v1', portalBalance: 2_000_000n }],
    });
  });

  it('uses the token address when its symbol is unavailable', async () => {
    const client = new FakeL1Client({ tokenSymbol: new Error('symbol unavailable') });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).resolves.toMatchObject({
      tokens: [{ symbol: TOKEN }],
    });
  });

  it('uses the token address when its symbol is not a short token name', async () => {
    const client = new FakeL1Client({ tokenSymbol: 'not a symbol' });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).resolves.toMatchObject({
      tokens: [{ symbol: TOKEN }],
    });
  });

  it('reports a zero bounty when the FPC funder quote reverts', async () => {
    const client = new FakeL1Client({ balances: { [FPC_FUNDER]: 6_000_000n }, fpcQuoteError: true });

    await expect(readL1Stats(client as unknown as PublicClient, singleEntryManifest())).resolves.toMatchObject({
      tokens: [{ fpcFunderBalance: 6_000_000n, fpcFunderBounty: 0n }],
    });
  });

  it('omits the L1 fees when their reads fail', async () => {
    const client = new FakeL1Client({ feeReadError: true });

    const stats = await readL1Stats(client as unknown as PublicClient, singleEntryManifest());

    expect(stats.baseFeePerGas).toBeUndefined();
    expect(stats.maxPriorityFeePerGas).toBeUndefined();
    expect(stats.portalCount).toBe(1);
  });
});

class FakeL1Client {
  readonly blockNumbers: bigint[] = [];
  readonly nonceReads: Address[] = [];
  private readonly balances: Record<Address, bigint>;
  private readonly chainId: number;
  private readonly contractTokens: Record<Address, Address>;
  private readonly decimals: number;
  private readonly feeReadError: boolean;
  private readonly fpcQuoteError: boolean;
  private readonly fpcQuotes: Record<Address, readonly [bigint, bigint]>;
  private readonly frozenPortals: Address[];
  private readonly nonces: Record<Address, number>;
  private readonly constructorCode: Set<string>;
  private readonly tokenSymbol: string | Error;
  private readonly tokenSymbols: Record<Address, string | Error>;

  constructor(
    options: {
      balances?: Record<Address, bigint>;
      chainId?: number;
      contractTokens?: Record<Address, Address>;
      decimals?: number;
      feeReadError?: boolean;
      fpcQuoteError?: boolean;
      fpcQuotes?: Record<Address, readonly [bigint, bigint]>;
      frozenPortals?: Address[];
      nonces?: Record<Address, number>;
      constructorCreations?: Record<Address, number>;
      tokenSymbol?: string | Error;
      tokenSymbols?: Record<Address, string | Error>;
    } = {},
  ) {
    this.balances = options.balances ?? {};
    this.chainId = options.chainId ?? 11155111;
    this.contractTokens = options.contractTokens ?? {};
    this.decimals = options.decimals ?? 6;
    this.feeReadError = options.feeReadError ?? false;
    this.fpcQuoteError = options.fpcQuoteError ?? false;
    this.fpcQuotes = options.fpcQuotes ?? {};
    this.frozenPortals = options.frozenPortals ?? [];
    this.nonces = options.nonces ?? {
      [SIPA_FACTORY]: 5,
      [SIPA_FACTORY_B]: 4,
      [ACCOUNT_FACTORY]: 4,
      [ACCOUNT_FACTORY_B]: 3,
    };
    this.constructorCode = constructorCode(
      options.constructorCreations ?? {
        [SIPA_FACTORY]: 2,
        [SIPA_FACTORY_B]: 0,
        [ACCOUNT_FACTORY]: 1,
        [ACCOUNT_FACTORY_B]: 1,
      },
    );
    this.tokenSymbol = options.tokenSymbol ?? 'TST';
    this.tokenSymbols = options.tokenSymbols ?? {};
  }

  getChainId(): Promise<number> {
    return Promise.resolve(this.chainId);
  }

  getBlockNumber(): Promise<bigint> {
    return Promise.resolve(123n);
  }

  getBlock(args: { blockNumber: bigint }): Promise<{ baseFeePerGas: bigint }> {
    this.blockNumbers.push(args.blockNumber);
    return this.feeReadError
      ? Promise.reject(new Error('fee read failed'))
      : Promise.resolve({ baseFeePerGas: 7_000_000_000n });
  }

  estimateMaxPriorityFeePerGas(): Promise<bigint> {
    return this.feeReadError ? Promise.reject(new Error('fee read failed')) : Promise.resolve(1_500_000_000n);
  }

  getTransactionCount(args: { address: Address; blockNumber: bigint }): Promise<number> {
    this.blockNumbers.push(args.blockNumber);
    this.nonceReads.push(args.address);
    return Promise.resolve(this.nonces[args.address] ?? 0);
  }

  getCode(args: { address: Address; blockNumber: bigint }): Promise<string | undefined> {
    this.blockNumbers.push(args.blockNumber);
    return Promise.resolve(this.constructorCode.has(args.address.toLowerCase()) ? '0x60006000fd' : undefined);
  }

  readContract(args: {
    address: Address;
    functionName: 'inputToken' | 'balanceOf' | 'decimals' | 'symbol' | '$frozen' | 'quoteBalanceAndBounty';
    args?: readonly [Address];
    blockNumber: bigint;
  }): Promise<bigint | number | string | boolean | readonly [bigint, bigint]> {
    this.blockNumbers.push(args.blockNumber);
    if (args.functionName === 'inputToken') {
      return Promise.resolve(this.contractTokens[args.address] ?? TOKEN);
    }
    if (args.functionName === 'decimals') {
      return Promise.resolve(this.decimals);
    }
    if (args.functionName === 'symbol') {
      const symbol = this.tokenSymbols[args.address] ?? this.tokenSymbol;
      return symbol instanceof Error ? Promise.reject(symbol) : Promise.resolve(symbol);
    }
    if (args.functionName === '$frozen') {
      return Promise.resolve(this.frozenPortals.includes(args.address));
    }
    if (args.functionName === 'quoteBalanceAndBounty') {
      return this.fpcQuoteError
        ? Promise.reject(new Error('quote reverted'))
        : Promise.resolve(this.fpcQuotes[args.address] ?? [0n, 0n]);
    }
    return Promise.resolve(this.balances[args.args![0]] ?? 0n);
  }
}

function constructorCode(creations: Record<Address, number>): Set<string> {
  return new Set(
    Object.entries(creations).flatMap(([factory, count]) =>
      Array.from({ length: count }, (_, index) =>
        getContractAddress({ from: factory as Address, nonce: BigInt(index + 1), opcode: 'CREATE' }).toLowerCase(),
      ),
    ),
  );
}

function singleEntryManifest(): DeploymentManifest {
  return manifestOf([entry()]);
}

function twoEntryManifest(): DeploymentManifest {
  return manifestOf([
    entry(),
    entry({
      portal: PORTAL_B,
      label: 'v2',
      nameRegistry: NAME_REGISTRY_B,
      depositSIPAFactory: SIPA_FACTORY_B,
      accountFactory: ACCOUNT_FACTORY_B,
      fpcFunder: FPC_FUNDER_B,
    }),
  ]);
}
