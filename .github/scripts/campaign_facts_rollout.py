"""Readiness and verification for the Terraform-managed campaign facts worker."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from campaign_facts_errors import CommandFailure, command_failure


def aws(args):
    result = subprocess.run(["aws", "--region", os.environ.get("AWS_REGION", "us-east-1"), *args, "--output", "json"], text=True, capture_output=True)
    if result.returncode:
        raise command_failure(f"AWS {args[0]} {args[1]}", result.stderr)
    return json.loads(result.stdout)


def worker_config(tier, expected_sha=None):
    config = aws(["lambda", "get-function-configuration", "--function-name", f"launch-campaign-facts-{tier}"])
    values = config.get("Environment", {}).get("Variables", {})
    if (values.get("CAMPAIGN_ENV") != tier or not values.get("FACTS_SSM_REGION") or
            config.get("Handler") != "index.handler" or config.get("Timeout") != 300 or
            config.get("LastUpdateStatus") != "Successful" or config.get("State") != "Active"):
        raise RuntimeError("Facts worker runtime configuration or update state is not ready")
    if expected_sha and config.get("CodeSha256") != expected_sha:
        raise RuntimeError("Facts worker code changed after deployment/readiness; refusing activation")
    return config


def readiness(tier, expected_sha=None):
    config = worker_config(tier, expected_sha)
    with tempfile.TemporaryDirectory() as directory:
        output = Path(directory) / "result.json"
        # Disabling Scheduler does not cancel an in-flight execution or Lambda async retry.
        # Retry only rejected (not executed) requests; never retry a function error or read timeout.
        for delay in (15, 30, 60, 60, 60, 60, 60, None):
            try:
                meta = aws(["lambda", "invoke", "--function-name", f"launch-campaign-facts-{tier}",
                            "--invocation-type", "RequestResponse", "--cli-read-timeout", "360",
                            "--cli-binary-format", "raw-in-base64-out", "--payload",
                            json.dumps({"lcwTask": "lcw.facts-forward", "argv": ["--dry"]}), str(output)])
                break
            except CommandFailure as error:
                if error.code != "TooManyRequestsException":
                    raise
                if delay is None:
                    raise RuntimeError("Facts readiness remained throttled (TooManyRequestsException); wait for in-flight work and retry deployment") from None
                print(f"Facts readiness throttled by an in-flight invocation; retrying in {delay}s")
                time.sleep(delay)
        if meta.get("FunctionError") or meta.get("StatusCode") != 200:
            raise RuntimeError("Facts dry-run failed; inspect the dedicated worker logs (no schedule activation)")
        result = json.loads(output.read_text())
    expected_environment = "production" if tier == "prod" else "staging"
    if (not isinstance(result, dict) or result.get("status") != "dry-run" or result.get("dry") is not True or
            result.get("environment") != expected_environment or not result.get("projectId")):
        raise RuntimeError("Facts dry-run returned an invalid readiness result")
    worker_config(tier, config["CodeSha256"])
    print(f"Facts readiness passed: {expected_environment}, project {result['projectId']}, SSM region {config['Environment']['Variables']['FACTS_SSM_REGION']}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write(f"code_sha256={config['CodeSha256']}\n")
    return config["CodeSha256"]


def verify(tier, schedule, expected_sha):
    config = worker_config(tier, expected_sha)
    actual = aws(["scheduler", "get-schedule", "--name", schedule["name"], "--group-name", schedule["group"]])
    target = actual.get("Target", {})
    queue_prefix = config["FunctionArn"].replace(":lambda:", ":sqs:").replace(":function:", ":")
    if (actual.get("State") != "ENABLED" or actual.get("ScheduleExpression") != "rate(1 hour)" or
            target.get("Arn") != config["FunctionArn"] or
            json.loads(target.get("Input", "{}")) != {"lcwTask": "lcw.facts-forward", "argv": []} or
            target.get("DeadLetterConfig", {}).get("Arn") != queue_prefix + "-delivery-failures" or
            target.get("RetryPolicy", {}).get("MaximumRetryAttempts") != 2):
        raise RuntimeError("Facts schedule does not match the enabled Terraform contract")
    execution = aws(["lambda", "get-function-event-invoke-config", "--function-name", config["FunctionName"]])
    if (execution.get("MaximumRetryAttempts") != 2 or execution.get("MaximumEventAgeInSeconds") != 1800 or
            execution.get("DestinationConfig", {}).get("OnFailure", {}).get("Destination") != queue_prefix + "-execution-failures"):
        raise RuntimeError("Facts asynchronous execution retries or failure destination do not match Terraform")
    print(f"Verified hourly schedule {schedule['group']}/{schedule['name']} targeting {config['FunctionName']}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["ready", "verify"])
    parser.add_argument("tier", choices=["staging", "prod"])
    parser.add_argument("--expected-sha")
    args = parser.parse_args()
    if args.action == "ready":
        readiness(args.tier, args.expected_sha)
    else:
        if not args.expected_sha:
            parser.error("verify requires --expected-sha")
        schedule = json.loads(subprocess.check_output(["terraform", "output", "-json", "facts_schedule"], text=True))
        verify(args.tier, schedule, args.expected_sha)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, KeyError, ValueError) as error:
        raise SystemExit(str(error))
