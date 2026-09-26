# cloud-console-reader

Reader access to one tier's report database for the cloud-console. The console runs in its own repository and reads reports through the restricted `cloud_console_error_reports` view. This module gives the console task role a way to read the reader credential for this tier, and nothing else. `app-tier` creates it only when `cloud_console_reader` is set.

## What it creates

- IAM role `<name_prefix>-cloud-console-reader`. Its trust policy names one principal: the exact console task role ARN. Its policy allows `ssm:GetParameter` on one parameter ARN and `kms:Decrypt` on the reader key through SSM for that parameter only.
- A customer-managed KMS key with rotation enabled, and alias `alias/<name_prefix>-cloud-console-reader`.
- Outputs: `role_arn`, `parameter_arn`, `kms_key_arn`, `kms_key_alias`, and `registry_entry`. `registry_entry` holds the provider-owned fields of the console `ENVIRONMENTS` entry: `id`, `label`, `reportEnvironment`, `region`, `parameter` and `roleArn`. The console owner adds `enabled`.

It does not create the SSM parameter, the database login or any network path to RDS. An operator writes the parameter value with `iac/scripts/cloud-console-reader-secret.sh`, so the value never enters Terraform state. `iac/scripts/cloud-console-reader.sh` creates the database login.

## Access model

| Principal | Access |
| --- | --- |
| Console task role (exact ARN) | `sts:AssumeRole` on the reader role. The console repository grants this on its own side. |
| Reader role | `ssm:GetParameter` on the parameter; `kms:Decrypt` through SSM with the parameter's encryption context. |
| Account principals (IAM-delegated) | Key administration, and `kms:Encrypt`/`kms:GenerateDataKey` through SSM for this parameter only. No `Decrypt`, `ReEncrypt` or `CreateGrant`. |

Every ECS task role in the tier has `kms:Decrypt` on `*` through SSM. The key policy therefore does not delegate `Decrypt` to IAM, and only the reader role can decrypt the credential. `parameter_name` must be outside `/obsidion/`, because the shared ECS execution role, the bastion and the staging plan role can read every parameter under `/obsidion/*`. The staging plan role can still describe the key during pull-request plans.

The console reads through the reader role even when it runs in the same account as the database. The key policy then names a single reader principal, and every registry entry has the same shape.

Assumptions:

- IAM rejects a trust policy that names a role that does not exist, so apply this module only after the console task role exists.
- IAM stores the trusted principal as the role's unique id. If the console deletes and recreates its task role, the trust no longer matches and the console cannot assume the reader role. Reapply this module after any such change.
- Tier administrators can change the key policy and IAM, so they can grant themselves access. This module limits the access of routine principals, not of administrators.
- The console assumes the role with `RoleSessionName=cloud-console` for 900 seconds. The module does not check the session name.

## Enabling

`iac/zkmoney-app` does not set `cloud_console_reader` yet. To enable it, pass the console task role ARN from the console repository's applied outputs, and the chosen parameter name, console environment id and label. `report_environment` follows the tier: `staging` for staging and `production` for prod. Network access from the console to RDS is a separate change.

## Writing and rotating the credential

Prerequisites: this module is applied, the report migrations have run on the database, and the operator can reach RDS through the bastion port forward described in `iac/docs/staging-deploy-runbook.md`. The workstation needs `aws`, `jq`, `openssl`, `psql` and `python3`; the script checks for them before its first AWS call.

The operator uses two credentials from their own environment. The script reads neither credential into a file or argument.

- AWS credentials for the tier account that allow `rds:DescribeDBInstances`; `ssm:GetParameter` and `ssm:PutParameter` on the parameter; `ssm:GetParameter`, `ssm:PutParameter` and `ssm:DeleteParameter` on the rotation lock `/cloud-console-reader-rotation-lock/<reader role>`; and `kms:DescribeKey`, `kms:Encrypt` and `kms:GenerateDataKey` on the reader key. The key policy allows the two encryption actions only through SSM for this parameter.
- A Postgres administrator with the privileges listed in [Provisioning a reader](../../../../../docs/cloud-console-read-contract.md#provisioning-a-reader).

```sh
export TIER=staging AWS_REGION=eu-west-2
export READER_PARAMETER=<module input parameter_name>
export READER_KMS_KEY_ID=<module output kms_key_alias>
export VERIFIED_REPORT_ENVIRONMENT=staging
export PGHOST=<RDS endpoint name> PGHOSTADDR=127.0.0.1 PGPORT=<forwarded port>
export PGDATABASE=zkmoney_api PGUSER=<administrator> PGSSLROOTCERT=<regional RDS CA bundle>
export CLOUD_CONSOLE_READER_ROLE=cloud-console-error-report-reader-<database-id>

iac/scripts/cloud-console-reader-secret.sh            # first provisioning
iac/scripts/cloud-console-reader-secret.sh --rotate   # new password for an existing parameter
```

The script first finds the RDS instance whose endpoint is `PGHOST` in the caller's account and region, and checks that its port is `READER_DATABASE_PORT`. It then takes the rotation lock and checks the parameter, the key (in the same account and region) and the size of the value before it changes the database. It generates a password, runs `cloud-console-reader.sh` with it, writes `{"connectionString", "ca"}` as a SecureString with the reader key, and releases the lock. It prints the new parameter version and no secret. Without `--rotate` it refuses to replace an existing parameter.

[Reader login](../../../../../docs/cloud-console-read-contract.md#reader-login) defines the reader role name. `cloud-console-reader.sh` refuses any other name before it produces SQL, and the script then writes nothing to SSM. The script itself checks only that the name uses `[a-z0-9-]`, because it writes the name into the connection URL without encoding.

`PGHOST` must be the RDS endpoint name. The stored connection string uses it, and the console verifies the RDS certificate against it. `READER_DATABASE_PORT` (default 5432) sets the port in the stored connection string.

The CA bundle (`READER_CA_FILE`, default `PGSSLROOTCERT`) is stored with the credential. Use the regional bundle, `https://truststore.pki.rds.amazonaws.com/<region>/<region>-bundle.pem`. For eu-west-2 it holds three roots in 4,572 bytes, and the stored value is about 4.9 KB. The parameter uses Intelligent-Tiering, so it moves to the advanced tier, which allows 8,192 bytes. The global bundle is about 150 KB and does not fit. The script refuses a value over 8,192 bytes.

PostgreSQL keeps one password per role. During rotation, new console connections for this tier fail from the password change until the console reads the new parameter version. The console checks the version at most once a minute. Existing connections continue to work. Rotate one tier at a time, and check that the other tier stays available.

### Rotation lock

Two runs for one role could otherwise change the password and write SSM in opposite orders, and both report success while SSM holds a password the database rejects. Each run therefore holds the String parameter `/cloud-console-reader-rotation-lock/<reader role>` from before its checks until its SSM write succeeds. The lock is stored in the account and region of the RDS instance, so every run for the role uses the same lock whatever `READER_PARAMETER` it names. SSM creates it only if it is absent, and a second run stops before it changes anything and prints the holder: token, operator ARN, host name, process id, temporary directory and start time.

The lock has no expiry. The script removes it when a check fails or the run is interrupted before `cloud-console-reader.sh` starts, when `cloud-console-reader.sh` exits 3 (it refused before starting `psql`), and when the SSM write succeeds. In every other case the password and the stored credential may not match, and the lock stays: `cloud-console-reader.sh` exited with another status, the run was interrupted later, the SSM write failed or its result is unknown, or the process was killed. The script then prints the token. The script deletes the lock with one request and no retry, because DeleteParameter has no condition: a retry whose first attempt had applied could delete a lock that another run took in between. If that delete fails, the lock stays.

A reader whose credential is in SSM is provisioned and rotated only through this script. `cloud-console-reader.sh` alone does not take the lock.

### Stale rotation lock

Removing the lock is a coordinated recovery. Never remove it while a run for this reader may still write.

1. Read the lock with credentials for the database's account and its region: `aws ssm get-parameter --name /cloud-console-reader-rotation-lock/<reader role> --query Parameter.Value --output text`.
2. Agree on one operator to recover. Nobody else runs the script for this tier until step 6 is done.
3. Make sure the holder's run is over. On the host named in the lock, the script, `cloud-console-reader.sh` and its `psql` process have exited; killing the script does not stop its children. `pg_stat_activity` shows no administrator session left from the run. CloudTrail shows a result for every `PutParameter` and `DeleteParameter` call made by the operator ARN in the lock since its start time. No check shows a request that the holder sent but AWS has not yet received, and elapsed time or session expiry does not prove that none exists. If the host cannot be checked, revoke the holder's AWS sessions (IAM "Revoke active sessions", or the IAM Identity Center equivalent) so that AWS denies requests signed with them once the revocation has propagated, and continue only if the team accepts that residual.
4. On the host named in the lock, delete the directory named by its `workDir`. A killed run leaves it behind, and its `put-parameter.json` holds the run's new credential. Delete only that directory, and only after step 3.
5. Read the lock again. If it still holds the token from step 1, delete it with one request: `AWS_MAX_ATTEMPTS=1 aws ssm delete-parameter --name /cloud-console-reader-rotation-lock/<reader role>`. If the response is lost, read the lock; never delete a lock with another token.
6. Run the script at once: with `--rotate` if the credential parameter exists, without it otherwise. It takes the lock by the normal create, sets a new password and rewrites the credential. Check that the version it prints is the newest entry in `aws ssm get-parameter-history --name <parameter>`.

## Checks before the console enables this tier

Record the results without secret values:

- Only the console task role can assume the reader role. Another role in either account is denied.
- The reader role cannot read another parameter or decrypt outside SSM.
- A tier task role, the bastion role and the staging plan role cannot decrypt the reader parameter.
- The parameter's `KeyId` is the reader key.
- The reader login can connect with verified TLS and select only from the view. Its other access is denied, as listed in [Reader login](../../../../../docs/cloud-console-read-contract.md#reader-login).
