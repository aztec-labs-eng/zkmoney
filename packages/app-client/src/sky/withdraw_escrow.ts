import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import type { WithdrawalExecutor } from '../executors/plain_withdrawal_executor.js';
import {
  type EscrowWithdrawal,
  type EscrowWithdrawalArgs,
  buildEscrowWithdrawal,
} from '../withdraw_escrows/escrow_withdrawal.js';

import type { Hex } from 'viem';

import { type SkyEscrowArgs, type SkyRoute, encodeSkyEscrowArgs, encodeSkyEscrowDeploy } from './sky_savings.js';

export interface SkyEscrowWithdrawalArgs extends Omit<EscrowWithdrawalArgs, 'plainWithdrawalExecutor'> {
  skyEscrowFactory: EthAddress;
  route: SkyRoute;
  recipientCommitment: Hex;
  withdrawalExecutor: WithdrawalExecutor;
}

export type SkyEscrowWithdrawal = EscrowWithdrawal<SkyEscrowArgs>;

export function buildSkyEscrowWithdrawal(args: SkyEscrowWithdrawalArgs): SkyEscrowWithdrawal {
  return buildEscrowWithdrawal(
    ({ nonce, recoveryCommitment }) => {
      const escrowArgs: SkyEscrowArgs = {
        route: args.route,
        recipientCommitment: args.recipientCommitment,
        recoveryCommitment,
        relayerTip: args.relayerTip,
        nonce,
      };
      return {
        escrowArgs,
        encodedArgs: encodeSkyEscrowArgs(escrowArgs),
        deployCalldata: encodeSkyEscrowDeploy(escrowArgs),
      };
    },
    { args: { ...args, plainWithdrawalExecutor: args.withdrawalExecutor }, factory: args.skyEscrowFactory },
  );
}
