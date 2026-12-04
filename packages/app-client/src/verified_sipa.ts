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
import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';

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

/** A sweep broadcast and the witness that it carries. */
export interface VerifiedSweepOperation {
  operation: BroadcastL1Operation;
  witness: AuthorizationWitness;
}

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

/**
 * The broadcast that sweeps `token` from the SIPA once it holds some: the factory's `deployAndSweep` with the
 * authorization and its witness, paying `operationExecutor` the sweep tip. Undefined while L1 has no root for the
 * authorization. A checkpoint log witness stops passing once its epoch is proven; build the broadcast again then, and
 * it carries an Outbox witness.
 */
export async function buildVerifiedSweepOperation(args: {
  chain: Parameters<typeof computeAuthorizationWitness>[0]['chain'];
  l1: { client: PublicClient; rollup: Address };
  sipa: VerifiedSipa;
  sent: SentAuthorization;
  token: Address;
  operationExecutor: Address;
}): Promise<VerifiedSweepOperation | undefined> {
  const { sipa, sent, token } = args;
  const witness = await computeAuthorizationWitness({
    chain: args.chain,
    rollup: new RollupCheckpointLog(args.l1.client, args.l1.rollup),
    txHash: sent.txHash,
    leaf: authorizationLeaf(sent.domain, sent.authorization),
  });
  if (!witness) {
    return undefined;
  }
  const abiWitness = authorizationWitnessToAbi(witness);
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
    operation: {
      target: EthAddress.fromString(sipa.factory),
      payoutToken: tokenAddress,
      calldata: Buffer.from(calldata.slice(2), 'hex'),
      condition: L1OperationCondition.balance(tokenAddress, EthAddress.fromString(sipa.sipa)),
    },
    witness,
  };
}
