import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("adopt", Path(__file__).with_name("campaign_facts_adopt.py"))
adopt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adopt)


class AdoptionTest(unittest.TestCase):
    def test_reuses_existing_schedule_identity(self):
        existing = {"Name": "operator-created", "GroupName": "default"}
        self.assertEqual(adopt.select_schedule([existing]), existing)
        self.assertIsNone(adopt.select_schedule([]))

    def test_refuses_duplicate_schedules(self):
        with self.assertRaisesRegex(RuntimeError, "Multiple"):
            adopt.select_schedule([{}, {}])

    def test_distinguishes_api_tasks_and_dedicated_worker(self):
        self.assertTrue(adopt.is_facts_target({"Arn": "worker"}, "api", "worker"))
        self.assertTrue(adopt.is_facts_target({"Arn": "api", "Input": '{"lcwTask":"lcw.facts-forward","argv":[]}'}, "api", "worker"))
        self.assertFalse(adopt.is_facts_target({"Arn": "api", "Input": '{"lcwTask":"lcw.db-migrate"}'}, "api", "worker"))
        self.assertFalse(adopt.is_facts_target({"Arn": "other"}, "api", "worker"))
