// zk.money's half of the portal factory: the periphery of each test portal (its executors), on top of oxide's bridge
// portal (`@oxide/end-to-end`).
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { PortalFactory as BridgePortalFactory } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';

import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { deployPlainWithdrawalExecutor } from '@obsidion/l1-contracts/deploy/deploy_plain_withdrawal_executor.js';
import { deployStablecoinWithdrawalExecutor } from '@obsidion/l1-contracts/deploy/deploy_stablecoin_withdrawal_executor.js';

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

  /** Oxide's `deployPortal`, then the portal's plain and stablecoin withdrawal executors and its OperationExecutor. */
  async deployPortal({
    withdrawalFee = { fee: 0n, beneficiary: EthAddress.ZERO },
    version,
    ...bridgeOptions
  }: Omit<BridgePortalOptions, 'version'> & {
    /** Oxide's `version`: a portal of this factory whose version the new portal joins. */
    version?: Portal;
    /** The fee that both withdrawal executors take from each withdrawal. Defaults to no fee. */
    withdrawalFee?: { fee: bigint; beneficiary: EthAddress };
  } = {}): Promise<Portal> {
    const bridge = await this.bridges.deployPortal({ ...bridgeOptions, version: version && bridgeOf(version) });
    const { l1Client } = this.rollupSetup.context.deployL1ContractsValues;
    const { portal, token } = bridge;
    const { fee, beneficiary } = withdrawalFee;

    const { executor: plainWithdrawalExecutorAddress } = await deployPlainWithdrawalExecutor(
      l1Client,
      portal.address,
      fee,
      beneficiary,
      EthAddress.fromString(l1Client.account.address),
      this.rollupSetup.priceFeed,
    );
    const stablecoinWithdrawalExecutorAddress = await deployStablecoinWithdrawalExecutor(
      l1Client,
      portal.address,
      fee,
      beneficiary,
      this.rollupSetup.priceFeed,
    );
    const operationExecutorAddress = await deployOperationExecutor(l1Client);

    const portalInstance = withPeriphery(bridge, this.rollupSetup, {
      plainWithdrawalExecutor: { address: plainWithdrawalExecutorAddress, fee },
      stablecoinWithdrawalExecutor: {
        address: stablecoinWithdrawalExecutorAddress,
        fee,
        asset: EthAddress.fromString(token.address),
      },
      operationExecutorAddress,
    });
    this._portals.push(portalInstance);
    return portalInstance;
  }
}
