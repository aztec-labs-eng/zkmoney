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


rollout_spec = importlib.util.spec_from_file_location("rollout", Path(__file__).with_name("campaign_facts_rollout.py"))
rollout = importlib.util.module_from_spec(rollout_spec)
rollout_spec.loader.exec_module(rollout)


class ReadinessTest(unittest.TestCase):
    def config(self):
        return {"CodeSha256": "expected", "FunctionName": "launch-campaign-facts-staging", "FunctionArn": "worker-arn", "State": "Active", "LastUpdateStatus": "Successful", "Handler": "index.handler", "Timeout": 300,
                "Environment": {"Variables": {"CAMPAIGN_ENV": "staging", "FACTS_SSM_REGION": "eu-west-2"}}}

    def test_dry_run_cannot_accept_disabled_forwarder_response(self):
        from unittest.mock import patch
        import json
        def aws(args):
            if args[1] == "get-function-configuration":
                return self.config()
            Path(args[-1]).write_text(json.dumps("No PostHog key — forwarding is off"))
            return {"StatusCode": 200}
        with patch.object(rollout, "aws", side_effect=aws):
            with self.assertRaisesRegex(RuntimeError, "invalid readiness"):
                rollout.readiness("staging", "expected")

    def test_function_error_rejects_readiness_without_printing_payload(self):
        from unittest.mock import patch
        with patch.object(rollout, "aws", side_effect=[self.config(), {"StatusCode": 200, "FunctionError": "Unhandled"}]):
            with self.assertRaisesRegex(RuntimeError, "dry-run failed"):
                rollout.readiness("staging", "expected")

    def test_code_change_blocks_activation(self):
        from unittest.mock import patch
        with patch.object(rollout, "aws", return_value=self.config()):
            with self.assertRaisesRegex(RuntimeError, "code changed"):
                rollout.worker_config("staging", "different")

    def test_readiness_checks_the_worker_again_after_the_dry_run(self):
        from unittest.mock import patch
        import json
        calls = []
        def aws(args):
            calls.append(args)
            if args[1] == "get-function-configuration":
                return self.config()
            Path(args[-1]).write_text(json.dumps({"status": "dry-run", "dry": True, "environment": "staging", "projectId": "123"}))
            return {"StatusCode": 200}
        with patch.object(rollout, "aws", side_effect=aws), patch.dict("os.environ", {"GITHUB_OUTPUT": ""}):
            self.assertEqual(rollout.readiness("staging", "expected"), "expected")
        self.assertEqual([args[1] for args in calls], ["get-function-configuration", "invoke", "get-function-configuration"])

    def test_delivery_acceptance_is_not_execution_verification(self):
        from unittest.mock import patch
        with patch.object(rollout, "aws", side_effect=[self.config(), {"State": "ENABLED", "ScheduleExpression": "rate(1 hour)", "Target": {"Arn": "wrong-worker"}}]):
            with self.assertRaisesRegex(RuntimeError, "schedule does not match"):
                rollout.verify("staging", {"name": "facts", "group": "facts"}, "expected")


class ActivationCommandTest(unittest.TestCase):
    def run_phase(self, phase, readiness_fails=False, previously_active=False, monitoring_retained=False):
        import os
        import subprocess
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "iac/launch-campaign").mkdir(parents=True)
            scripts = root / ".github/scripts"
            scripts.mkdir(parents=True)
            (scripts / "tf-apply.sh").write_text(Path(__file__).with_name("tf-apply.sh").read_text())
            (scripts / "campaign_facts_adopt.py").write_text("")
            (scripts / "campaign_facts_rollout.py").write_text("import sys\nsys.exit(1 if sys.argv[1] == 'ready' else 0)" if readiness_fails else "")
            binary = root / "bin"
            binary.mkdir()
            terraform = binary / "terraform"
            import json
            outputs = json.dumps({"facts_schedule": {"value": {"state": "ENABLED" if previously_active else "DISABLED"}}, "facts_absence_alarm_enabled": {"value": monitoring_retained}})
            terraform.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\nif [ "$1" = show ]; then echo \'{"resource_changes":[]}\'; fi\nif [ "$1" = output ]; then echo \'' + outputs + '\'; fi\n')
            terraform.chmod(0o755)
            calls = root / "calls"
            result = subprocess.run(["bash", "--noprofile", "--norc", str(scripts / "tf-apply.sh"), "launch-campaign", "staging"], cwd=root, capture_output=True, text=True,
                                    env={**os.environ, "PATH": f"{binary}:{os.environ['PATH']}", "CALLS": str(calls), "FACTS_PHASE": phase, "FACTS_CODE_SHA256": "expected", "PLAN_ONLY": "false", "GITHUB_STEP_SUMMARY": str(root / "summary")})
            return result, calls.read_text()

    def test_failed_initial_or_later_readiness_never_applies_activation(self):
        result, calls = self.run_phase("activate", readiness_fails=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("plan ", calls)
        self.assertNotIn("apply ", calls)

    def test_every_provision_explicitly_pauses_even_after_a_previous_release(self):
        result, calls = self.run_phase("provision")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("-var facts_schedule_enabled=false", calls)
        self.assertIn("apply ", calls)
        self.assertIn("-var facts_absence_alarm_enabled=false", calls)

    def test_later_provision_preserves_monitoring_from_active_or_paused_state(self):
        for active, retained in [(True, False), (False, True)]:
            result, calls = self.run_phase("provision", previously_active=active, monitoring_retained=retained)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("-var facts_schedule_enabled=false", calls)
            self.assertIn("-var facts_absence_alarm_enabled=true", calls)

    def test_successful_readiness_enables_through_a_saved_terraform_plan(self):
        result, calls = self.run_phase("activate")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("-var facts_schedule_enabled=true", calls)
        self.assertIn("apply -input=false -lock-timeout=120s tfplan", calls)


class WorkflowOrderTest(unittest.TestCase):
    def workflow(self, name):
        return Path(__file__).resolve().parents[1].joinpath("workflows", name).read_text()

    def job(self, text, name):
        import re
        return re.search(r"^  " + re.escape(name) + r":\n(.*?)(?=^  [\w-]+:|\Z)", text, re.M | re.S).group(1)

    def test_one_staging_trigger_uses_the_whole_deployment_mutex(self):
        entry = self.workflow("deploy-launch-campaign.yml")
        self.assertIn('"iac/launch-campaign/**"', entry)
        self.assertIn('"packages/launch-campaign-web/**"', entry)
        self.assertIn("uses: ./.github/workflows/deploy-new-campaign.yml", entry)
        self.assertNotIn("  push:", self.workflow("deploy-launch-campaign-infra.yml"))
        self.assertIn("group: deploy-campaign-${{ inputs.target }}", self.workflow("deploy-new-campaign.yml"))

    def test_backend_and_activation_require_successful_predecessors(self):
        workflow = self.workflow("deploy-new-campaign.yml")
        backend = self.job(workflow, "backend")
        activation = self.job(workflow, "activate-facts")
        self.assertIn("needs: [guard, infra]", backend)
        self.assertIn("needs.infra.result == 'success'", backend)
        self.assertIn("needs: [guard, infra, backend]", activation)
        self.assertIn("needs.backend.result == 'success'", activation)
        self.assertIn("!inputs.dry_run", activation)
        self.assertIn("facts_code_sha256: ${{ needs.backend.outputs.facts_code_sha256 }}", activation)

    def test_backend_waits_migrates_then_checks_readiness_under_code_role(self):
        workflow = self.workflow("campaign-backend.yml")
        self.assertLess(workflow.index("wait function-updated --function-name \"launch-campaign-facts"), workflow.index("Run database migrations"))
        self.assertLess(workflow.index("Run database migrations"), workflow.index("Check facts readiness"))
        self.assertIn("role-to-assume: ${{ inputs.code_deploy_role_arn }}", workflow)
        self.assertNotIn("role-to-assume: ${{ vars.AWS_DEPLOY_ROLE_ARN }}", workflow)

    def test_production_keeps_release_guard(self):
        workflow = self.workflow("deploy-new-campaign.yml")
        self.assertIn('"$EVENT_NAME" != push', workflow)
        self.assertIn("^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$", workflow)
        self.assertIn("options: [staging]", workflow)


class AdoptionExecutionTest(unittest.TestCase):
    def test_switching_environment_clears_generated_schedule_name(self):
        import os
        import tempfile
        from unittest.mock import patch
        previous = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            try:
                os.chdir(directory)
                Path("facts-adopt.auto.tfvars.json").write_text('{"facts_schedule_name":"staging-name"}')
                responses = [{"Account": "123456789012"}, {"Schedules": []}, {"RuleNames": []}, {"RuleNames": []}]
                with patch.object(adopt, "aws", side_effect=responses):
                    adopt.main("prod")
                self.assertFalse(Path("facts-adopt.auto.tfvars.json").exists())
            finally:
                os.chdir(previous)

    def test_imports_an_existing_default_group_schedule_before_migration(self):
        import json
        import os
        import tempfile
        from unittest.mock import patch
        worker = "arn:aws:lambda:us-east-1:123456789012:function:launch-campaign-facts-staging"
        schedule = {"Name": "existing-facts", "GroupName": "default", "State": "ENABLED", "Target": {"Arn": worker}}
        responses = [{"Account": "123456789012"}, {"Schedules": [schedule]}, schedule, {"RuleNames": []}, {"RuleNames": []}]
        previous = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            try:
                os.chdir(directory)
                with patch.object(adopt, "aws", side_effect=responses), patch.object(adopt, "command", side_effect=["{}", ""]) as command, patch.dict(os.environ, {"AWS_REGION": "us-east-1"}):
                    adopt.main("staging")
                self.assertEqual(json.loads(Path("facts-adopt.auto.tfvars.json").read_text()), {"facts_schedule_name": "existing-facts"})
                self.assertEqual(command.call_args_list[-1].args[0][-2:], ["aws_scheduler_schedule.facts[0]", "default/existing-facts"])
                self.assertEqual(command.call_count, 2)
            finally:
                os.chdir(previous)


class ExecutionDestinationTest(unittest.TestCase):
    def test_wrong_execution_destination_fails_schedule_verification(self):
        import json
        from unittest.mock import patch
        config = ReadinessTest().config()
        schedule = {"State": "ENABLED", "ScheduleExpression": "rate(1 hour)", "Target": {
            "Arn": config["FunctionArn"], "Input": json.dumps({"lcwTask": "lcw.facts-forward", "argv": []}),
            "RetryPolicy": {"MaximumRetryAttempts": 2}, "DeadLetterConfig": {"Arn": "worker-arn-delivery-failures"},
        }}
        execution = {"MaximumRetryAttempts": 2, "MaximumEventAgeInSeconds": 1800,
                     "DestinationConfig": {"OnFailure": {"Destination": "wrong-queue"}}}
        with patch.object(rollout, "aws", side_effect=[config, schedule, execution]):
            with self.assertRaisesRegex(RuntimeError, "execution retries or failure destination"):
                rollout.verify("staging", {"name": "facts", "group": "facts"}, "expected")


class ReadinessThrottleTest(unittest.TestCase):
    def test_throttling_retries_until_the_inflight_worker_finishes(self):
        import json
        from unittest.mock import patch
        attempts = []
        def aws(args):
            if args[1] == "get-function-configuration":
                return ReadinessTest().config()
            attempts.append(args)
            if len(attempts) < 3:
                raise rollout.CommandFailure("AWS lambda invoke", "TooManyRequestsException")
            Path(args[-1]).write_text(json.dumps({"status": "dry-run", "dry": True, "environment": "staging", "projectId": "123"}))
            return {"StatusCode": 200}
        with patch.object(rollout, "aws", side_effect=aws), patch.object(rollout.time, "sleep") as sleep, patch.dict("os.environ", {"GITHUB_OUTPUT": ""}):
            rollout.readiness("staging", "expected")
        self.assertEqual(len(attempts), 3)
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [15, 30])

    def test_persistent_throttling_stops_after_a_bounded_wait(self):
        from unittest.mock import patch
        error = rollout.CommandFailure("AWS lambda invoke", "TooManyRequestsException")
        with patch.object(rollout, "aws", side_effect=[ReadinessTest().config()] + [error] * 8), patch.object(rollout.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "remained throttled"):
                rollout.readiness("staging", "expected")
        self.assertEqual(sum(c.args[0] for c in sleep.call_args_list), 345)

    def test_access_errors_are_not_retried(self):
        from unittest.mock import patch
        error = rollout.CommandFailure("AWS lambda invoke", "AccessDeniedException")
        with patch.object(rollout, "aws", side_effect=[ReadinessTest().config(), error]), patch.object(rollout.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "AccessDeniedException"):
                rollout.readiness("staging", "expected")
        sleep.assert_not_called()
