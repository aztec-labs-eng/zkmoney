import {
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type EncodeFunctionDataParameters,
  type Hex,
  encodeFunctionData,
  zeroAddress,
} from 'viem';

export const UNBOUNDED = 0n;

export const ETH: Address = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';

export const NO_TOKEN = zeroAddress;
export type NO_TOKEN = typeof NO_TOKEN;

export type AdapterConfig = { address: Address };

export type Chain = { chainId: bigint };

export type Flow = {
  amount: bigint;
  recipient: Address;
};

export type Step<In extends Address = Address, Out extends Address = Address> = {
  readonly adapter: Address;
  readonly fn: string;
  readonly in: In;
  readonly out: Out;
  readonly minOut?: bigint;
  encode(flow: Flow): Hex;
};

export function adapterSteps<const abi extends Abi>(adapter: Address, abi: abi) {
  type Fn = ContractFunctionName<abi, 'nonpayable' | 'view'>;
  type Args<fn extends Fn> = ContractFunctionArgs<abi, 'nonpayable' | 'view', fn>;
  const encode = <fn extends Fn>(fn: fn, args: Args<fn>) =>
    encodeFunctionData({ abi, functionName: fn, args } as EncodeFunctionDataParameters);
  type Definition<fn extends Fn, In extends Address, Out extends Address> = {
    fn: fn;
    in: In;
    out: Out;
    minOut?: bigint;
    args: (flow: Flow) => Args<fn>;
  };
  type NoPayoutDefinition<fn extends Fn, In extends Address> = Omit<Definition<fn, In, NO_TOKEN>, 'out'>;
  const step = <fn extends Fn, In extends Address, Out extends Address>(s: Definition<fn, In, Out>): Step<In, Out> => ({
    adapter,
    fn: s.fn,
    in: s.in,
    out: s.out,
    minOut: s.minOut,
    encode: flow => encode(s.fn, s.args(flow)),
  });
  return {
    step,
    noPayout<fn extends Fn, In extends Address>(s: NoPayoutDefinition<fn, In>) {
      return step({ ...s, out: NO_TOKEN });
    },
  };
}
