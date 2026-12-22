import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { StablecoinWithdrawalExecutorAbi } from '@obsidion/l1-contracts/artifacts.js';
import { MAINNET_WETH } from '@obsidion/l1-contracts/deposit_tokens.js';
import { encodeExecutorRelayerPayload, withdrawalExecutionAmount } from '@obsidion/l1-contracts/executor.js';
import {
  StablecoinWithdrawalRoute,
  encodeStablecoinWithdrawalPayload,
} from '@obsidion/l1-contracts/stablecoin_withdrawal_executor.js';

import {
  type Address,
  BaseError,
  type Hex,
  type PublicClient,
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  keccak256,
  numberToHex,
  parseAbi,
  parseEventLogs,
} from 'viem';

import { type StablecoinWithdrawalExecutor, stablecoinWithdrawalRoute } from './stablecoin_withdrawal_executor.js';

export { MAINNET_WETH };

const WETH_WITHDRAWAL_ABI = parseAbi(['event Withdrawal(address indexed src, uint256 wad)']);

const WITHDRAWAL_FLOW = 0;

const SIMULATION_COMMITMENT =
  `0x00${keccak256(new TextEncoder().encode('oxide.stablecoin-withdrawal-quote')).slice(4)}` as Hex;

const SIMULATION_TIP_RECIPIENT = EthAddress.fromString(
  `0x${keccak256(new TextEncoder().encode('oxide.stablecoin-withdrawal-quote.tip-recipient')).slice(-40)}`,
);

const BALANCE_SLOT_CANDIDATES = 32;
const BALANCE_SLOT_MARKER = 1n << 128n;
const BALANCE_PROBE_HOLDER = '0x1111111111111111111111111111111111111111';

export interface StablecoinWithdrawalQuoteArgs {
  executor: Pick<StablecoinWithdrawalExecutor, 'address' | 'asset'>;
  recipient: EthAddress;
  amount: bigint;
  proverTip: bigint;
  relayerTip: bigint;
  outputToken?: EthAddress;
  daiForGas?: bigint;
}

export interface StablecoinWithdrawalQuote {
  amountOut: bigint;
  gasOut: bigint;
}

export async function quoteStablecoinWithdrawal(
  client: Pick<PublicClient, 'readContract' | 'simulateBlocks'>,
  args: StablecoinWithdrawalQuoteArgs,
): Promise<StablecoinWithdrawalQuote> {
  const daiForGas = args.daiForGas ?? 0n;
  stablecoinWithdrawalRoute(args.executor, args.outputToken, daiForGas);
  const executed = withdrawalExecutionAmount(args.amount, args.proverTip);
  const [portal, balanceSlot] = await Promise.all([
    client.readContract({
      address: args.executor.address.toString(),
      abi: StablecoinWithdrawalExecutorAbi,
      functionName: 'PORTAL',
    }),
    findBalanceOfSlot(client, args.executor.asset.toString()),
  ]);
  const simulate = (executed: bigint, daiForGas: bigint) =>
    simulateExecute(client, args, { portal, balanceSlot, executed, daiForGas });
  const quote = await simulate(executed, daiForGas);
  if (daiForGas === 0n || quote.gasOut > 0n) {
    return quote;
  }
  const { amountOut } = await simulate(executed - daiForGas, 0n);
  return { amountOut, gasOut: 0n };
}

async function simulateExecute(
  client: Pick<PublicClient, 'simulateBlocks'>,
  args: StablecoinWithdrawalQuoteArgs,
  run: { portal: Address; balanceSlot: bigint; executed: bigint; daiForGas: bigint },
): Promise<StablecoinWithdrawalQuote> {
  const executor = args.executor.address.toString();
  const outputToken = (args.outputToken ?? args.executor.asset).toString();
  const route = stablecoinWithdrawalRoute(args.executor, args.outputToken, run.daiForGas);
  const userPayload = encodeStablecoinWithdrawalPayload({
    route,
    recipient: args.recipient,
    daiForGas: run.daiForGas,
    minOut: route === StablecoinWithdrawalRoute.DAI ? 0n : 1n,
    recoveryCommitment: SIMULATION_COMMITMENT,
    relayerTip: args.relayerTip,
  });
  const relayerPayload = encodeExecutorRelayerPayload({ tipRecipient: SIMULATION_TIP_RECIPIENT });
  const [block] = await client.simulateBlocks({
    blocks: [
      {
        stateOverrides: [
          {
            address: args.executor.asset.toString(),
            stateDiff: [
              { slot: mappingSlot(executor, run.balanceSlot), value: numberToHex(run.executed, { size: 32 }) },
            ],
          },
        ],
        calls: [
          {
            account: run.portal,
            to: executor,
            data: encodeFunctionData({
              abi: StablecoinWithdrawalExecutorAbi,
              functionName: 'execute',
              args: [WITHDRAWAL_FLOW, run.executed, bytesToHex(userPayload), bytesToHex(relayerPayload)],
            }),
          },
        ],
      },
    ],
  });
  const call = block?.calls[0];
  if (!call) {
    throw new Error('The stablecoin withdrawal simulation returned no call');
  }
  if (call.status === 'failure') {
    const reason = call.error instanceof BaseError ? call.error.shortMessage : call.error.message;
    throw new Error(`The stablecoin withdrawal reverts: ${reason}`, { cause: call.error });
  }
  const amountOut = parseEventLogs({
    abi: erc20Abi,
    eventName: 'Transfer',
    logs: call.logs ?? [],
    args: { to: args.recipient.toString() },
  })
    .filter(log => isAddressEqual(log.address, outputToken))
    .reduce((sum, log) => sum + log.args.value, 0n);
  const gasOut = parseEventLogs({
    abi: WETH_WITHDRAWAL_ABI,
    eventName: 'Withdrawal',
    logs: call.logs ?? [],
    args: { src: executor },
  })
    .filter(log => isAddressEqual(log.address, MAINNET_WETH.toString()))
    .reduce((sum, log) => sum + log.args.wad, 0n);
  return { amountOut, gasOut };
}

export async function findBalanceOfSlot(client: Pick<PublicClient, 'readContract'>, token: Address): Promise<bigint> {
  const stateDiff = Array.from({ length: BALANCE_SLOT_CANDIDATES }, (_, slot) => ({
    slot: mappingSlot(BALANCE_PROBE_HOLDER, BigInt(slot)),
    value: numberToHex(BALANCE_SLOT_MARKER + BigInt(slot), { size: 32 }),
  }));
  const read = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [BALANCE_PROBE_HOLDER],
    stateOverride: [{ address: token, stateDiff }],
  });
  const slot = read - BALANCE_SLOT_MARKER;
  if (slot < 0n || slot >= BigInt(BALANCE_SLOT_CANDIDATES)) {
    throw new Error(
      `${token} keeps balanceOf in no Solidity mapping in storage slots 0 to ${BALANCE_SLOT_CANDIDATES - 1}`,
    );
  }
  return slot;
}

function mappingSlot(key: Address, slot: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [key, slot]));
}
