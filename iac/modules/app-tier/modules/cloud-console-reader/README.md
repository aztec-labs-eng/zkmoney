# cloud-console-reader

> **Deprecated.** The cloud console is no longer used, and no tier has a console reader.

Lets the cloud console read one tier's error reports, and nothing else. The console (repo `aztec-labs-eng/cloud-console`) reads through the restricted `cloud_console_error_reports` view in the tier's `zkmoney_api` database. `app-tier` creates this module only when `cloud_console_reader` is set; how a tier turns it on is in the [zkmoney-app README](../../../../zkmoney-app/README.md#cloud-console-reader).

## What it creates

| Resource | Name |
| --- | --- |
| IAM role | `<name_prefix>-cloud-console-reader`, assumable only by the exact console task role ARN |
| KMS key | Rotation on, alias `alias/<name_prefix>-cloud-console-reader` |

Outputs: `role_arn`, `parameter_arn`, `kms_key_arn`, `kms_key_alias`, `registry_entry`. `registry_entry` holds the fields of the console's `ENVIRONMENTS` entry (`id`, `label`, `reportEnvironment`, `region`, `parameter`, `roleArn`); the console owner adds `enabled`.

It does **not** create the SSM parameter, the database login, or a network path to RDS. An operator creates the login and writes the parameter with `iac/scripts/cloud-console-reader-secret.sh`, so the credential never enters Terraform state.

## Who can do what

| Principal | Access |
| --- | --- |
| Console task role (exact ARN) | `sts:AssumeRole` on the reader role (granted on the console's side too) |
| Reader role | `ssm:GetParameter` on the parameter; `kms:Decrypt` through SSM for that parameter only |
| Other account principals | Key administration, and `kms:Encrypt` / `kms:GenerateDataKey` through SSM for this parameter. No `Decrypt`, `ReEncrypt` or `CreateGrant` |

Every ECS task role in the tier has `kms:Decrypt` on `*` through SSM, so the key policy does not delegate `Decrypt` to IAM. Only the reader role can decrypt the credential.

`parameter_name` must be outside `/obsidion/` (readable by the ECS execution role, the bastion and the staging plan role) and outside `/cloud-console-reader-rotation-lock`.

Assumptions:

- IAM rejects a trust policy naming a missing role, so the console task role must exist before this module applies.
- IAM stores the trusted principal by its unique id. If the console recreates its task role, re-apply this module.
- The console assumes the role with session name `cloud-console` for 900 seconds; the module does not enforce the name.
- Tier administrators can still change the key policy and IAM. This module limits routine principals, not administrators.

## Write or rotate the credential

Before you start:

- This module is applied, and the zkmoney-api migrations have run.
- You have a [database tunnel](../../../../docs/operations.md#open-a-database-tunnel) open.
- `aws`, `jq`, `openssl`, `psql` and `python3` are installed (the script checks).
- Your AWS credentials allow `rds:DescribeDBInstances`; `ssm:GetParameter`/`PutParameter` on the parameter; `ssm:GetParameter`/`PutParameter`/`DeleteParameter` on `/cloud-console-reader-rotation-lock/<reader role>`; and `kms:DescribeKey`, `kms:Encrypt`, `kms:GenerateDataKey` on the reader key.
- You have a Postgres administrator with the privileges in [Provisioning a reader](../../../../../docs/cloud-console-read-contract.md#provisioning-a-reader).

```sh
export TIER=staging AWS_REGION=eu-west-2
export READER_PARAMETER=<module input parameter_name>
export READER_KMS_KEY_ID=<module output kms_key_alias>
export VERIFIED_REPORT_ENVIRONMENT=staging          # registry_entry.reportEnvironment
export PGHOST=<RDS endpoint name> PGHOSTADDR=127.0.0.1 PGPORT=<forwarded port>
export PGDATABASE=zkmoney_api PGUSER=<administrator> PGSSLROOTCERT=<regional RDS CA bundle>
export CLOUD_CONSOLE_READER_ROLE=cloud-console-error-report-reader-<database-id>

iac/scripts/cloud-console-reader-secret.sh            # first time
iac/scripts/cloud-console-reader-secret.sh --rotate   # new password for an existing parameter
```

- `PGHOST` must be the endpoint of exactly one RDS instance in this account and region; `READER_DATABASE_PORT` (default 5432) must be its port. The console verifies the RDS certificate against `PGHOST`.
- Use the regional CA bundle, `https://truststore.pki.rds.amazonaws.com/<region>/<region>-bundle.pem`. The global bundle (about 150 KB) does not fit the 8,192-byte parameter limit; the script refuses an oversized value before touching the database.
- `CLOUD_CONSOLE_READER_ROLE` must follow the [reader login](../../../../../docs/cloud-console-read-contract.md#reader-login) naming rule.

The script checks the endpoint, takes the rotation lock, checks the parameter, key and value size, generates a password, runs `cloud-console-reader.sh`, writes `{"connectionString", "ca"}` as a SecureString with the reader key, releases the lock, and prints the new parameter version. It prints no secret. Without `--rotate` it refuses to replace an existing parameter.

> [!IMPORTANT]
> Postgres keeps one password per role. During a rotation, new console connections for that tier fail until the console reads the new parameter version (it checks at most once a minute). Existing connections keep working. Rotate one tier at a time.

Only provision and rotate through this script. `cloud-console-reader.sh` alone does not take the lock.

## The rotation lock

Two runs for the same role could change the password and write SSM in opposite orders, leaving SSM with a password the database rejects while both report success. The lock prevents that.

- The lock is the SSM String parameter `/cloud-console-reader-rotation-lock/<reader role>`, in the RDS instance's account and region.
- A run creates it only if absent. A second run stops before changing anything and prints the holder: token, operator ARN, host, process id, temporary directory and start time.
- The lock never expires. The script removes it when:
  - a check fails, or the run is interrupted before `cloud-console-reader.sh` starts;
  - `cloud-console-reader.sh` exits 3 (refused before running `psql`);
  - the SSM write succeeds.
- In every other case (another exit status, a later interruption, a failed or unknown SSM write, a killed process) the password and stored credential may not match, so the lock stays and the script prints its token.
- The script deletes the lock with one request and no retry: a retried delete could remove a lock another run took in between.

### Recover a stale lock

Removing the lock is a coordinated recovery. Never remove it while a run for this reader may still write.

1. Read the lock (credentials for the database's account, in its region):

   ```sh
   aws ssm get-parameter --name /cloud-console-reader-rotation-lock/<reader role> --query Parameter.Value --output text
   ```

2. Agree on one operator to recover. Nobody else runs the script for this tier until step 6 is done.
3. Make sure the holder's run is over:
   - on the host named in the lock, the script, `cloud-console-reader.sh` and its `psql` have exited (killing the script does not stop its children);
   - `pg_stat_activity` shows no administrator session left from the run;
   - CloudTrail shows a result for every `PutParameter` and `DeleteParameter` by the lock's operator ARN since its start time.

   Elapsed time or session expiry does not prove nothing is in flight. If you cannot check the host, revoke the holder's AWS sessions (IAM "Revoke active sessions", or the Identity Center equivalent), and continue only if the team accepts the remaining risk.
4. On that host, delete the directory named by the lock's `workDir`. A killed run leaves it behind, and its `put-parameter.json` holds the new credential. Delete only that directory, and only after step 3.
5. Read the lock again. If it still holds the token from step 1, delete it with exactly one request. If the response is lost, read the lock; never delete a lock with another token.

   ```sh
   AWS_MAX_ATTEMPTS=1 aws ssm delete-parameter --name /cloud-console-reader-rotation-lock/<reader role>
   ```

6. Run the script at once: with `--rotate` if the credential parameter exists, without it otherwise. Check that the version it prints is the newest in `aws ssm get-parameter-history --name <parameter>`.

## Checks before the console enables a tier

Record the results, without secret values:

- Only the console task role can assume the reader role; another role in either account is denied.
- The reader role cannot read another parameter or decrypt outside SSM.
- A tier task role, the bastion role and the staging plan role cannot decrypt the reader parameter.
- The parameter's `KeyId` is the reader key.
- The reader login connects with verified TLS and can select only from the view; everything else is denied, as listed in [Reader login](../../../../../docs/cloud-console-read-contract.md#reader-login).
