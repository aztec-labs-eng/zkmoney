"""zk.money's subsidy registry: the subsidies under src, the forge evidence that each one needs, and the rules that
zk.money's subsidy check adds to Oxide's registry (vendor/oxide/l1-contracts/subsidy-check/registry.py), which defines a
subsidy and the evidence that every one needs. The check fails, as well as for Oxide's reasons, when:

- a tested subsidy does not name the farm-safety property (`FARM_SAFETY`): one fuzz test over each caller shape and
  one fixed test of each shape, from test/subsidy-check/subsidies/SubsidyFarmSafety.sol. A subsidy in
  `NO_FARM_SAFETY` has a reason instead;
- a tested subsidy names no fork pin of a gas row in gas.json (`GAS_ROW_PINS`). A subsidy in `NO_GAS_ROWS` has a reason
  with its Linear issue instead, and names no pin.

Each deposit gas row's fork pin is evidence of DepositSubsidy, so each pin must pass. So is the ceiling bound of each
deposit gas row. So is the corner test of each mainnet deposit flow (gen.py): a live flow's corner test, and a known
gap's shortfall test with its issue. So is each flow's settlement on the fork and its farming test, with their known
gaps (flows.SETTLEMENT_GAP_FLOWS and flows.FARMING_GAP_FLOWS). The withdrawal gas rows and flows are evidence of
StablecoinWithdrawalSubsidy in the same way.

Run: python3 -I subsidies.py <forge test --json results> [--inventory <forge test --list --json output>]
"""

import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
L1 = HERE.parent
sys.path.insert(0, str(L1.parents[2] / "vendor" / "oxide" / "l1-contracts" / "subsidy-check"))
sys.path.insert(0, str(HERE))

import flows  # noqa: E402
import gas_rows  # noqa: E402
import gen  # noqa: E402
import registry  # noqa: E402
from registry import Exempt, Gap, Tested  # noqa: E402

# The subsidy tests outside test/subsidy-check, each with the reason it is there.
MIGRATION_OUTSIDE = (
    "MigrationSubsidy pays a profit to the relayer on purpose, so its tests are different. OX-2438 moves them into the "
    "check."
)
PLAIN_WITHDRAWAL_OUTSIDE = "PlainWithdrawalSubsidy is exempt: OX-2456 removes it and these tests."
V5_PORTAL_COPY = "The frozen v5 portal's copy of the prover subsidy interface that it calls. It holds no test."
ALLOWED_OUTSIDE = {
    "test/periphery/migration/MigrationSubsidy.t.sol": MIGRATION_OUTSIDE,
    "test/periphery/migration/MigrationSubsidy.farmSafety.t.sol": MIGRATION_OUTSIDE,
    "test/periphery/migration/MigrationSubsidy.relayedExit.t.sol": MIGRATION_OUTSIDE,
    "test/periphery/PlainWithdrawalSubsidy.t.sol": PLAIN_WITHDRAWAL_OUTSIDE,
    "test/periphery/PlainWithdrawalSubsidy.modeledTxGas.t.sol": PLAIN_WITHDRAWAL_OUTSIDE,
    "test/periphery/PlainWithdrawalSubsidy.relayedExit.t.sol": PLAIN_WITHDRAWAL_OUTSIDE,
    "test/periphery/migration/v5/IV5ProverSubsidy.sol": V5_PORTAL_COPY,
}
FORGE_MATCH = registry.forge_match(ALLOWED_OUTSIDE)


def suite(path: str, contract: str, *functions: str) -> tuple[str, ...]:
    return tuple(f"{path}:{contract}.{function}" for function in functions)


DEPOSIT_QUOTE = "test/subsidy-check/subsidies/DepositSubsidy.quote.t.sol"
DEPOSIT_METER = "test/subsidy-check/subsidies/DepositSubsidy.meter.t.sol"
DEPOSIT_PAYMENT = "test/subsidy-check/subsidies/DepositSubsidy.payment.t.sol"
DEPOSIT_FARM_SAFETY = "test/subsidy-check/subsidies/DepositSubsidy.farmSafety.t.sol"
DEPOSIT_ADMIN = "test/subsidy-check/subsidies/DepositSubsidy.admin.t.sol"
DEPOSIT_RELAYS = "test/subsidy-check/subsidies/DepositSubsidy.executorPath.t.sol"
DEPOSIT_DEPLOY_ENTRY = "test/subsidy-check/subsidies/DepositSubsidy.deployAndSweep.t.sol"
DEPOSIT_FACTORIES = "test/subsidy-check/subsidies/DepositSubsidy.factoryPricing.t.sol"
DEPOSIT_MINIMUM_CREDIT = "test/subsidy-check/subsidies/DepositSubsidy.minCreditedAmount.t.sol"
DEPOSIT_CEILINGS = "test/subsidy-check/subsidies/DepositSubsidy.sweepGas.t.sol"
MIGRATION_QUOTE = "test/subsidy-check/subsidies/MigrationSubsidy.quote.t.sol"
MIGRATION_FARM_SAFETY = "test/periphery/migration/MigrationSubsidy.farmSafety.t.sol"
WITHDRAWAL_QUOTE = "test/subsidy-check/subsidies/StablecoinWithdrawalSubsidy.quote.t.sol"
WITHDRAWAL_METER = "test/subsidy-check/subsidies/StablecoinWithdrawalSubsidy.meter.t.sol"
WITHDRAWAL_ADMIN = "test/subsidy-check/subsidies/StablecoinWithdrawalSubsidy.admin.t.sol"
WITHDRAWAL_RELAYS = "test/subsidy-check/subsidies/StablecoinWithdrawalSubsidy.relays.t.sol"
WITHDRAWAL_FARM_SAFETY = "test/subsidy-check/subsidies/StablecoinWithdrawalSubsidy.farmSafety.t.sol"
WITHDRAWAL_ROUTES_FORK = "test/subsidy-check/fork/StablecoinWithdrawalSubsidy.routes.fork.t.sol"


# The farm-safety property (README.md#farm-safety). Each tested subsidy names both tests, which its test contract inherits
# from SubsidyFarmSafety, except a subsidy in NO_FARM_SAFETY.
FARM_SAFETY = (
    "testFuzz_GivenAnyCaller_ThenOnlyARelayerTransactionDrawsFromThePot",
    "test_GivenEachCaller_ThenOnlyARelayerTransactionDrawsFromThePot",
)
# The exact payment: with a cap below the quote, a relayer transaction draws exactly the cap. Each test contract that
# inherits SubsidyFarmSafety has it.
EXACT_PAYMENT = "testFuzz_GivenACapBelowTheQuote_ThenARelayerTransactionDrawsExactlyTheCap"
NO_FARM_SAFETY = {
    "MigrationSubsidy": "It pays a profit to the relayer on purpose, so a relayer gains from its own migration. Its "
    "eligibility tests are in MigrationSubsidy.farmSafety.t.sol until OX-2438 gives it the property.",
}
NO_PRICE_FEED_TESTS = {
    "MigrationSubsidy": "Its price-feed tests are in test/periphery/migration/MigrationSubsidy.t.sol, outside the "
    "check. OX-2438 moves them into the check.",
}


def gas_row_pins(path: str, suite_name: str, rows: dict[str, dict]) -> tuple[str, ...]:
    """The fork pin of each gas row."""
    return tuple(f"{path}:{suite_name}.{gas_rows.pin_test(row)}" for row in sorted(rows))


def flow_corner_tests(found: list, corners: pathlib.Path, suite_name: str) -> tuple[tuple[str, ...], tuple[Gap, ...]]:
    """The corner tests of each mainnet flow that must be live, and a gap for each one that is a known gap."""
    suite_id = f"{corners.relative_to(L1)}:{suite_name}"
    tests, gaps = [], []
    for f in found:
        issue = flows.GAP_FLOWS.get(f.id)
        if issue is None:
            tests.append(f"{suite_id}.{gen.corner_test(f)}")
        else:
            gaps.append(Gap(issue, f"{suite_id}.{gen.corner_test(f)}"))
    return tuple(tests), tuple(gaps)


def flow_settlement_tests(
    found: list, settlements: pathlib.Path, suite_name: str
) -> tuple[tuple[str, ...], tuple[Gap, ...]]:
    """The settlement and farming tests of each mainnet flow, and a gap for each known settlement or farming gap."""
    suite_id = f"{settlements.relative_to(L1)}:{suite_name}"
    tests, gaps = [], []
    for f in found:
        for gap_flows, test in ((flows.SETTLEMENT_GAP_FLOWS, gen.settlement_test(f)),
                                (flows.FARMING_GAP_FLOWS, gen.farming_test(f))):  # fmt: skip
            issue = gap_flows.get(f.id)
            if issue is None:
                tests.append(f"{suite_id}.{test}")
            else:
                gaps.append(Gap(issue, f"{suite_id}.{test}"))
    return tuple(tests), tuple(gaps)


DEPOSIT_FLOWS = flows.flows()[0]
WITHDRAWAL_FLOWS = flows.withdrawal_flows()[0]
DEPOSIT_GAS_ROW_PINS = gas_row_pins(gas_rows.PINS, gas_rows.PIN_SUITE, gas_rows.deposit_rows())
WITHDRAWAL_GAS_ROW_PINS = gas_row_pins(
    gas_rows.WITHDRAWAL_PINS, gas_rows.WITHDRAWAL_PIN_SUITE, gas_rows.withdrawal_rows()
)
# The fork pin of each gas row (README.md#gas-rows). Each tested subsidy names the pin of at least one row, except a
# subsidy in NO_GAS_ROWS.
GAS_ROW_PINS = frozenset((*DEPOSIT_GAS_ROW_PINS, *WITHDRAWAL_GAS_ROW_PINS))
NO_GAS_ROWS = {
    "MigrationSubsidy": "It meters each migration flow up to a gas ceiling (migrationGasCeiling), and no gas row "
    "measures the ceilings on the fork. OX-2446 gives the migration flows gas rows, corner tests and settlements.",
}
LIVE_FLOW_TESTS, GAP_FLOW_TESTS = flow_corner_tests(DEPOSIT_FLOWS, gen.CORNERS, gen.CORNER_SUITE)
DEPOSIT_CEILING_TESTS = tuple(
    f"{gas_rows.PINS}:{gas_rows.PIN_SUITE}.{gas_rows.ceiling_test(row)}"
    for row in sorted(gas_rows.ceiling_rows())
    if row not in gas_rows.CEILING_GAP_ROWS
)
DEPOSIT_CEILING_GAP_TESTS = tuple(
    Gap(issue, f"{gas_rows.PINS}:{gas_rows.PIN_SUITE}.{gas_rows.ceiling_test(row)}")
    for row, issue in sorted(gas_rows.CEILING_GAP_ROWS.items())
)
SETTLEMENT_TESTS, SETTLEMENT_GAP_TESTS = flow_settlement_tests(DEPOSIT_FLOWS, gen.SETTLEMENTS, gen.SETTLEMENT_SUITE)
LIVE_WITHDRAWAL_FLOW_TESTS, GAP_WITHDRAWAL_FLOW_TESTS = flow_corner_tests(
    WITHDRAWAL_FLOWS, gen.WITHDRAWAL_CORNERS, gen.WITHDRAWAL_CORNER_SUITE
)
WITHDRAWAL_SETTLEMENT_TESTS, WITHDRAWAL_SETTLEMENT_GAP_TESTS = flow_settlement_tests(
    WITHDRAWAL_FLOWS, gen.WITHDRAWAL_SETTLEMENTS, gen.WITHDRAWAL_SETTLEMENT_SUITE
)
SETTLEMENT_STATES = "test/subsidy-check/fork/DepositSubsidy.settlementStates.fork.t.sol"

SUBSIDIES = {
    "DepositSubsidy": Tested(
        tests=(
            *suite(
                DEPOSIT_QUOTE,
                "DepositSubsidyQuoteTest",
                "testFuzz_GivenAnyInput_ThenTheSubsidyIsAtMostThePricedGasCostTheCapAndThePot",
                "test_GivenARelayerTransaction_ThenTheNoFarmingBoundIsReachedWithAPositivePayment",
                "testFuzz_GivenTheEnvelope_ThenTheFeeAndTheSubsidyPayTheRequiredPayout",
                "testFuzz_GivenNoMargin_ThenThePayoutIsShortByAtMostOneTokenWei",
                "test_GivenTheSmallestProfitWithoutTheMargin_ThenThePayoutIsShortByOneTokenWei",
                "testFuzz_GivenTheSmallestProfitThatPays_ThenThePayoutLandsExactlyOnTheRequiredPayout",
                "test_GivenAResidueThatLeavesSlack_ThenThePayoutIsOneAboveTheRequiredPayout",
                "test_GivenAResidueThatLeavesNoSlack_ThenThePayoutIsTheRequiredPayout",
                "testFuzz_GivenALiveCorner_ThenEveryLowerPriceAndEverySmallerTransactionIsLive",
                "test_GivenTheFeeAtTheProfit_ThenTheSubsidyIsTheGasCost",
                "test_GivenAFeeBelowTheProfit_ThenTheFeeCapsTheProfit",
                "test_GivenAFeeAboveTheProfit_ThenTheSurplusComesOffTheGasCost",
                "test_GivenATargetPayoutAtTheFee_ThenTheSubsidyIsZero",
                "test_GivenTheCapBinds_ThenTheSubsidyIsTheCap",
                "test_GivenThePotHoldsTheQuote_ThenItPaysTheQuote",
                "test_GivenAFractionalGasCost_ThenItIsRoundedDown",
                "test_GivenATipBelowTheCap_ThenTheWholeGasPriceIsPriced",
                "test_GivenATipAtTheCap_ThenTheWholeGasPriceIsPriced",
                "test_GivenATipAboveTheCap_ThenTheGasPriceIsPricedAtTheBaseFeePlusTheCap",
                "test_GivenNoPricedGas_ThenTheSubsidyIsZero",
                "testFuzz_GivenAnyInputIncludingALargeTargetPayout_ThenTheSubsidyIsExactlyTheFeeOffsetQuote",
                "test_GivenATargetPayoutAbove2To128_ThenTheSubsidyIsTheCap",
                "testFuzz_GivenATokenWithAnyDecimals_ThenTheTokenWeiPerEthScalesWithItsDecimals",
                "test_GivenASixDecimalToken_ThenTheQuotePaysTheGasInTheUnitsOfTheToken",
                "testFuzz_GivenAnyFeedRound_ThenThePriceIsReadOnlyWhileItIsFreshAndNotNegative",
                "test_GivenAFeedAtTheMaxAge_ThenTheQuoteIsPriced",
                "test_GivenAFeedOneSecondPastTheMaxAge_ThenTheQuoteIsZero",
                "test_GivenAFeedDatedOneSecondAhead_ThenTheQuoteIsZero",
                "test_GivenAZeroFeedAnswer_ThenTheQuoteIsZero",
                "test_GivenANegativeFeedAnswer_ThenTheQuoteIsZero",
            ),
            *suite(
                DEPOSIT_METER,
                "DepositSubsidyMeterTest",
                "testFuzz_GivenAnUnclippedRelay_ThenThePricedGasIsTheGrossGasLessTheProtocolRefunds",
                "test_GivenARefundAboveAFifthOfTheGross_ThenAFifthOfTheGrossIsSubtracted",
                "test_GivenARefundAtAFifthOfTheGross_ThenTheRefundIsSubtractedWhole",
                "testFuzz_GivenSoundGasBounds_ThenThePricedGasIsAtMostTheChargedGas",
                "testFuzz_GivenAnUnpricedRefund_ThenTheOverpricingIsAtMostThatRefund",
                "test_GivenAnUnpricedRefund_ThenThePricedGasIsAboveTheChargedGas",
                "testFuzz_GivenACeiling_ThenThePricedGasIsAtMostTheCeilingPlusTheFreshBalanceGas",
                "testFuzz_GivenACeilingOfZero_ThenEveryTokenGetsAZeroCeiling",
                "testFuzz_GivenATokenThatItDoesNotRoute_ThenTheCeilingIsZero",
                "testFuzz_GivenARelayerTransaction_ThenTheMeterKeepsTheExecutorContext",
                "test_GivenARoutedToken_ThenTheCeilingAddsItsAllowances",
                "testFuzz_GivenACeilingForEachFactory_ThenEachFactoryGetsItsOwn",
                "testFuzz_GivenAnyCalldata_ThenTheMeterPricesItAtTheEvmCost",
                "test_GivenEachLengthOfAPartialWord_ThenTheMeterPricesTheCalldataAtTheEvmCost",
                "test_GivenZeroPaddedCalldata_ThenTheMeterPricesEachZeroByteAtTheEvmCost",
            ),
            *suite(
                DEPOSIT_FARM_SAFETY,
                "DepositSubsidyFarmSafetyTest",
                *FARM_SAFETY,
                EXACT_PAYMENT,
                "test_GivenACreditAtTheMinimum_ThenTheRelayIsPaidAsWithNoMinimumAndOneTokenWeiBelowIsNot",
            ),
            *suite(
                DEPOSIT_ADMIN,
                "DepositSubsidyAdminTest",
                "test_GivenConstructed_ThenImmutablesDerivedFromGateway",
                "test_GivenConstructed_ThenPriceFeedStored",
                "test_GivenConstructed_ThenOwnerIsConstructorArg",
                "test_GivenZeroOwner_WhenConstructed_ThenReverts",
                "test_GivenCodelessFeed_WhenConstructed_ThenReverts",
                "test_GivenFeedWithout8Decimals_WhenConstructed_ThenReverts",
                "test_GivenInitialCeilings_WhenConstructed_ThenEachFactoryHasItsCeiling",
                "test_GivenOwner_WhenSetDepositConfig_ThenStoresAndAnnounces",
                "test_GivenNonOwner_WhenSetDepositConfig_ThenReverts",
                "test_GivenOwner_WhenSetSweepGasCeiling_ThenStoresAndEmits",
                "test_GivenNonOwner_WhenSetSweepGasCeiling_ThenReverts",
                "test_GivenOwner_WhenDefundCalled_ThenTransfersFullBalanceToOwner",
                "test_GivenNonOwner_WhenDefundCalled_ThenReverts",
            ),
            *suite(
                DEPOSIT_RELAYS,
                "DepositSubsidyExecutorPathTest",
                "test_GivenZeroPaddedProofs_ThenThePaddingIsPricedAtWhatItCosts",
            ),
            *suite(
                DEPOSIT_DEPLOY_ENTRY,
                "DepositSubsidyDeployAndSweepTest",
                "test_GivenACeilingBoundSIPAAlreadyDeployed_WhenDeployAndSweep_ThenItGetsNoDeployAllowance",
                "test_GivenAnUnknownToken_WhenDeployAndSweepDeploys_ThenNothingIsPriced",
            ),
            *suite(
                DEPOSIT_FACTORIES,
                "DepositSubsidyFactoryPricingTest",
                "test_GivenAnAnswerThatWouldOverflowTheQuote_ThenTheSweepStillLands",
                "test_GivenAnAddPasskeyCeilingOfZero_ThenAnAddPasskeySweepDrawsNothingWhileADepositSweepIsPaid",
            ),
            *suite(
                DEPOSIT_MINIMUM_CREDIT,
                "DepositSubsidyMinCreditedAmountUsdcTest",
                "test_GivenAUsdcCreditBelowTheMinimum_ThenTheSweepLandsWithoutASubsidy",
                "test_GivenAUsdcCreditAtTheMinimum_ThenItIsPaid",
            ),
            *suite(
                DEPOSIT_CEILINGS,
                "DepositSubsidySweepGasTest",
                "test_GivenAWarmResweepThroughTheDeployEntry_ThenItDrawsNoDeployAllowance",
                "test_GivenTheCheapestRegistration_ThenTheMeterBindsRatherThanTheCeiling",
            ),
            *suite(
                DEPOSIT_PAYMENT,
                "DepositSubsidyPaymentTest",
                "test_GivenARelayerTransactionWhoseFeePaysTheTarget_ThenTheSubsidySendsNoTransfer",
                "test_GivenAFactoryWithACeilingOfZero_WhenAFirstSweepIsRelayed_ThenTheSubsidyPaysNothing",
                "test_GivenAFactoryWithACeiling_WhenAFirstSweepIsRelayed_ThenTheSubsidyPays",
            ),
            *DEPOSIT_GAS_ROW_PINS,
            *DEPOSIT_CEILING_TESTS,
            *LIVE_FLOW_TESTS,
            *SETTLEMENT_TESTS,
            *suite(
                SETTLEMENT_STATES,
                "DepositSubsidySettlementStatesForkTest",
                "test_GivenACreditBelowTheMinimum_ThenTheSubsidyPaysNothingAndTheRelayerDefers",
                "test_GivenAFactoryWithACeilingOfZero_ThenTheSubsidyPaysNothingAndTheRelayerDefers",
                "test_GivenACapOneTokenWeiBelowTheRelayersCost_ThenTheRelayerDefers",
                "test_GivenACapAtTheRelayersCost_ThenTheRelayerSendsAndTheExecutorAccepts",
                "test_GivenAnEmptyPot_ThenTheRelayerDefersUntilThePotIsFunded",
                "test_GivenAPartlyFundedPot_ThenTheSubsidyIsThePot",
                "test_GivenTheSusdsResweepWhereItsSubsidyTurnsOff_ThenTheFeeAlonePaysWithNoTransfer",
                "test_GivenADustyExecutor_ThenARelayerThatHoldsTheTokenGainsNothing",
                "test_GivenASIPAThatHoldsDai_ThenItsUsdcSweepIsPricedBelowItsGasAndGainsNothing",
            ),
        ),
        gaps=(
            *DEPOSIT_CEILING_GAP_TESTS,
            *GAP_FLOW_TESTS,
            *SETTLEMENT_GAP_TESTS,
        ),
    ),
    "MigrationSubsidy": Tested(
        tests=(
            *suite(
                MIGRATION_QUOTE,
                "MigrationSubsidyQuoteTest",
                "testFuzz_GivenAnyInput_ThenTheSubsidyIsAtMostTheGasCostPlusTheProfitTheCapAndThePot",
                "testFuzz_GivenTheEnvelope_ThenTheSubsidyPaysTheRequiredPayout",
                "testFuzz_GivenALiveCorner_ThenEveryLowerPriceAndEverySmallerTransactionIsLive",
                "test_GivenNoPricedGasOrNoTokenPrice_ThenTheSubsidyIsZero",
                "test_GivenAZeroGasPrice_ThenTheSubsidyIsTheProfit",
                "test_GivenAProfit_ThenTheSubsidyIsTheGasCostPlusTheProfit",
                "test_GivenTheCapOrThePotBinds_ThenTheSubsidyIsClamped",
                "test_GivenAFractionalGasCost_ThenItIsRoundedDown",
                "test_GivenATipAboveTheCap_ThenTheGasPriceIsCappedAtTheBaseFeePlusTheCap",
                "testFuzz_GivenAnyInputIncludingALargePayout_ThenTheSubsidyIsExactlyTheGasCostPlusTheProfit",
                "testFuzz_GivenATokenWithAnyDecimals_ThenTheTokenWeiPerEthScalesWithItsDecimals",
                "test_GivenASixDecimalToken_ThenTheQuotePaysTheGasInTheUnitsOfTheToken",
            ),
            *suite(
                MIGRATION_FARM_SAFETY,
                "MigrationSubsidyFarmSafetyTest",
                "test_GivenARelayerTransaction_ThenTheMigrationIsPaid",
                "test_GivenAnUnfrozenSource_WhenAWithdrawalIsRelayed_ThenTheMigrationLandsAndThePotIsUntouched",
                "test_GivenADirectCallToThePortal_ThenTheMigrationLandsAndThePotIsUntouched",
                "test_GivenAContractCaller_ThenTheMigrationLandsAndThePotIsUntouched",
                "test_GivenAnotherPayoutToken_ThenTheMigrationLandsAndThePotIsUntouched",
                "test_GivenAMigratedAmountUnderTheFloor_ThenTheMigrationLandsAndThePotIsUntouched",
                "test_GivenAMigratedAmountAtTheFloor_ThenTheMigrationIsPaid",
            ),
        ),
    ),
    "StablecoinWithdrawalSubsidy": Tested(
        tests=(
            *suite(
                WITHDRAWAL_QUOTE,
                "StablecoinWithdrawalSubsidyQuoteTest",
                "testFuzz_GivenAnyInput_ThenTheSubsidyIsAtMostTheGasAboveTheStartPriceTheCapAndThePot",
                "test_GivenAPriceAboveTheStartPrice_ThenTheNoFarmingBoundIsReachedWithAPositivePayment",
                "testFuzz_GivenTheEnvelope_ThenTheTipAndTheSubsidyPayTheRequiredPayout",
                "test_GivenAZeroTipAndAZeroStartPrice_ThenThePayoutLandsExactlyOnTheRequiredPayout",
                "test_GivenACapAtTheRequiredPayoutLessTheTip_ThenThePayoutLandsExactlyOnTheRequiredPayout",
                "testFuzz_GivenALiveCorner_ThenEveryLowerPriceAndEverySmallerTransactionIsLive",
                "test_GivenAPriceAtOrBelowTheStartPrice_ThenTheSubsidyIsZero",
                "test_GivenNoPricedGasOrNoTokenPrice_ThenTheSubsidyIsZero",
                "test_GivenTheCapOrThePotBinds_ThenTheSubsidyIsClamped",
                "test_GivenAFractionalGasCost_ThenItIsRoundedDown",
                "test_GivenATipAboveTheCap_ThenTheGasPriceIsCappedAtTheBaseFeePlusTheCap",
                "testFuzz_GivenAnyInputIncludingALargePayout_ThenTheSubsidyIsExactlyTheGasAboveTheStartPrice",
                "testFuzz_GivenATokenWithAnyDecimals_ThenTheTokenWeiPerEthScalesWithItsDecimals",
                "test_GivenASixDecimalToken_ThenTheQuotePaysTheGasInTheUnitsOfTheToken",
                "testFuzz_GivenAnyFeedRound_ThenThePriceIsReadOnlyWhileItIsFreshAndNotNegative",
                "test_GivenAFeedAtTheMaxAge_ThenTheQuoteIsPriced",
                "test_GivenAFeedOneSecondPastTheMaxAge_ThenTheQuoteIsZero",
                "test_GivenAFeedDatedOneSecondAhead_ThenTheQuoteIsZero",
                "test_GivenAZeroFeedAnswer_ThenTheQuoteIsZero",
                "test_GivenANegativeFeedAnswer_ThenTheQuoteIsZero",
            ),
            *suite(
                WITHDRAWAL_METER,
                "StablecoinWithdrawalSubsidyMeterTest",
                "testFuzz_GivenAnUnclippedRelay_ThenThePricedGasIsTheGrossGasLessTheProtocolRefunds",
                "test_GivenARefundAboveAFifthOfTheGross_ThenAFifthOfTheGrossIsSubtracted",
                "test_GivenARefundAtAFifthOfTheGross_ThenTheRefundIsSubtractedWhole",
                "testFuzz_GivenSoundGasBounds_ThenThePricedGasIsAtMostTheChargedGas",
                "testFuzz_GivenAnUnpricedRefund_ThenTheOverpricingIsAtMostThatRefund",
                "test_GivenAnUnpricedRefund_ThenThePricedGasIsAboveTheChargedGas",
                "testFuzz_GivenACeiling_ThenThePricedGasIsAtMostTheCeilingPlusTheFreshBalanceGas",
                "testFuzz_GivenARelayerTransaction_ThenTheMeterKeepsTheExecutorContext",
                "test_GivenEachRouteRecipientGasShareAndCode_ThenTheMeterRefusesOnlyARecipientThatChangesTheGasAfterIt",
                "testFuzz_GivenAnyCalldata_ThenTheMeterPricesItAtTheEvmCost",
                "test_GivenEachLengthOfAPartialWord_ThenTheMeterPricesTheCalldataAtTheEvmCost",
                "test_GivenZeroPaddedCalldata_ThenTheMeterPricesEachZeroByteAtTheEvmCost",
                "test_GivenEachRouteAndGasShare_ThenTheMeterTakesTheCeilingOfTheRoute",
                "testFuzz_GivenAnyPayload_ThenTheCeilingFollowsItsRouteAndGasShare",
                "testFuzz_GivenAPayloadOfAnotherLength_ThenTheMeterReverts",
                "testFuzz_GivenEachRouteAndBalance_ThenTheRouteRefundIsTheSlotsThatTheRouteRestores",
                "testFuzz_GivenAnyGasShare_ThenTheGasShareRefundFollowsThePaymentOfTheShare",
                "test_GivenAGasShare_ThenTheMeterRecordsTheRecipientAndItsEthBalance",
                "testFuzz_GivenARouteRefund_ThenThePricedGasSubtractsItWithTheProtocolRefunds",
            ),
            *suite(
                WITHDRAWAL_ADMIN,
                "StablecoinWithdrawalSubsidyAdminTest",
                "test_GivenZeroOwner_WhenConstructed_ThenReverts",
                "test_GivenFeedWithoutCode_WhenConstructed_ThenReverts",
                "test_GivenFeedWithout8Decimals_WhenConstructed_ThenReverts",
                "test_GivenZeroExecutor_WhenConstructed_ThenReverts",
                "test_GivenNonOwner_WhenSetPricing_ThenReverts",
                "test_GivenOwner_WhenSetPricing_ThenRoundTrips",
                "test_GivenNonOwner_WhenDefund_ThenReverts",
                "test_GivenOwner_WhenDefund_ThenSweepsFullBalanceToOwner",
                "test_GivenEmptyReserve_WhenDefund_ThenNoop",
            ),
            *suite(
                WITHDRAWAL_RELAYS,
                "StablecoinWithdrawalSubsidyRelayPricingTest",
                "test_GivenAGasPriceAtTheStartPriceAndAFeedThatReverts_ThenTheExitLandsWithoutReadingTheFeed",
            ),
            *suite(
                WITHDRAWAL_RELAYS,
                "StablecoinWithdrawalSubsidyOperationExecutorHoldsTokenTest",
                "test_GivenAnOperationExecutorThatHoldsTheToken_ThenTheSubsidyPaysItsGas",
            ),
            *suite(WITHDRAWAL_FARM_SAFETY, "StablecoinWithdrawalSubsidyFarmSafetyTest", *FARM_SAFETY, EXACT_PAYMENT),
            *suite(
                WITHDRAWAL_ROUTES_FORK,
                "StablecoinWithdrawalSubsidyRoutesForkTest",
                "test_GivenTheUsdcRouteWithPsmDust_ThenTheSubsidyPaysItsGas",
                "test_GivenAZeroTip_ThenTheSubsidyUnderpaysOnlyTheSlotThatTheTipWrites",
            ),
            *suite(
                WITHDRAWAL_ROUTES_FORK,
                "StablecoinWithdrawalSubsidyRouteRecipientForkTest",
                "test_GivenAGasShareToARecipientThatMakesARefund_ThenTheSubsidyPricesAtMostTheGasOfTheTransaction",
                "test_GivenAGasShareToADelegatedEoa_ThenTheSubsidyPricesAtMostTheGasOfTheTransaction",
                "test_GivenARecipientWithCodeAndNoGasShare_ThenTheSubsidyPaysItsGas",
                "test_GivenTheRelayerAsTheRecipientOfUsdc_ThenTheSubsidyPaysItsGas",
                "test_GivenThePotAsTheRecipient_ThenTheSubsidyPricesAtMostTheGasOfTheTransaction",
                "test_GivenThePsmPocketAsTheRecipientOfUsdc_ThenTheSubsidyPricesAtMostTheGasOfTheTransaction",
                "test_GivenThe3poolAsTheRecipientOfUsdtAndDonations_ThenTheSubsidyPricesAtMostTheGasOfTheTransaction",
            ),
            *WITHDRAWAL_GAS_ROW_PINS,
            *LIVE_WITHDRAWAL_FLOW_TESTS,
            *WITHDRAWAL_SETTLEMENT_TESTS,
        ),
        gaps=(
            *GAP_WITHDRAWAL_FLOW_TESTS,
            *WITHDRAWAL_SETTLEMENT_GAP_TESTS,
        ),
    ),
    "PlainWithdrawalSubsidy": Exempt(
        "The plain withdrawal executor pays a modeled quote. OX-2456 removes it when the wallet sends its stablecoin"
        " withdrawals through the stablecoin withdrawal executor.",
        "3dc8917401cb",
    ),
    "OperationExecutor": Exempt(
        "It reads tx.gasprice to require that the payout covers the relayer's gas. It pays nothing from a pot.",
        "1e8ed65adfe1",
    ),
}


def farm_safety_problems(entries: dict, no_farm_safety: dict = NO_FARM_SAFETY) -> list[str]:
    """The farm-safety rule: each tested subsidy names the property, or has a reason in `no_farm_safety`."""
    found = []
    for name, reason in sorted(no_farm_safety.items()):
        if not isinstance(entries.get(name), Tested):
            found.append(f"{name} has no farm-safety property, but it is not a tested subsidy in the registry")
        elif not reason.strip():
            found.append(f"{name}: has no farm-safety property and gives no reason")
    for name, entry in entries.items():
        if not isinstance(entry, Tested) or name in no_farm_safety:
            continue
        functions = {m.group("function") for m in map(registry.TEST_ID.match, entry.tests) if m}
        for function in FARM_SAFETY:
            if function not in functions:
                found.append(f"{name}: names no {function}: give it the farm-safety property (README.md#farm-safety)")
    return found


def gas_row_problems(
    entries: dict, no_gas_rows: dict = NO_GAS_ROWS, gas_row_pins: frozenset = GAS_ROW_PINS
) -> list[str]:
    """The gas-row rule: each tested subsidy names a gas-row pin, or has a reason with its issue in `no_gas_rows`."""
    found = []
    for name, reason in sorted(no_gas_rows.items()):
        entry = entries.get(name)
        if not isinstance(entry, Tested):
            found.append(f"{name} has no gas rows, but it is not a tested subsidy in the registry")
        elif not registry.ISSUE.search(reason):
            found.append(f"{name}: has no gas rows and its reason names no Linear issue")
        elif gas_row_pins.intersection(entry.tests):
            found.append(f"{name}: names a gas-row pin, so remove it from NO_GAS_ROWS")
    for name, entry in entries.items():
        if isinstance(entry, Tested) and name not in no_gas_rows and not gas_row_pins.intersection(entry.tests):
            found.append(
                f"{name}: names no gas-row pin: give each of its flows a row in gas.json (README.md#gas-rows), "
                "or a reason with its Linear issue in NO_GAS_ROWS"
            )
    return found


if __name__ == "__main__":
    registry.main(
        entries=SUBSIDIES,
        root=L1,
        allowed_outside=ALLOWED_OUTSIDE,
        no_price_feed=NO_PRICE_FEED_TESTS,
        rules=(farm_safety_problems, gas_row_problems),
    )
