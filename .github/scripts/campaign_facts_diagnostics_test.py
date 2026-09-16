from pathlib import Path
import importlib.util
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
from campaign_facts_errors import command_failure


class DiagnosticsTest(unittest.TestCase):
    def test_known_failures_have_bounded_diagnostic_codes(self):
        cases = [
            ("An error occurred (AccessDeniedException): private-secret", "AccessDeniedException"),
            ("An error occurred (TooManyRequestsException): private-secret", "TooManyRequestsException"),
            ("Error acquiring the state lock: private-secret", "terraform-state-locked"),
            ("The SSO session associated with this profile has expired: private-secret", "aws-sso-session-invalid"),
            ("An error occurred (private-secret): private-secret", "unclassified-command-error"),
        ]
        for stderr, expected in cases:
            with self.subTest(expected=expected):
                error = command_failure("Test operation", stderr)
                self.assertEqual(error.code, expected)
                self.assertIn(expected, str(error))
                self.assertNotIn("private-secret", str(error))

    def test_adoption_uses_safe_command_diagnostics(self):
        import subprocess
        spec = importlib.util.spec_from_file_location("adopt_diagnostics", Path(__file__).with_name("campaign_facts_adopt.py"))
        adopt = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adopt)
        result = subprocess.CompletedProcess([], 1, "", "Error acquiring the state lock: private-secret")
        with patch.object(adopt.subprocess, "run", return_value=result):
            with self.assertRaisesRegex(RuntimeError, "terraform-state-locked"):
                adopt.command(["terraform", "import", "resource", "id"])

    def test_failed_initialization_cleans_adopted_name(self):
        import os
        import subprocess
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "iac/launch-campaign"
            target.mkdir(parents=True)
            generated = target / "facts-adopt.auto.tfvars.json"
            generated.write_text('{"facts_schedule_name":"staging-only"}')
            binary = root / "bin"
            binary.mkdir()
            fake = binary / "terraform"
            fake.write_text("#!/bin/sh\nexit 1\n")
            fake.chmod(0o755)
            result = subprocess.run(["bash", str(Path(__file__).with_name("tf-apply.sh")), "launch-campaign", "staging"], cwd=root,
                                    env={**os.environ, "PATH": f"{binary}:{os.environ['PATH']}"}, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(generated.exists())
