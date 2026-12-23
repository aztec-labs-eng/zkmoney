import { AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { ProtocolContractAddress } from '@aztec-labs/aztec.js/protocol';
import { BlockHash } from '@aztec-labs/stdlib/block';
import { deriveStorageSlotInMap } from '@aztec-labs/stdlib/hash';
import { MAX_LOGS_PER_TAG } from '@aztec-labs/stdlib/interfaces/api-limit';
import { TxHash } from '@aztec-labs/stdlib/tx';

import {
  type MessageDomain,
  type RelayRequestParams,
  computeRequestId,
  maxCost,
  packArgs,
  requestMessageLeaf,
  toRelayRequest,
} from '@aztec-relay/relay-lib';

import { type Address, type Hex, hexToBytes, zeroAddress } from 'viem';

import type { ObserverNode } from './aztec_node.js';
import type { Deadline } from './checks.js';
import { RELAY_LEDGER_BALANCES_SLOT, RELAY_LEDGER_DEBIT_SELECTOR } from './relay_ledger.js';
import { TOKEN, entry } from './test_helpers.js';

export const OPEN: Deadline = { expired: false, stopScan: false };
export const CHAIN_ID = 11155111;
export const LEDGER = `0x${'0a'.repeat(32)}`;
export const APP = `0x${'0b'.repeat(32)}`;
export const OTHER_APP = `0x${'0c'.repeat(32)}`;
export const VAULT = '0x0000000000000000000000000000000000000301' as Address;
export const EXECUTOR = '0x0000000000000000000000000000000000000302' as Address;
export const RELAY_FUNDER = '0x0000000000000000000000000000000000000303' as Address;
export const FPC_FUNDER_FEE_POOL = '0x0000000000000000000000000000000000000304' as Address;
export const FEE_POOL = '0x0000000000000000000000000000000000000305' as Address;
export const FEE_ASSET = '0x0000000000000000000000000000000000000306' as Address;
export const FEE_JAR = '0x0000000000000000000000000000000000000307' as Address;
export const THRESHOLD_SETTER = '0x0000000000000000000000000000000000000308' as Address;
export const RELAYER = '0x0000000000000000000000000000000000000401' as Address;
export const PROVER = '0x0000000000000000000000000000000000000402' as Address;
const TARGET = '0x0000000000000000000000000000000000000403' as Address;

/** One whole token of the fee asset. */
export const AZTEC = 10n ** 18n;

/** The storage slot of the FeeJuice contract's map of balances by owner. */
const FEE_JUICE_BALANCES_SLOT = 1n;

const DOMAIN: MessageDomain = {
  ledger: AztecAddress.fromStringUnsafe(LEDGER),
  vault: VAULT,
  rollupVersion: 3n,
  chainId: BigInt(CHAIN_ID),
};

/** The fields of a manifest entry whose deployment relays through aztec-relay. */
export function relayEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return entry({
    relayLedger: LEDGER,
    relayVault: VAULT,
    relayExecutor: EXECUTOR,
    relayFunder: RELAY_FUNDER,
    fees: {
      fpcBeneficiary: APP,
      feeAsset: FEE_ASSET,
      feePool: FEE_POOL,
      fpcFunderFeePool: FPC_FUNDER_FEE_POOL,
      jar: FEE_JAR,
      thresholdSetter: THRESHOLD_SETTER,
    },
    ...overrides,
  });
}

let salts = 0;

/** A request of `APP` with a max cost of 2 AZTEC and its own salt. */
export function requestParams(overrides: Partial<RelayRequestParams> = {}): RelayRequestParams {
  salts += 1;
  return {
    target: TARGET,
    selector: 0x12345678,
    args: '0xabcdef',
    // The max gas payment is 1 AZTEC: 74,000 + 5,300 + 20,649 + 3 * 17 = 100,000 gas at 0.00001 AZTEC.
    gasLimit: 20_649n,
    maxAztecPerGas: 10n ** 13n,
    maxPriorityAztecPerGas: 0n,
    relayTip: AZTEC,
    deadline: 5_000n,
    latencyTip: 0n,
    latencyDeadline: 0n,
    salt: `0x${salts.toString(16).padStart(64, '0')}`,
    ...overrides,
  };
}

export interface FakeRequest {
  app: string;
  params: RelayRequestParams;
}

export function requestIdOf(request: FakeRequest): Hex {
  return computeRequestId(toRelayRequest(AztecAddress.fromStringUnsafe(request.app), request.params));
}

export interface FakeTx {
  hash: TxHash;
  requests: FakeRequest[];
  /** False for a tx whose payload the node has dropped. */
  held: boolean;
  /** False for a tx whose receipt the node reports outside a block. */
  mined: boolean;
  /** The L2-to-L1 messages of the tx. */
  messages: Fr[];
}

/** A tx that requests `requests` from the ledger and sends the message of each. */
export function requestTx(requests: FakeRequest[], overrides: Partial<FakeTx> = {}): FakeTx {
  return {
    hash: TxHash.random(),
    requests,
    held: true,
    mined: true,
    messages: requests.map(request => requestMessageLeaf(requestIdOf(request), DOMAIN)),
    ...overrides,
  };
}

/** The ledger's public call of one request: the debit, then the request's fields and arguments. */
function debitCall(request: FakeRequest) {
  const app = AztecAddress.fromStringUnsafe(request.app);
  const { params } = request;
  const relayRequest = toRelayRequest(app, params);
  const calldata = [
    RELAY_LEDGER_DEBIT_SELECTOR.toField(),
    app.toField(),
    new Fr(maxCost(relayRequest)),
    EthAddress.fromString(params.target).toField(),
    new Fr(params.selector),
    Fr.fromHexString(relayRequest.argsHash),
    new Fr(relayRequest.argsLen),
    // The precondition message and its tx, each an option: a flag, then the value.
    new Fr(params.preconditionMessage !== undefined),
    Fr.fromHexString(params.preconditionMessage ?? '0x00'),
    Fr.ZERO,
    Fr.ZERO,
    new Fr(params.gasLimit),
    new Fr(params.maxAztecPerGas),
    new Fr(params.maxPriorityAztecPerGas),
    new Fr(params.relayTip),
    new Fr(params.deadline),
    new Fr(params.latencyTip),
    new Fr(params.latencyDeadline),
    Fr.fromHexString(params.salt),
    ...packArgs(Buffer.from(hexToBytes(params.args))),
  ];
  return { request: { contractAddress: DOMAIN.ledger, msgSender: DOMAIN.ledger }, calldata };
}

interface FakeBlock {
  number: number;
  hash: BlockHash;
  timestamp: number;
  txs: FakeTx[];
}

/** An L2 node with a chain of blocks, the txs that request relays in them, and public storage. */
export class FakeRelayNode {
  proven: number;
  blocks: FakeBlock[];
  readonly logQueries: { fromBlock: number; toBlock: number }[] = [];
  private readonly storage = new Map<string, bigint>();

  constructor(proven = 10, timestamp = 1_000) {
    this.proven = proven;
    this.blocks = [{ number: proven, hash: BlockHash.random(), timestamp, txs: [] }];
  }

  get tip(): FakeBlock {
    return this.blocks[this.blocks.length - 1];
  }

  addBlock(timestamp: number, ...txs: FakeTx[]): FakeBlock {
    const block = { number: this.tip.number + 1, hash: BlockHash.random(), timestamp, txs };
    this.blocks.push(block);
    return block;
  }

  /** Drops the blocks from `number` on, as a reorg does. */
  dropFrom(number: number): void {
    this.blocks = this.blocks.filter(block => block.number < number);
  }

  async setBalances(app: string, balances: { relay: bigint; feeJuice: bigint }): Promise<void> {
    const owner = AztecAddress.fromStringUnsafe(app);
    const [relaySlot, feeJuiceSlot] = await Promise.all([
      deriveStorageSlotInMap(new Fr(RELAY_LEDGER_BALANCES_SLOT), owner),
      deriveStorageSlotInMap(new Fr(FEE_JUICE_BALANCES_SLOT), owner),
    ]);
    this.storage.set(`${LEDGER}:${relaySlot.toString()}`, balances.relay);
    this.storage.set(`${ProtocolContractAddress.FeeJuice.toString()}:${feeJuiceSlot.toString()}`, balances.feeJuice);
  }

  asNode(): ObserverNode {
    return this as unknown as ObserverNode;
  }

  getBlockData(param: 'proven' | 'proposed' | BlockHash) {
    const block =
      param === 'proposed'
        ? this.tip
        : this.blocks.find(candidate =>
            param === 'proven' ? candidate.number === this.proven : candidate.hash.equals(param),
          );
    return Promise.resolve(
      block && {
        header: { globalVariables: { blockNumber: block.number, timestamp: BigInt(block.timestamp) } },
        blockHash: block.hash,
      },
    );
  }

  getPublicLogsByTags(query: { contractAddress: AztecAddress; tags: unknown[]; fromBlock: number; toBlock: number }) {
    this.logQueries.push({ fromBlock: query.fromBlock, toBlock: query.toBlock });
    const [tag] = query.tags as {
      afterLog?: { blockNumber: number; txIndexWithinBlock: number; logIndexWithinTx: number };
    }[];
    const position = (log: { blockNumber: number; txIndexWithinBlock: number; logIndexWithinTx: number }) =>
      log.blockNumber * 1_000_000 + log.txIndexWithinBlock * 1_000 + log.logIndexWithinTx;
    const logs = this.blocks
      .filter(block => block.number >= query.fromBlock && block.number < query.toBlock)
      .flatMap(block =>
        block.txs.flatMap((tx, txIndexWithinBlock) =>
          tx.requests.map((_, logIndexWithinTx) => ({
            logData: [Fr.ZERO],
            blockNumber: block.number,
            blockHash: block.hash,
            blockTimestamp: BigInt(block.timestamp),
            txHash: tx.hash,
            txIndexWithinBlock,
            logIndexWithinTx,
          })),
        ),
      )
      .filter(log => tag.afterLog === undefined || position(log) > position(tag.afterLog));
    return Promise.resolve([query.contractAddress.equals(DOMAIN.ledger) ? logs.slice(0, MAX_LOGS_PER_TAG) : []]);
  }

  getTxByHash(hash: TxHash) {
    const tx = this.blocks.flatMap(block => block.txs).find(candidate => candidate.hash.equals(hash));
    return Promise.resolve(
      tx?.held ? { getPublicCallRequestsWithCalldata: () => tx.requests.map(debitCall) } : undefined,
    );
  }

  getTxReceipt(hash: TxHash) {
    const block = this.blocks.find(candidate => candidate.txs.some(tx => tx.hash.equals(hash)));
    const tx = block?.txs.find(candidate => candidate.hash.equals(hash));
    return Promise.resolve({
      isMined: () => tx?.mined === true,
      blockHash: block?.hash,
      blockNumber: block?.number,
      txEffect: tx && { l2ToL1Msgs: tx.messages },
    });
  }

  getPublicStorageAt(_block: 'latest', contract: AztecAddress, slot: Fr) {
    return Promise.resolve(new Fr(this.storage.get(`${contract.toString()}:${slot.toString()}`) ?? 0n));
  }
}

export interface FakeVaultLog {
  eventName: 'Claimed' | 'Refunded' | 'LatencyTipPaid';
  args: Record<string, unknown> & { requestId: Hex };
  blockNumber: bigint;
  logIndex: number;
}

export interface FakeSpender {
  config: {
    spender: Address;
    idleTimeout: bigint;
    reserve: bigint;
    activeUntil: bigint;
    amountPerPeriod: bigint;
    period: bigint;
  };
  rateCapLeft: bigint;
  lastPulledAt: bigint;
  protectedReserves: bigint;
}

export function spender(
  address: Address,
  terms: { activeUntil: bigint; lastPulledAt?: bigint; idleTimeout?: bigint },
): FakeSpender {
  return {
    config: {
      spender: address,
      idleTimeout: terms.idleTimeout ?? 31_536_000n,
      reserve: 0n,
      activeUntil: terms.activeUntil,
      amountPerPeriod: 600n * AZTEC,
      period: 86_400n,
    },
    rateCapLeft: 600n * AZTEC,
    lastPulledAt: terms.lastPulledAt ?? 0n,
    protectedReserves: 0n,
  };
}

/** An L1 client with the relay vault and executor, the FeePool, the fee jar's price and ERC-20 transfers. */
export class FakeRelayL1 {
  finalized = { number: 100n, timestamp: 2_000n };
  latest = { number: 110n, timestamp: 2_120n };
  vault = { VERSION: 3n, LEDGER: LEDGER as Hex, EXECUTOR };
  /** The L1 block that holds the receipt of each request that a relayer ran. */
  receiptBlocks = new Map<Hex, bigint>();
  vaultLogs: FakeVaultLog[] = [];
  remainders = new Map<string, bigint>();
  feePool = { balance: 0n, spenders: [] as FakeSpender[], available: new Map<Address, bigint>() };
  /** The setter's quote for its target of 50 USD. */
  quote = 6_500n * AZTEC;
  transfers: { token: Address; to: Address; value: bigint; blockNumber: bigint }[] = [];
  tokens = new Map<Address, { symbol: string; decimals: number }>([[TOKEN, { symbol: 'DAI', decimals: 18 }]]);
  /** What fails: a contract function or an RPC method by name, or `getLogs:` and the address whose logs fail. */
  readonly failing = new Set<string>();
  readonly logQueries: { address: Address | Address[]; fromBlock: bigint; toBlock: bigint }[] = [];

  asClient<T>(): T {
    return this as unknown as T;
  }

  getBlock(args: { blockTag: 'finalized' | 'latest' }) {
    return this.answer(['getBlock'], () => this[args.blockTag]);
  }

  readContract(args: { address: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) {
    return this.answer([args.functionName], () => {
      const [first] = args.args ?? [];
      switch (args.functionName) {
        case 'VERSION':
        case 'LEDGER':
        case 'EXECUTOR':
          return this.vault[args.functionName];
        case 'remainders':
          return this.remainders.get(first as string) ?? 0n;
        case 'balance':
          return this.feePool.balance;
        case 'spenders':
          return this.feePool.spenders;
        case 'available':
          return this.feePool.available.get(first as Address) ?? 0n;
        case 'quote':
          return this.quote;
        case 'TARGET_USD':
          return 50n * 10n ** 18n;
        case 'decimals':
          return this.tokenOf(args.address).decimals;
        case 'symbol':
          return this.tokenOf(args.address).symbol;
        default:
          throw new Error(`unexpected read of ${args.functionName}`);
      }
    });
  }

  multicall(args: { contracts: { args: readonly [Hex] }[]; blockNumber: bigint }) {
    return this.answer(['multicall'], () =>
      args.contracts.map(call => {
        const block = this.receiptBlocks.get(call.args[0]);
        const run = block !== undefined && block <= args.blockNumber;
        return { status: 'success', result: [run ? RELAYER : zeroAddress, run ? AZTEC : 0n] };
      }),
    );
  }

  getLogs(args: {
    address: Address | Address[];
    events?: unknown;
    args?: { to: Address };
    fromBlock: bigint;
    toBlock: bigint;
  }) {
    const emitter = args.events === undefined ? args.args?.to : args.address;
    return this.answer(['getLogs', `getLogs:${String(emitter)}`], () => {
      this.logQueries.push({ address: args.address, fromBlock: args.fromBlock, toBlock: args.toBlock });
      const inRange = (log: { blockNumber: bigint }) =>
        log.blockNumber >= args.fromBlock && log.blockNumber <= args.toBlock;
      if (args.events !== undefined) {
        return args.address === VAULT ? this.vaultLogs.filter(inRange) : [];
      }
      return this.transfers
        .filter(transfer => inRange(transfer) && transfer.to === args.args?.to && args.address.includes(transfer.token))
        .map(transfer => ({ address: transfer.token, args: { to: transfer.to, value: transfer.value } }));
    });
  }

  private tokenOf(address: Address) {
    const token = this.tokens.get(address);
    if (token === undefined) {
      throw new Error(`no token at ${address}`);
    }
    return token;
  }

  private answer<T>(names: string[], read: () => T): Promise<T> {
    const failed = names.find(name => this.failing.has(name));
    return failed === undefined ? Promise.resolve().then(read) : Promise.reject(new Error(`${failed} failed`));
  }
}

/** A store that keeps its state as JSON, as the S3 store does. */
export function memoryStore<T>(empty: () => T) {
  const store = {
    saved: undefined as string | undefined,
    load: () => Promise.resolve(store.saved === undefined ? empty() : (JSON.parse(store.saved) as T)),
    save: (state: T) => {
      store.saved = JSON.stringify(state);
      return Promise.resolve();
    },
  };
  return store;
}
