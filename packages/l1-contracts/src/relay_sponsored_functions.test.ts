import { type Abi, getAbiItem, toFunctionSignature } from 'viem';
import { describe, expect, it } from 'vitest';

import { OxidePortalAbi } from '@oxide/l1-contracts/artifacts.js';

import { DepositSubsidyAbi, EntryPointAbi, FPCFunderFeePoolAbi, RelayWithdrawalAdapterAbi } from './artifacts.js';
import { IntentDepositSubsidyAbi } from './intent_sipa.js';
import { LegacyFrozenDepositRefundAbi } from './l1_operation_kind.js';
import { encodeRelayWithdrawal } from './relay_withdrawal.js';
import {
  RELAY_SPONSORED_FUNCTIONS,
  type RelaySponsoredTarget,
  relaySponsoredSelector,
  relaySponsoredSelectorHex,
} from './relay_sponsored_functions.js';

/** The ABIs that a target of each kind can have. */
const ABIS: Record<RelaySponsoredTarget, Abi[]> = {
  exitAdapter: [RelayWithdrawalAdapterAbi],
  depositSubsidy: [DepositSubsidyAbi],
  // `IntentDepositSubsidyAbi` lists what only the intent subsidy has. The wallet encodes its `sweepForSubsidy` with
  // `DepositSubsidyAbi` (`buildSipaSweepOperation`).
  intentDepositSubsidy: [IntentDepositSubsidyAbi, DepositSubsidyAbi],
  migrationSourcePortal: [OxidePortalAbi, LegacyFrozenDepositRefundAbi],
  fpcFunderFeePool: [FPCFunderFeePoolAbi],
  entryPoint: [EntryPointAbi],
};

function abiSignatures(abis: Abi[]): string[] {
  return abis.flatMap(abi => abi.filter(item => item.type === 'function').map(item => toFunctionSignature(item)));
}

describe('RELAY_SPONSORED_FUNCTIONS', () => {
  it.each(RELAY_SPONSORED_FUNCTIONS.map(fn => [fn.target, fn.signature] as const))('%s has %s', (target, signature) => {
    expect(abiSignatures(ABIS[target])).toContain(signature);
  });

  it('sponsors every function of the exit adapter', () => {
    const sponsored = RELAY_SPONSORED_FUNCTIONS.filter(fn => fn.target === 'exitAdapter').map(fn => fn.signature);
    expect(sponsored.sort()).toEqual(abiSignatures([RelayWithdrawalAdapterAbi]).sort());
  });

  it('sponsors the selector that a relayed withdrawal requests', () => {
    const call = encodeRelayWithdrawal({
      adapter: '0x0000000000000000000000000000000000001111',
      portal: '0x0000000000000000000000000000000000002222',
      content: {
        executor: '0x0000000000000000000000000000000000003333',
        userPayloadHash: `0x${'11'.repeat(32)}`,
        amount: 1n,
        proverTip: 0n,
        randomness: 2n,
      },
      userPayload: `0x${'22'.repeat(128)}`,
      checkpointNumber: 3n,
      withdrawalId: `0x${'33'.repeat(32)}`,
      teeSignature: `0x${'44'.repeat(65)}`,
    });
    const withdraw4 = RELAY_SPONSORED_FUNCTIONS.find(fn => fn.signature.startsWith('withdraw4('))!;
    expect(call.selector).toBe(relaySponsoredSelector(withdraw4));
  });

  it('pays for a stablecoin payout swapped to USDT through withdraw4, not only a plain one', () => {
    const withdraw4 = RELAY_SPONSORED_FUNCTIONS.find(fn => fn.signature.startsWith('withdraw4('))!;
    expect(withdraw4.gasLimit).toBe(650_000n);
  });

  it('sponsors each function of a target once', () => {
    const keys = RELAY_SPONSORED_FUNCTIONS.map(fn => `${fn.target}:${relaySponsoredSelectorHex(fn)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('marks only the EntryPoint as open', () => {
    const open = RELAY_SPONSORED_FUNCTIONS.filter(fn => fn.open).map(fn => fn.target);
    expect(open).toEqual(['entryPoint']);
  });

  it('pays for the gas of the sweeps that the subsidy reimburses', () => {
    const deploy = getAbiItem({ abi: DepositSubsidyAbi, name: 'deployAndSweepForSubsidy' });
    const row = RELAY_SPONSORED_FUNCTIONS.find(
      fn => fn.target === 'depositSubsidy' && fn.signature === toFunctionSignature(deploy),
    )!;
    // The staging name-core lists 855k for a registration sweep; a USDT swap adds 136k and a deployment 60k.
    expect(row.gasLimit).toBeGreaterThanOrEqual(855_000n + 136_000n + 60_000n);
  });
});
