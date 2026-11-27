// The SIPAs of the intent factory: one owned factory for every SIPA type, keyed by a `uint8` intent. Its clones also
// commit to the rollup version and the forwarding table, whose rows are keyed by intent. The per-type factories of
// `sipa_factory.ts` replace it, but its addresses stay funded and keep sweeping through its own subsidies and table.
import {
  type Address,
  type Hex,
  type PublicClient,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  numberToHex,
  parseAbi,
  zeroHash,
} from 'viem';

/** The Solidity `Intent` of the intent factory. */
export enum SipaIntent {
  None = 0,
  Deposit = 1,
  Registration = 2,
  // 3 was UserOp. A factory that blessed UserOpSIPA keeps it as intent 3.
  AddPasskey = 4,
}

export const IntentSIPAFactoryAbi = parseAbi([
  'function deploySIPA(address implementation, bytes32 intentHash, bytes32 recoveryCommitment, uint256 rollupVersion, bool resweepable, address table) returns (address)',
  'function predictSIPA(address implementation, bytes32 intentHash, bytes32 recoveryCommitment, uint256 rollupVersion, bool resweepable, address table) view returns (address)',
  'function implementationFor(uint8 intent) view returns (address implementation)',
  'function intentOf(address implementation) view returns (uint8 intent)',
  'function sipaIntentOf(address clone) view returns (uint8)',
  'function cloneImplementation(address clone) view returns (address implementation)',
  'function approvedTable(address table) view returns (bool approved)',
  'event ImplementationBlessed(address indexed implementation, uint8 indexed intent)',
  'error SIPAFactory__RecoveryCommitmentTooLarge(bytes32 recoveryCommitment)',
  'error SIPAFactory__ZeroImplementation()',
  'error SIPAFactory__ZeroTable()',
]);

export const IntentSIPAAbi = parseAbi(['function forwardingTable() view returns (address)']);

export const IntentDepositSubsidyAbi = parseAbi([
  'function deployAndSweepForSubsidy(address table, uint8 intent, bytes32 recoveryCommitment, bool resweepable, address token, address relayer, bytes intentData, bytes proofs) returns (uint256 subsidy)',
  'function SIPA_FACTORY() view returns (address)',
  'function ROLLUP_VERSION() view returns (uint256)',
]);

export const IntentForwardingTableAbi = parseAbi([
  'function rowFor(address token, uint8 intent) view returns (address portal, address beneficiary, uint128 beneficiaryFee, uint128 sweepTip)',
]);

/** The creation args of an intent-factory SIPA. `implementation` is the intent type. */
export interface IntentSipaDeployArgs {
  implementation: Address;
  intentHash: Hex;
  recoveryCommitment: Hex;
  rollupVersion: bigint;
  resweepable: boolean;
  forwardingTable: Address;
}

export function encodeIntentDeploySIPA(args: IntentSipaDeployArgs): Hex {
  return encodeFunctionData({
    abi: IntentSIPAFactoryAbi,
    functionName: 'deploySIPA',
    args: [
      args.implementation,
      args.intentHash,
      args.recoveryCommitment,
      args.rollupVersion,
      args.resweepable,
      args.forwardingTable,
    ],
  });
}

/** The implementation that new SIPAs of `intent` clone. Zero when the factory has none for it. */
export async function readIntentSIPAImplementation(
  publicClient: PublicClient,
  sipaFactory: Address,
  intent: SipaIntent,
): Promise<Address> {
  return publicClient.readContract({
    address: sipaFactory,
    abi: IntentSIPAFactoryAbi,
    functionName: 'implementationFor',
    args: [intent],
  });
}

/** The intent `implementation` is blessed as, or `None`. Blessing is add-only. */
export async function readBlessedIntent(
  publicClient: PublicClient,
  sipaFactory: Address,
  implementation: Address,
): Promise<SipaIntent> {
  return (await publicClient.readContract({
    address: sipaFactory,
    abi: IntentSIPAFactoryAbi,
    functionName: 'intentOf',
    args: [implementation],
  })) as SipaIntent;
}

export async function predictIntentSIPA(
  publicClient: PublicClient,
  sipaFactory: Address,
  args: IntentSipaDeployArgs,
): Promise<Address> {
  return publicClient.readContract({
    address: sipaFactory,
    abi: IntentSIPAFactoryAbi,
    functionName: 'predictSIPA',
    args: [
      args.implementation,
      args.intentHash,
      args.recoveryCommitment,
      args.rollupVersion,
      args.resweepable,
      args.forwardingTable,
    ],
  });
}

const INTENT_SIPA_ARGS = [
  { type: 'bytes32' },
  { type: 'bytes32' },
  { type: 'uint256' },
  { type: 'bool' },
  { type: 'address' },
] as const;

/** The address that `predictIntentSIPA` returns, computed without a call. */
export function computeIntentSIPAAddress(sipaFactory: Address, args: IntentSipaDeployArgs): Address {
  const encoded = encodeAbiParameters(INTENT_SIPA_ARGS, [
    args.intentHash,
    args.recoveryCommitment,
    args.rollupVersion,
    args.resweepable,
    args.forwardingTable,
  ]);
  const bytecode = concatHex([
    '0x61',
    numberToHex((encoded.length - 2) / 2 + 0x2d, { size: 2 }),
    '0x3d81600a3d39f3363d3d373d3d3d363d73',
    args.implementation,
    '0x5af43d82803e903d91602b57fd5bf3',
    encoded,
  ]);
  return getContractAddress({ opcode: 'CREATE2', from: sipaFactory, salt: zeroHash, bytecode });
}

/** `deployAndSweepForSubsidy` of an intent-factory subsidy. The subsidy takes the implementation from its factory's
 *  `implementationFor(intent)` and the rollup version from its portal. */
export function encodeIntentDeployAndSweepForSubsidy(
  deploy: { forwardingTable: Address; intent: SipaIntent; recoveryCommitment: Hex; resweepable: boolean },
  sweep: { token: Address; relayer: Address; intentData: Hex; proofs: Hex },
): Hex {
  return encodeFunctionData({
    abi: IntentDepositSubsidyAbi,
    functionName: 'deployAndSweepForSubsidy',
    args: [
      deploy.forwardingTable,
      deploy.intent,
      deploy.recoveryCommitment,
      deploy.resweepable,
      sweep.token,
      sweep.relayer,
      sweep.intentData,
      sweep.proofs,
    ],
  });
}
