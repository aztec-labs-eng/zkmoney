// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

/// The gas limit the wallet sets on each relay request, and the most a fee-paying contract lets a request set per
/// relay target. A limit is 1.2 times the smallest gas limit its flow succeeds with, rounded up to 5,000. A cap is
/// about 1.5 times its target's largest limit, rounded up to 50,000. The relay gas tests hold both to the contracts.
library RelayGasLimits {
  /// The deposit factory's `deployAndSweep`: the first sweep deploys the deposit address.
  uint64 internal constant DEPOSIT_SWEEP_DAI_FIRST = 325_000;
  uint64 internal constant DEPOSIT_SWEEP_DAI_LATER = 250_000;
  uint64 internal constant DEPOSIT_SWEEP_USDC_FIRST = 435_000;
  uint64 internal constant DEPOSIT_SWEEP_USDC_LATER = 365_000;
  uint64 internal constant DEPOSIT_SWEEP_USDT_FIRST = 530_000;
  uint64 internal constant DEPOSIT_SWEEP_USDT_LATER = 460_000;
  uint64 internal constant DEPOSIT_SWEEP_SUSDS_FIRST = 330_000;
  uint64 internal constant DEPOSIT_SWEEP_SUSDS_LATER = 255_000;
  uint64 internal constant DEPOSIT_SWEEP_STEAKUSDC_FIRST = 330_000;
  uint64 internal constant DEPOSIT_SWEEP_STEAKUSDC_LATER = 260_000;
  uint64 internal constant DEPOSIT_SWEEP_WETH_FIRST = 325_000;
  uint64 internal constant DEPOSIT_SWEEP_WETH_LATER = 245_000;
  uint64 internal constant DEPOSIT_SWEEP_ETH_FIRST = 355_000;
  uint64 internal constant DEPOSIT_SWEEP_ETH_LATER = 280_000;
  uint64 internal constant DEPOSIT_SWEEP_CAP = 800_000;

  /// The registration factory's `deployAndSweep`: one passkey, and two with the longest metadata.
  uint64 internal constant REGISTRATION_DAI = 1_050_000;
  uint64 internal constant REGISTRATION_USDC = 1_165_000;
  uint64 internal constant REGISTRATION_USDT = 1_260_000;
  uint64 internal constant REGISTRATION_LONGEST_METADATA = 2_205_000;
  uint64 internal constant REGISTRATION_CAP = 3_350_000;

  /// The add-passkey factory's `deployAndSweep`.
  uint64 internal constant ADD_PASSKEY_DAI = 1_155_000;
  uint64 internal constant ADD_PASSKEY_USDC = 1_275_000;
  uint64 internal constant ADD_PASSKEY_USDT = 1_370_000;
  uint64 internal constant ADD_PASSKEY_CAP = 2_100_000;

  /// The EntryPoint's `handleOps`, with the one user operation that updates a record.
  uint64 internal constant RECORD_UPDATE_FIRST_WRITE = 690_000;
  uint64 internal constant RECORD_UPDATE_OVERWRITE = 690_000;
  uint64 internal constant RECORD_UPDATE_CAP = 1_050_000;

  /// `FPCFunderFeePool.depositAsFeeJuice()`.
  uint64 internal constant FPC_FUNDING = 175_000;
  uint64 internal constant FPC_FUNDING_CAP = 300_000;

  /// `RelayFunderFeePool.depositAsRelayBalance()`.
  uint64 internal constant RELAY_FUNDING = 170_000;
  uint64 internal constant RELAY_FUNDING_CAP = 300_000;

  /// `OxideWithdrawer.withdraw()`, by the payout the user's payload builds. A move into or out of the steakUSDC
  /// vault walks the vault's market queues, so its gas moves when the vault's curator changes them.
  uint64 internal constant WITHDRAWAL_DAI = 255_000;
  uint64 internal constant WITHDRAWAL_USDC = 385_000;
  uint64 internal constant WITHDRAWAL_USDT = 510_000;
  uint64 internal constant WITHDRAWAL_DAI_WITH_GAS = 645_000;
  uint64 internal constant WITHDRAWAL_USDC_WITH_GAS = 880_000;
  uint64 internal constant WITHDRAWAL_USDT_WITH_GAS = 895_000;
  uint64 internal constant WITHDRAWAL_ETH_FROM_DAI = 610_000;
  uint64 internal constant WITHDRAWAL_ETH_FROM_WETH = 320_000;
  uint64 internal constant WITHDRAWAL_SAVINGS_ENTRY = 840_000;
  uint64 internal constant WITHDRAWAL_SAVINGS_EXIT = 830_000;
  uint64 internal constant WITHDRAWAL_STEAKUSDC_ENTRY = 1_110_000;
  uint64 internal constant WITHDRAWAL_STEAKUSDC_EXIT = 1_115_000;
  uint64 internal constant WITHDRAWAL_SWAP_SUSDS_TO_STEAKUSDC = 1_495_000;
  uint64 internal constant WITHDRAWAL_SWAP_STEAKUSDC_TO_SUSDS = 1_510_000;
  uint64 internal constant WITHDRAWAL_BRIDGE_OUT_USDT = 605_000;
  uint64 internal constant WITHDRAWAL_CAP = 2_300_000;

  /// The frozen portal's refunds, with the proof verifier's gas.
  uint64 internal constant MIGRATION_FROZEN_NOTES_ONE_NOTE = 2_825_000;
  uint64 internal constant MIGRATION_FROZEN_NOTES_TEN_NOTES = 3_075_000;
  uint64 internal constant MIGRATION_FROZEN_DEPOSIT = 2_700_000;
  uint64 internal constant MIGRATION_UNPROCESSED_DEPOSIT = 2_765_000;
  uint64 internal constant MIGRATION_CAP = 4_650_000;

  /// Multicall3's `aggregate3`, which sweeps the addresses of a factory without `deployAndSweep`.
  uint64 internal constant OLD_FACTORY_SWEEP_DAI_FIRST = 355_000;
  uint64 internal constant OLD_FACTORY_SWEEP_DAI_LATER = 280_000;
  uint64 internal constant OLD_FACTORY_SWEEP_USDC_FIRST = 470_000;
  uint64 internal constant OLD_FACTORY_SWEEP_USDC_LATER = 395_000;
  uint64 internal constant OLD_FACTORY_SWEEP_USDT_FIRST = 565_000;
  uint64 internal constant OLD_FACTORY_SWEEP_USDT_LATER = 485_000;
  uint64 internal constant OLD_FACTORY_SWEEP_SUSDS_FIRST = 360_000;
  uint64 internal constant OLD_FACTORY_SWEEP_SUSDS_LATER = 285_000;
  uint64 internal constant OLD_FACTORY_SWEEP_STEAKUSDC_FIRST = 365_000;
  uint64 internal constant OLD_FACTORY_SWEEP_STEAKUSDC_LATER = 290_000;
  uint64 internal constant OLD_FACTORY_SWEEP_WETH_FIRST = 355_000;
  uint64 internal constant OLD_FACTORY_SWEEP_WETH_LATER = 275_000;
  uint64 internal constant OLD_FACTORY_SWEEP_ETH_FIRST = 385_000;
  uint64 internal constant OLD_FACTORY_SWEEP_ETH_LATER = 310_000;
  uint64 internal constant OLD_FACTORY_SWEEP_CAP = 850_000;
}
