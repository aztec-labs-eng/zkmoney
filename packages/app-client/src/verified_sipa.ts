// A deposit SIPA of a verified portal. The account authorizes the SIPA as its depositor on Aztec, and the SIPA presents
// that authorization to the portal on L1 when it is swept.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { Fr } from '@aztec-labs/aztec.js/fields';
import type { TxHash } from '@aztec-labs/aztec.js/tx';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { VerifiedOxidePortalAbi } from '@oxide/l1-contracts/abis/VerifiedOxidePortal.js';
import { RollupCheckpointLog } from '@oxide/l1-contracts/rollup_checkpoint_log.js';
import { type AuthorizationWitness, computeAuthorizationWitness } from '@oxide/oxide-client/authorization_witness.js';
import { authorizationWitnessToAbi } from '@oxide/oxide-client/verified_deposit.js';
import {
  type DepositAuthorization,
  type DepositAuthorizationDomain,
  authorizationLeaf,
} from '@oxide/oxide-lib/authorization.js';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import { VerifiedDepositSIPAFactoryAbi } from '@obsidion/l1-contracts/artifacts.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { encodeDeploySIPA, predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { encodeSipaRecoverERC20, sipaERC20RecoveryDigest } from '@obsidion/l1-contracts/sipa_recovery.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import {
  MULTICALL3_ADDRESS,
  encodeAggregate3,
  isContractDeployed,
} from '@obsidion/l1-contracts/sipa_sweep_operation.js';

import type { SipaEvent } from './sipa_event_calls.js';

import {
  type Address,
  type Hex,
  type PublicClient,
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
  keccak256,
} from 'viem';

/** A resweepable SIPA of a verified factory. */
export interface VerifiedSipa {
  factory: Address;
  sipa: Address;
  /** The commitment to the account that each deposit goes to. The authorization names it. */
  recipientCommitment: Fr;
  intentData: Hex;
  recoveryCommitment: Hex;
}

/** The authorization that `DepositAuth` sent for a verified SIPA, and its transaction. */
export interface SentAuthorization {
  authorization: DepositAuthorization;
  domain: DepositAuthorizationDomain;
  txHash: TxHash;
}

/**
 * The witness that the authorization has on L1 now: none until its checkpoint is on L1, a checkpoint log witness until
 * its epoch is proven, then an Outbox witness until the deadline.
 */
export type VerifiedWitness = { kind: 'none' } | { kind: 'log' | 'outbox'; witness: AuthorizationWitness };

const WITNESS_PARAM = getAbiItem({ abi: VerifiedOxidePortalAbi, name: 'authorizeDeposit' }).inputs[3];

/** The verified SIPA of `user` for `salt` on `factory`. `recoveryAccount` can recover its funds. */
export async function prepareVerifiedSipa(
  publicClient: PublicClient,
  args: { factory: Address; user: AztecAddress; salt: Fr; recoveryAccount: EthAddress },
): Promise<VerifiedSipa> {
  const recipientCommitment = await computeRecipientCommitment(args.salt, args.user);
  const intentData = encodeDepositIntentData(bytesToHex(recipientCommitment.toBuffer()));
  const recoveryCommitment = deriveRecoveryCommitment(args.salt, args.recoveryAccount).toString() as Hex;
  const sipa = await predictSIPA(publicClient, args.factory, {
    intentHash: keccak256(intentData),
    recoveryCommitment,
    resweepable: true,
  });
  return { factory: args.factory, sipa, recipientCommitment, intentData, recoveryCommitment };
}

/** The `SIPA` event of a verified SIPA, which tells its account the salt. */
export function verifiedSipaEvent(sipa: VerifiedSipa, salt: Fr): SipaEvent {
  return { sharedSecretSalt: salt, resweepable: true, intentHash: keccak256(sipa.intentData) };
}

/** The witness that L1 holds now for `sent`. */
export async function readVerifiedWitness(args: {
  chain: Parameters<typeof computeAuthorizationWitness>[0]['chain'];
  l1: { client: PublicClient; rollup: Address };
  sent: SentAuthorization;
}): Promise<VerifiedWitness> {
  const witness = await computeAuthorizationWitness({
    chain: args.chain,
    rollup: new RollupCheckpointLog(args.l1.client, args.l1.rollup),
    txHash: args.sent.txHash,
    leaf: authorizationLeaf(args.sent.domain, args.sent.authorization),
  });
  if (!witness) {
    return { kind: 'none' };
  }
  return { kind: witness.fromOutbox ? 'outbox' : 'log', witness };
}

/**
 * The operation that sweeps `token` from the SIPA once it holds some: the factory's `deployAndSweep` with the
 * authorization and `witness`, paying `operationExecutor` the sweep tip.
 */
export function buildVerifiedSweepOperation(args: {
  sipa: VerifiedSipa;
  sent: SentAuthorization;
  witness: AuthorizationWitness;
  token: Address;
  operationExecutor: Address;
}): BroadcastL1Operation {
  const { sipa, sent, token } = args;
  const abiWitness = authorizationWitnessToAbi(args.witness);
  const proofs = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }, WITNESS_PARAM],
    [sent.authorization.maxAmount, sent.authorization.deadline, { ...abiWitness, path: abiWitness.path as Hex[] }],
  );
  const calldata = encodeFunctionData({
    abi: VerifiedDepositSIPAFactoryAbi,
    functionName: 'deployAndSweep',
    args: [sipa.recoveryCommitment, token, args.operationExecutor, sipa.intentData, proofs],
  });
  const tokenAddress = EthAddress.fromString(token);
  return {
    target: EthAddress.fromString(sipa.factory),
    payoutToken: tokenAddress,
    calldata: Buffer.from(calldata.slice(2), 'hex'),
    condition: L1OperationCondition.balance(tokenAddress, EthAddress.fromString(sipa.sipa)),
  };
}

/**
 * The L1 call that moves `token` from the SIPA to `target`, authorized by the recovery account's signature over the
 * SIPA's recovery digest. A clone that has no code is deployed in the same call, through Multicall3. Any account can
 * send the call.
 */
export async function recoverVerifiedSipa(args: {
  client: PublicClient;
  sipa: VerifiedSipa;
  salt: Fr;
  recoveryAccount: EthAddress;
  token: Address;
  target: Address;
  nonce: Hex;
  /** The recovery account's ERC-1271 signature over `digest`. */
  sign: (digest: Hex) => Promise<Hex>;
}): Promise<{ to: Address; data: Hex }> {
  const { client, sipa, token, target, nonce } = args;
  const digest = sipaERC20RecoveryDigest(sipa.sipa, BigInt(await client.getChainId()), target, token, nonce);
  const recover = encodeSipaRecoverERC20({
    sharedSecretSalt: args.salt.toString() as Hex,
    account: args.recoveryAccount.toString() as Address,
    signature: await args.sign(digest),
    target,
    token,
    nonce,
  });
  if (await isContractDeployed(client, sipa.sipa)) {
    return { to: sipa.sipa, data: recover };
  }
  const deploy = encodeDeploySIPA({
    intentHash: keccak256(sipa.intentData),
    recoveryCommitment: sipa.recoveryCommitment,
    resweepable: true,
  });
  return {
    to: MULTICALL3_ADDRESS,
    data: encodeAggregate3([
      { target: sipa.factory, allowFailure: false, callData: deploy },
      { target: sipa.sipa, allowFailure: false, callData: recover },
    ]),
  };
}
