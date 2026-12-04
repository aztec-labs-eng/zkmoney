"""Tests of subsidies.py: the farm-safety and gas-row rules that zk.money's subsidy check adds to Oxide's registry, and
the gas-row states and flows that it reads. The evidence cases run on the fixtures of Oxide's registry tests
(vendor/oxide/l1-contracts/subsidy-check/test_registry.py).

Run: python3 -I test_subsidies.py (check.sh runs it).
"""

import copy
import functools
import json
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[3] / "vendor" / "oxide" / "l1-contracts" / "subsidy-check"))
sys.path.insert(0, str(HERE))

import flows  # noqa: E402
import gas_rows  # noqa: E402
import gen  # noqa: E402
import registry  # noqa: E402
import subsidies  # noqa: E402
from registry import Exempt, Tested  # noqa: E402
from test_registry import FIXTURE, FIXTURE_HELPERS, FIXTURE_SOURCE, SUITE, assert_refused, test  # noqa: E402


class Rules(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        path = pathlib.Path(self.root.name) / "test/subsidy-check/tmpfixture/FixtureSubsidy.t.sol"
        path.parent.mkdir(parents=True)
        path.write_text(FIXTURE_SOURCE)
        (path.parent / "FixtureHelpers.sol").write_text(FIXTURE_HELPERS)

    def tearDown(self):
        self.root.cleanup()

    def problems(
        self,
        entry,
        raw=None,
        name="FixtureSubsidy",
        no_farm_safety=None,
        no_gas_rows=None,
        pins=None,
    ):
        raw = FIXTURE if raw is None else raw
        if no_farm_safety is None:
            no_farm_safety = {name: "a fixture without the property"} if isinstance(entry, Tested) else {}
        if no_gas_rows is None:
            no_gas_rows = {name: "a fixture without gas rows, OX-1"} if isinstance(entry, Tested) else {}
        rules = (
            functools.partial(subsidies.farm_safety_problems, no_farm_safety=no_farm_safety),
            functools.partial(
                subsidies.gas_row_problems,
                no_gas_rows=no_gas_rows,
                gas_row_pins=frozenset() if pins is None else pins,
            ),
        )
        return registry.problems(
            raw,
            {name: "test"},
            {name: entry},
            pathlib.Path(self.root.name),
            {},
            readers=frozenset(),
            no_price_feed={},
            rules=rules,
        )

    def farm_safety_results(self):
        raw = copy.deepcopy(FIXTURE)
        tests = raw[SUITE]["test_results"]
        fuzz, fixed = subsidies.FARM_SAFETY
        tests[f"{fuzz}(uint256)"] = tests["testFuzz_GivenAFuzzTest_ThenItRuns(uint256)"]
        tests[f"{fixed}()"] = tests["test_GivenAUnitTest_ThenItPasses()"]
        return raw

    def test_an_entry_with_the_farm_safety_property_is_accepted(self):
        entry = Tested(tuple(test(function) for function in subsidies.FARM_SAFETY))
        self.assertEqual(self.problems(entry, self.farm_safety_results(), no_farm_safety={}), [])

    def test_an_entry_without_the_farm_safety_property_is_refused(self):
        fuzz, fixed = subsidies.FARM_SAFETY
        raw = self.farm_safety_results()
        assert_refused(self, self.problems(Tested((test(fixed),)), raw, no_farm_safety={}), "FixtureSubsidy", fuzz)
        assert_refused(self, self.problems(Tested((test(fuzz),)), raw, no_farm_safety={}), "FixtureSubsidy", fixed)

    def test_an_entry_without_the_farm_safety_property_needs_a_reason(self):
        passing = Tested((test("test_GivenAUnitTest_ThenItPasses"),))
        assert_refused(self, self.problems(passing, no_farm_safety={"FixtureSubsidy": "  "}), "FixtureSubsidy")
        found = self.problems(passing, no_farm_safety={"FixtureSubsidy": "r", "GoneSubsidy": "r"})
        assert_refused(self, found, "GoneSubsidy")
        assert_refused(self, self.problems(Exempt("r"), no_farm_safety={"FixtureSubsidy": "r"}), "FixtureSubsidy")

    def test_an_entry_with_a_gas_row_pin_is_accepted(self):
        pin = test("test_GivenAUnitTest_ThenItPasses")
        self.assertEqual(self.problems(Tested((pin,)), no_gas_rows={}, pins=frozenset({pin})), [])

    def test_an_entry_without_a_gas_row_pin_is_refused(self):
        passing = Tested((test("test_GivenAUnitTest_ThenItPasses"),))
        other = frozenset({test("testFuzz_GivenAFuzzTest_ThenItRuns")})
        assert_refused(self, self.problems(passing, no_gas_rows={}, pins=other), "FixtureSubsidy", "gas.json")

    def test_an_entry_without_gas_rows_needs_a_reason_with_its_issue(self):
        pin = test("test_GivenAUnitTest_ThenItPasses")
        passing = Tested((pin,))
        for reason in ("  ", "a reason with no issue"):
            assert_refused(self, self.problems(passing, no_gas_rows={"FixtureSubsidy": reason}), "FixtureSubsidy")
        found = self.problems(passing, no_gas_rows={"FixtureSubsidy": "r OX-1", "GoneSubsidy": "r OX-1"})
        assert_refused(self, found, "GoneSubsidy")
        assert_refused(self, self.problems(Exempt("r"), no_gas_rows={"FixtureSubsidy": "r OX-1"}), "FixtureSubsidy")
        found = self.problems(passing, no_gas_rows={"FixtureSubsidy": "r OX-1"}, pins=frozenset({pin}))
        assert_refused(self, found, "FixtureSubsidy", "NO_GAS_ROWS")


def family(**axes):
    return {"row": "dai", "operation": "deposit", "axes": axes, "exclude": []}


def row(**fields):
    return {"row": "dai", "operation": "deposit", **fields}


class States(unittest.TestCase):
    def test_a_state_with_no_gas_row_is_refused(self):
        found = gas_rows.state_problems({"a": row(input="dai")}, {"families": {"f": family(input=["dai", "usdc"])}})
        assert_refused(self, found, "usdc")

    def test_two_gas_rows_for_one_state_are_refused(self):
        found = gas_rows.state_problems(
            {"first": row(input="dai"), "second": row(input="dai")}, {"families": {"f": family(input=["dai"])}}
        )
        assert_refused(self, found, "first", "second")

    def test_a_gas_row_with_an_undeclared_value_is_refused(self):
        found = gas_rows.state_problems(
            {"a": row(input="dai"), "b": row(input="weth")}, {"families": {"f": family(input=["dai"])}}
        )
        assert_refused(self, found, "weth")

    def test_a_gas_row_of_no_family_is_refused(self):
        found = gas_rows.state_problems({"orphan": {"row": "susds", "operation": "deposit"}}, {"families": {}})
        assert_refused(self, found, "orphan")

    def test_an_exclusion_needs_a_reason(self):
        states = {"families": {"f": {**family(input=["dai", "usdc"]), "exclude": [{"when": {"input": "usdc"}}]}}}
        found = gas_rows.state_problems({"a": row(input="dai")}, states)
        assert_refused(self, found, "usdc")


class Flows(unittest.TestCase):
    def test_two_tables_that_route_one_row_are_refused(self):
        flow = flows.Flow("v6-prod", "dai", "deposit", "fixtureVariant", 1, 1, 1, 1, 1, 1)
        assert_refused(self, gen.problems([flow, flow], [], {}), "v6-prod/dai/deposit/fixtureVariant")
        self.assertFalse([p for p in gen.problems([flow], [], {}) if flow.id in p])

    def deposit_flows(self, cap: str):
        """The deposit flows of a mainnet environment whose name core routes deposits on a row that gas.json lacks."""
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "profiles").mkdir()
            (root / "profiles" / "fixture.json").write_text(json.dumps({"chain": {"chainId": 1}}))
            cores = root / "seeds" / "fixture" / "name-cores"
            cores.mkdir(parents=True)
            deployment = {
                "sweepGasCeilings": {"deposit": "1"},
                "sweepFees": {"deposit": {"weth": {"sweepTip": "1", "beneficiaryFee": "0"}}},
                "depositConfigs": {
                    "weth": {"targetRelayerProfit": "1", "maxSubsidyPerOperation": cap, "minCreditedAmount": "1"}
                },
            }
            (cores / "nc-fixture.json").write_text(json.dumps({"deployment": deployment}))
            with (
                mock.patch.object(flows, "PROFILES", root / "profiles"),
                mock.patch.object(flows, "SEEDS", root / "seeds"),
            ):
                return flows.flows()

    def test_a_row_needs_a_gas_row_unless_its_cap_pays_nothing(self):
        found, problems, notes = self.deposit_flows("0")
        self.assertEqual((found, problems), ([], []))
        self.assertIn("fixture nc-fixture.json row weth: no subsidy (maxSubsidyPerOperation 0)", notes)
        assert_refused(self, self.deposit_flows("1")[1], "row weth deposit", "no gas row")


if __name__ == "__main__":
    unittest.main()
