"""Inspect and adopt an existing campaign facts schedule before Terraform applies."""
import json
import os
from pathlib import Path
import subprocess
import sys

from campaign_facts_errors import command_failure


def command(args):
    result = subprocess.run(args, text=True, capture_output=True)
    if result.returncode:
        raise command_failure(f"Schedule adoption {args[0]}", result.stderr)
    return result.stdout


def aws(args):
    return json.loads(command(["aws", "--region", os.environ.get("AWS_REGION", "us-east-1"), *args, "--output", "json"]))


def is_facts_target(target, api_arn, worker_arn):
    if target.get("Arn") == worker_arn:
        return True
    if target.get("Arn") != api_arn:
        return False
    try:
        return json.loads(target.get("Input", "{}")).get("lcwTask") == "lcw.facts-forward"
    except (ValueError, AttributeError):
        return False


def select_schedule(schedules):
    if len(schedules) > 1:
        raise RuntimeError("Multiple campaign facts schedules exist; reconcile them before deployment")
    return schedules[0] if schedules else None


def main(tier, plan_only=False):
    if tier not in ("staging", "prod"):
        raise RuntimeError("Schedule adoption requires staging or prod")
    Path("facts-adopt.auto.tfvars.json").unlink(missing_ok=True)
    account = aws(["sts", "get-caller-identity"])["Account"]
    region = os.environ.get("AWS_REGION", "us-east-1")
    root = f"arn:aws:lambda:{region}:{account}:function:launch-campaign-"
    api_arn, worker_arn = root + "api-" + tier, root + "facts-" + tier
    matches = []
    for row in aws(["scheduler", "list-schedules"]).get("Schedules", []):
        if row["Target"]["Arn"] not in (api_arn, worker_arn):
            continue
        schedule = aws(["scheduler", "get-schedule", "--name", row["Name"], "--group-name", row["GroupName"]])
        if is_facts_target(schedule["Target"], api_arn, worker_arn):
            matches.append(schedule)
    # A legacy EventBridge rule must be migrated explicitly, never run beside a new schedule.
    for arn in (api_arn, worker_arn):
        for rule in aws(["events", "list-rule-names-by-target", "--target-arn", arn]).get("RuleNames", []):
            targets = aws(["events", "list-targets-by-rule", "--rule", rule]).get("Targets", [])
            if any(is_facts_target(target, api_arn, worker_arn) for target in targets):
                raise RuntimeError(f"Legacy EventBridge facts rule {rule} exists; migrate it before creating a Scheduler schedule")
    selected = select_schedule(matches)
    if not selected:
        print("No existing facts schedule found")
        return
    name, group = selected["Name"], selected["GroupName"]
    Path("facts-adopt.auto.tfvars.json").write_text(json.dumps({"facts_schedule_name": name}))
    state = json.loads(command(["terraform", "show", "-json"]))
    resources = {r["address"]: r["values"] for r in state.get("values", {}).get("root_module", {}).get("resources", [])}
    address = "aws_scheduler_schedule.facts[0]"
    if address in resources and resources[address]["id"] != f"{group}/{name}":
        raise RuntimeError("Terraform owns a different facts schedule; reconcile state before deployment")
    print(f"Existing facts schedule: {group}/{name}, state={selected['State']}; adopting before apply")
    if plan_only:
        if address not in resources:
            raise RuntimeError("Existing schedule needs state adoption; use the normal deployment before planning activation")
        return
    for address, identifier in [("aws_scheduler_schedule_group.facts[0]", group), (address, f"{group}/{name}")]:
        if address.startswith("aws_scheduler_schedule_group") and group != f"launch-campaign-facts-{tier}":
            continue
        if address not in resources:
            command(["terraform", "import", "-input=false", "-lock-timeout=120s", "-var", f"environment={tier}", address, identifier])
            print(f"Adopted {address}")


if __name__ == "__main__":
    try:
        main(sys.argv[1], os.environ.get("PLAN_ONLY") == "true")
    except (RuntimeError, KeyError, ValueError) as error:
        sys.exit(str(error))
