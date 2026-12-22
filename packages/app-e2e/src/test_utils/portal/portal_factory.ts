// zk.money's half of the portal factory: the periphery of each test portal (its executors), on top of oxide's bridge
// portal (`@oxide/end-to-end`).
import { deployL1Contract } from '@aztec-labs/ethereum/deploy-l1-contract';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { PortalFactory as BridgePortalFactory } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';

import { MultiStepExecutorAbi, MultiStepExecutorBytecode } from '@obsidion/l1-contracts/artifacts.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';

import type { AppRollupRoot } from '../rollup/rollup_setup.js';
import { type Portal, bridgeOf, withPeriphery } from './portal.js';

type BridgePortalOptions = NonNullable<Parameters<BridgePortalFactory['deployPortal']>[0]>;

/** Deploys oxide's bridge portal, then the periphery that zk.money adds to it. */
export class PortalFactory {
  private readonly bridges: BridgePortalFactory;
  private readonly _portals: Portal[] = [];

  constructor(
    public readonly rollupSetup: AppRollupRoot,
    defaultPortalOpts?: ConstructorParameters<typeof BridgePortalFactory>[1],
  ) {
    this.bridges = new BridgePortalFactory(rollupSetup, defaultPortalOpts);
  }

  /** Every portal `deployPortal` has produced so far, in deployment order. */
  get portals(): readonly Portal[] {
    return this._portals;
  }

  /** Oxide's `deployPortal`, then the portal's MultiStepExecutor and its OperationExecutor. */
  async deployPortal({
    withdrawalFee = { fee: 0n, beneficiary: EthAddress.ZERO },
    version,
    ...bridgeOptions
  }: Omit<BridgePortalOptions, 'version'> & {
    /** Oxide's `version`: a portal of this factory whose version the new portal joins. */
    version?: Portal;
    /** What each withdrawal pays the fee pool. Defaults to no fee. */
    withdrawalFee?: { fee: bigint; beneficiary: EthAddress };
  } = {}): Promise<Portal> {
    const bridge = await this.bridges.deployPortal({ ...bridgeOptions, version: version && bridgeOf(version) });
    const { l1Client } = this.rollupSetup.context.deployL1ContractsValues;

    const { address: multiStepExecutor } = await deployL1Contract(
      l1Client,
      MultiStepExecutorAbi,
      MultiStepExecutorBytecode,
      [],
    );
    const operationExecutorAddress = await deployOperationExecutor(l1Client);

    const portalInstance = withPeriphery(bridge, this.rollupSetup, {
      multiStepExecutor,
      feePoolCut: { amount: withdrawalFee.fee, beneficiary: withdrawalFee.beneficiary },
      operationExecutorAddress,
    });
    this._portals.push(portalInstance);
    return portalInstance;
  }
}
