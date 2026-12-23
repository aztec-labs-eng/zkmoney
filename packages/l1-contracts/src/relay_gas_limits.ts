/**
 * The gas limit the wallet sets on each relay request, and the most a fee-paying contract lets a
 * request set per relay target. A limit is 1.2 times the smallest gas limit its flow succeeds with,
 * rounded up to 5,000. A cap is about 1.5 times its target's largest limit, rounded up to 50,000.
 * The values are those of solidity/test/relay/RelayGasLimits.sol, which the relay gas tests hold to
 * the contracts.
 */
export const RELAY_GAS_LIMITS = {
  // The deposit factory's `deployAndSweep`: the first sweep deploys the deposit address.
  DEPOSIT_SWEEP_DAI_FIRST: 325_000n,
  DEPOSIT_SWEEP_DAI_LATER: 250_000n,
  DEPOSIT_SWEEP_USDC_FIRST: 435_000n,
  DEPOSIT_SWEEP_USDC_LATER: 365_000n,
  DEPOSIT_SWEEP_USDT_FIRST: 530_000n,
  DEPOSIT_SWEEP_USDT_LATER: 460_000n,
  DEPOSIT_SWEEP_SUSDS_FIRST: 330_000n,
  DEPOSIT_SWEEP_SUSDS_LATER: 255_000n,
  DEPOSIT_SWEEP_STEAKUSDC_FIRST: 330_000n,
  DEPOSIT_SWEEP_STEAKUSDC_LATER: 260_000n,
  DEPOSIT_SWEEP_WETH_FIRST: 325_000n,
  DEPOSIT_SWEEP_WETH_LATER: 245_000n,
  DEPOSIT_SWEEP_ETH_FIRST: 355_000n,
  DEPOSIT_SWEEP_ETH_LATER: 280_000n,
  DEPOSIT_SWEEP_CAP: 800_000n,

  // The registration factory's `deployAndSweep`: one passkey, and two with the longest metadata.
  REGISTRATION_DAI: 1_050_000n,
  REGISTRATION_USDC: 1_165_000n,
  REGISTRATION_USDT: 1_260_000n,
  REGISTRATION_LONGEST_METADATA: 2_205_000n,
  REGISTRATION_CAP: 3_350_000n,

  // The add-passkey factory's `deployAndSweep`.
  ADD_PASSKEY_DAI: 1_155_000n,
  ADD_PASSKEY_USDC: 1_275_000n,
  ADD_PASSKEY_USDT: 1_370_000n,
  ADD_PASSKEY_CAP: 2_100_000n,

  // The EntryPoint's `handleOps`, with the one user operation that updates a record.
  RECORD_UPDATE_FIRST_WRITE: 690_000n,
  RECORD_UPDATE_OVERWRITE: 690_000n,
  RECORD_UPDATE_CAP: 1_050_000n,

  // `FPCFunderFeePool.depositAsFeeJuice()`.
  FPC_FUNDING: 175_000n,
  FPC_FUNDING_CAP: 300_000n,

  // `RelayFunderFeePool.depositAsRelayBalance()`.
  RELAY_FUNDING: 170_000n,
  RELAY_FUNDING_CAP: 300_000n,

  // `OxideWithdrawer.withdraw()`, by the payout the user's payload builds. A move into or out of
  // the steakUSDC vault walks the vault's market queues, so its gas moves when the vault's curator
  // changes them.
  WITHDRAWAL_DAI: 255_000n,
  WITHDRAWAL_USDC: 385_000n,
  WITHDRAWAL_USDT: 510_000n,
  WITHDRAWAL_DAI_WITH_GAS: 645_000n,
  WITHDRAWAL_USDC_WITH_GAS: 880_000n,
  WITHDRAWAL_USDT_WITH_GAS: 895_000n,
  WITHDRAWAL_ETH_FROM_DAI: 610_000n,
  WITHDRAWAL_ETH_FROM_WETH: 320_000n,
  WITHDRAWAL_SAVINGS_ENTRY: 840_000n,
  WITHDRAWAL_SAVINGS_EXIT: 830_000n,
  WITHDRAWAL_STEAKUSDC_ENTRY: 1_110_000n,
  WITHDRAWAL_STEAKUSDC_EXIT: 1_115_000n,
  WITHDRAWAL_SWAP_SUSDS_TO_STEAKUSDC: 1_495_000n,
  WITHDRAWAL_SWAP_STEAKUSDC_TO_SUSDS: 1_510_000n,
  WITHDRAWAL_BRIDGE_OUT_USDT: 605_000n,
  WITHDRAWAL_CAP: 2_300_000n,

  // The frozen portal's refunds, with the proof verifier's gas.
  MIGRATION_FROZEN_NOTES_ONE_NOTE: 2_825_000n,
  MIGRATION_FROZEN_NOTES_TEN_NOTES: 3_075_000n,
  MIGRATION_FROZEN_DEPOSIT: 2_700_000n,
  MIGRATION_UNPROCESSED_DEPOSIT: 2_765_000n,
  MIGRATION_CAP: 4_650_000n,

  // Multicall3's `aggregate3`, which sweeps the addresses of a factory without `deployAndSweep`.
  OLD_FACTORY_SWEEP_DAI_FIRST: 355_000n,
  OLD_FACTORY_SWEEP_DAI_LATER: 280_000n,
  OLD_FACTORY_SWEEP_USDC_FIRST: 470_000n,
  OLD_FACTORY_SWEEP_USDC_LATER: 395_000n,
  OLD_FACTORY_SWEEP_USDT_FIRST: 565_000n,
  OLD_FACTORY_SWEEP_USDT_LATER: 485_000n,
  OLD_FACTORY_SWEEP_SUSDS_FIRST: 360_000n,
  OLD_FACTORY_SWEEP_SUSDS_LATER: 285_000n,
  OLD_FACTORY_SWEEP_STEAKUSDC_FIRST: 365_000n,
  OLD_FACTORY_SWEEP_STEAKUSDC_LATER: 290_000n,
  OLD_FACTORY_SWEEP_WETH_FIRST: 355_000n,
  OLD_FACTORY_SWEEP_WETH_LATER: 275_000n,
  OLD_FACTORY_SWEEP_ETH_FIRST: 385_000n,
  OLD_FACTORY_SWEEP_ETH_LATER: 310_000n,
  OLD_FACTORY_SWEEP_CAP: 850_000n,
} as const
