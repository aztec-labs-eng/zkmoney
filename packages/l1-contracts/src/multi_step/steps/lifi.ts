import {
  type Address,
  type Hex,
  encodeAbiParameters,
  isAddressEqual,
  pad,
  parseAbiParameters,
  zeroAddress,
} from 'viem';

import { LifiIntentAdapterAbi } from '../../artifacts.js';
import { type BuildLane, buildFromEmptyLane, compilePaidLane } from '../lane.js';
import { type AdapterConfig, type Chain, ETH, adapterSteps } from './step.js';

export type LifiOpen<In extends Address = Address> = {
  token: In;
  destinationChainId: bigint;
  inputSettler: Address;
  inputOracle: Address;
  outputOracle: Hex;
  outputSettler: Hex;
  outputToken: Hex;
  recipient: Hex;
  minOut: bigint;
  refundTo: Address;
  nonce: bigint;
  fillWindow: number;
  expiryWindow: number;
  context: Hex;
};

export type LifiOpenWithHook<In extends Address = Address> = Omit<LifiOpen<In>, 'recipient' | 'outputToken'> & {
  outputToken: Address;
  hook: { target: Address; calldata: Hex } | { lane: BuildLane; fallbackTo: Address };
};

export function lifiSteps(c: AdapterConfig, chain: Chain) {
  const define = adapterSteps(c.address, LifiIntentAdapterAbi);
  return {
    ...c,
    open<In extends Address>(p: LifiOpen<In>) {
      assertOrder(p);
      return define.noPayout({
        fn: 'lifiOpen',
        in: p.token,
        minOut: p.minOut,
        args: s => [{ ...openArgs(p), amount: s.amount }] as const,
      });
    },

    openWithHook<In extends Address>(p: LifiOpenWithHook<In>) {
      const { hook, ...open } = p;
      assertOrder(open);
      const { recipient, callbackData } =
        'lane' in hook
          ? laneHook(c.address, chain, hook, open)
          : { recipient: hook.target, callbackData: hook.calldata };
      return define.noPayout({
        fn: 'lifiOpenWithHook',
        in: p.token,
        minOut: p.minOut,
        args: s => [{ ...openArgs({ ...open, recipient }), callbackData, amount: s.amount }] as const,
      });
    },
  };
}

function laneHook(
  adapter: Address,
  chain: Chain,
  hook: { lane: BuildLane; fallbackTo: Address },
  open: { destinationChainId: bigint; outputToken: Address },
) {
  if (open.destinationChainId !== chain.chainId) {
    throw new Error(
      `A lane hook runs on the adapter, so it needs destinationChainId ${chain.chainId}, got ${open.destinationChainId}`,
    );
  }
  if (isAddressEqual(hook.fallbackTo, zeroAddress)) {
    throw new Error('fallbackTo must not be zero');
  }
  const spec = buildFromEmptyLane(hook.lane);
  const { paidAt, calls } = compilePaidLane(open.outputToken, spec, [adapter, ...spec.steps.map(step => step.adapter)]);
  return {
    recipient: adapter,
    callbackData: encodeAbiParameters(HOOK_PARAMETERS, [paidAt, hook.fallbackTo, calls]),
  };
}

function assertOrder(p: Pick<LifiOpen, 'refundTo' | 'fillWindow' | 'expiryWindow'>) {
  if (isAddressEqual(p.refundTo, zeroAddress)) {
    throw new Error('refundTo must not be zero');
  }
  if (p.expiryWindow <= p.fillWindow) {
    throw new Error(`expiryWindow (${p.expiryWindow}) must be longer than fillWindow (${p.fillWindow})`);
  }
}

const HOOK_PARAMETERS = parseAbiParameters('address, address, (address target, bytes data)[]');

function openArgs({ recipient, minOut, refundTo, outputToken, ...p }: LifiOpen) {
  return {
    ...p,
    recipient: pad(recipient, { size: 32 }),
    outputToken: outputTokenOf(outputToken),
    minOutput: minOut,
    refundRecipient: refundTo,
  };
}

function outputTokenOf(token: Hex) {
  return pad(token.toLowerCase() === ETH.toLowerCase() ? zeroAddress : token, { size: 32 });
}
