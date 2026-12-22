import { address, bytes32, record, requireValue, run, stringField } from '../lib/commands.js';
import { l1Rpc } from '../lib/l2.js';
import { etherplanMixer } from '../lib/unit_id.js';
import { type Store, readCurrent } from '../lib/unit_record.js';
import { bridgeUnit } from './bridge_receipt.js';
import type { OxideBridge } from './bridges_file.js';
import { type BridgeGadgets, readBridgeGadgets } from './bridge_gadgets_seed.js';
import { type BridgeClaimFpc, findClaimFpcSeed } from './claim_fpc_seed.js';
import { deriveClaimFpcAddress } from './derive_claim_fpc_address.js';
import {
  type BridgeWithdrawalExecutorInputs,
  computeWithdrawalExecutorPins,
  fpcFunderAddress,
  resolveWithdrawalExecutorInputs,
} from './withdrawal_executor_pins.js';

export type RootCommon = {
  chainId: number;
  registryAddress: string;
  registryCodeHash: string;
  rollupVersion: string;
  rollup: string;
  portalOwner: string;
};

export type SubsidyPricing = { startPriceWei: string; maxSubsidy: string };

export function withdrawalSubsidyPricing(gadgets: BridgeGadgets): {
  withdrawalFlowPricing: SubsidyPricing[];
  stablecoinWithdrawalPricing: SubsidyPricing;
} {
  const { pricing } = gadgets;
  const priced = (startPriceWei: string, maxSubsidy: string): SubsidyPricing =>
    gadgets.withdrawalSubsidyEnabled ? { startPriceWei, maxSubsidy } : { startPriceWei: '0', maxSubsidy: '0' };
  const withdrawal = priced(pricing.withdrawalSubsidyStartPriceWei, pricing.maxSubsidyPerWithdrawal);
  const refund = priced(pricing.refundSubsidyStartPriceWei, pricing.maxSubsidyPerRefund);
  return {
    withdrawalFlowPricing: [withdrawal, refund, refund, refund],
    stablecoinWithdrawalPricing: priced(
      pricing.stablecoinWithdrawalSubsidyStartPriceWei,
      pricing.maxSubsidyPerStablecoinWithdrawal,
    ),
  };
}

export async function bridgeInputs(
  environment: string,
  id: string,
  common: RootCommon,
  oxide: OxideBridge,
  store: Store,
  feesJar: string,
  gadgets: BridgeGadgets = readBridgeGadgets(environment, id),
  claimFpc: BridgeClaimFpc | null = findClaimFpcSeed(environment, id),
) {
  const portal = stringField(oxide.portal, `${id} Portal`, address);
  const portalCodeHash = stringField(oxide.portalCodeHash, `${id} Portal code hash`, bytes32);
  const pricing = withdrawalSubsidyPricing(gadgets);
  const current = readCurrent(store, bridgeUnit, id);
  if (current) {
    requireValue(current.record.portal.toLowerCase() === portal.toLowerCase(), `Portal is fixed for bridge ${id}`);
    requireValue(
      current.record.token.toLowerCase() === oxide.l2Token.toLowerCase(),
      `L2 token is fixed for bridge ${id}`,
    );
    requireValue(
      current.record.rollup.toLowerCase() === common.rollup.toLowerCase(),
      `Rollup is fixed for bridge ${id}`,
    );
  }
  const mixer = etherplanMixer(environment, 'bridge', id);
  const fpcBeneficiary = claimFpc ? await deriveClaimFpcAddress(claimFpc) : null;
  const assetDecimals = Number(
    run('cast', ['call', oxide.underlying, 'decimals()(uint8)', '--rpc-url', l1Rpc()]).stdout.trim().split(' ')[0],
  );
  const withdrawalExecutor: BridgeWithdrawalExecutorInputs = {
    mixer,
    portal,
    owner: common.portalOwner,
    priceFeed: gadgets.withdrawalPriceFeedAddress,
    asset: oxide.underlying,
    assetDecimals,
    fee: gadgets.withdrawalFee,
  };
  const funder = fpcBeneficiary && {
    chainId: common.chainId,
    registry: common.registryAddress,
    rollupVersion: common.rollupVersion,
    l2Beneficiary: fpcBeneficiary,
  };
  const fpcFunder = funder && fpcFunderAddress(withdrawalExecutor, funder);
  const pins = computeWithdrawalExecutorPins(resolveWithdrawalExecutorInputs(withdrawalExecutor, feesJar));
  return {
    id,
    oxide,
    gadgets,
    fpcFunder,
    variables: bridgeVariables(environment, id, oxide, gadgets, {
      portal,
      portalCodeHash,
      fpcBeneficiary,
      withdrawalExecutorCodeHash: pins.executorCodeHash,
      withdrawalSubsidyCodeHash: pins.subsidyCodeHash,
    }),
    evidence: {
      id,
      previous: current?.ref ?? null,
      oxide,
      gadgets,
      claimFpc,
      withdrawalExecutor,
      fpcFunder: funder,
      withdrawalFeeBeneficiary: feesJar,
      pins,
      ...pricing,
    },
  };
}

export function bridgeVariables(
  environment: string,
  id: string,
  oxide: OxideBridge,
  gadgets: BridgeGadgets,
  computed: {
    portal: string;
    portalCodeHash: string;
    fpcBeneficiary: string | null;
    withdrawalExecutorCodeHash: string;
    withdrawalSubsidyCodeHash: string;
  },
) {
  const pricing = withdrawalSubsidyPricing(gadgets);
  return {
    mixer: etherplanMixer(environment, 'bridge', id),
    underlyingAddress: oxide.underlying,
    underlyingCodeHash: oxide.underlyingCodeHash,
    withdrawalPriceFeedAddress: gadgets.withdrawalPriceFeedAddress,
    withdrawalPriceFeedCodeHash: gadgets.withdrawalPriceFeedCodeHash,
    portal: computed.portal,
    portalCodeHash: computed.portalCodeHash,
    plainWithdrawalExecutorFee: gadgets.withdrawalFee,
    fpcBeneficiary: computed.fpcBeneficiary,
    fpcInputToken: null as string | null,
    flowPricing: Object.fromEntries(
      pricing.withdrawalFlowPricing.map((value, index) => [
        `flow${index}`,
        { pricing: [value.startPriceWei, value.maxSubsidy], previous: ['0', '0'] },
      ]),
    ),
    stablecoinPricing: [
      pricing.stablecoinWithdrawalPricing.startPriceWei,
      pricing.stablecoinWithdrawalPricing.maxSubsidy,
    ],
    previousStablecoinPricing: ['0', '0'],
    withdrawalExecutorCodeHash: computed.withdrawalExecutorCodeHash,
    withdrawalSubsidyCodeHash: computed.withdrawalSubsidyCodeHash,
  };
}

export function portalBindings(bridges: Record<string, OxideBridge>) {
  return Object.fromEntries(
    Object.entries(bridges).map(([key, bridge]) => [
      key,
      record({ portal: bridge.portal, portalCodeHash: bridge.portalCodeHash, l2Token: bridge.l2Token }, key),
    ]),
  );
}
