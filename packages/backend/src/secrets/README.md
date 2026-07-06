# Backend secrets loader

AWS SSM Parameter Store integration for the backend. Per-key SecureString
parameters; the loader walks `GetParametersByPath` over `/common/` and the
service-specific path, then merges them into `process.env`.

## Naming convention

```
/obsidion/<env>/common/<KEY>     ← shared across services (write once)
/obsidion/<env>/<service>/<KEY>  ← service-specific
```

- `<env>` is the deployment **tier**, one of `dev`, `staging`, `prod`. The
  tier is orthogonal to the L2 network the services point at.
- `<service>` is a slug like `bridge-relayer` or `email-registry-jwk`.
- `<KEY>` is the env-var name (e.g. `RELAYER_PRIVATE_KEY`).

Each parameter is a `SecureString`; its `Value` is the env-var value
verbatim (NOT a JSON blob). Service-path values override common-path
values when both define the same key.

## Per-namespace key inventories

| Path                                    | Consumer                  | Keys                                                               |
| --------------------------------------- | ------------------------- | ------------------------------------------------------------------ |
| `/obsidion/<env>/common/`               | every loader-aware service | `L1_RPC_URL`, `ADMIN_SECRET_KEY`                                  |
| `/obsidion/<env>/deploy/`               | `scripts/deploy.ts` (CI)  | `L1_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY` *(reads ADMIN + L1_RPC from common)* |
| `/obsidion/<env>/bridge-relayer/`       | `bridge-relayer/app.ts`   | `RELAYER_PRIVATE_KEY`, `AZTEC_NODE_URL`, `DATABASE_URL` (rds-bootstrap) |
| `/obsidion/<env>/fees/`                 | `fees/app.ts`             | *(empty after FPC refactor 0eb2285e2 — sponsor-zk is on-chain)*    |
| `/obsidion/<env>/email-registry-jwk/`   | `email-registry-jwk-cron` | *(none; reads ADMIN_SECRET_KEY from common)*                       |
| `/obsidion/<env>/ens-gateway/`          | `ens-gateway/app.ts`      | `GATEWAY_SIGNER_PRIVATE_KEY`, `RESOLVER_ADDRESS`, `ROLLUP_ID`, `APP_ATTEST_ENABLED`, `DATABASE_URL` (rds-bootstrap) |
| `/obsidion/<env>/account-service/`      | `account-service/app.ts`  | `OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN`, `OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN`, `OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN`, `OXIDE_ACCOUNT_REGISTRY`, `OXIDE_ACCOUNT_FACTORY`, `OXIDE_ACCOUNT_PAYMASTER`, `OXIDE_ACCOUNT_L1_RPC_URL`, `OXIDE_ACCOUNT_CHAIN_ID`, `DATABASE_URL` (rds-bootstrap) *(operator keys are KMS arns in staging/prod — §4.7 custody; raw `*_PRIVATE_KEY` is dev/IS_TEST_MODE only)* |
| `/obsidion/<env>/email-registry/`       | `email-registry/app.ts`   | `DATABASE_URL` (rds-bootstrap)                                     |
| `/obsidion/<env>/mailgun-deliver/`      | `mailgun-deliver` Lambda  | `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_FROM`                |
| `/obsidion/<env>/compose/`              | dev-tier deploy workflow  | DB passwords + `OBSIDION_SECRETS_SOURCE`/`OBSIDION_TIER`/`AWS_REGION` |

## Runtime usage (long-lived services)

```ts
import { loadSecretsIntoEnv } from "../../src/secrets/index.js"

await loadSecretsIntoEnv({ environment: "staging", service: "bridge-relayer" })
// process.env now has: RELAYER_PRIVATE_KEY, AZTEC_NODE_URL (from /staging/bridge-relayer/)
//                      L1_RPC_URL, ADMIN_SECRET_KEY (from /staging/common/)
```

Set `OBSIDION_SECRETS_SOURCE=aws` to fetch; default (`env` or unset) reads
from `process.env` / `.env` directly so local dev keeps working.

The loader does two `GetParametersByPath` calls (common + service), merges
with service overriding common, and sets each key into `process.env`.

## CI usage (GitHub Actions)

The deploy workflow assumes an OIDC-authenticated AWS role with
`ssm:GetParameter` on the parameter ARNs and `kms:Decrypt` (scoped via
`kms:ViaService = ssm.<region>.amazonaws.com`). Per-key fetches:

```yaml
- name: Fetch deploy parameters
  run: |
    fetch() {
      v=$(aws ssm get-parameter --name "$1" --with-decryption \
        --query Parameter.Value --output text)
      echo "::add-mask::$v"
      echo "$2=$v" >> "$GITHUB_ENV"
    }
    fetch /obsidion/${{ inputs.environment }}/common/ADMIN_SECRET_KEY ADMIN_SECRET_KEY
    fetch /obsidion/${{ inputs.environment }}/common/L1_RPC_URL       L1_RPC_URL
    fetch /obsidion/${{ inputs.environment }}/deploy/L1_PRIVATE_KEY    L1_PRIVATE_KEY
```

`add-mask::` keeps values out of logs.

## IAM role policy (sketch)

Each consumer's IAM grants both `/common/*` and its own service path:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"],
      "Resource": [
        "arn:aws:ssm:eu-west-2:<account>:parameter/obsidion/<env>/common/*",
        "arn:aws:ssm:eu-west-2:<account>:parameter/obsidion/<env>/<service>/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "kms:Decrypt",
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "kms:ViaService": "ssm.eu-west-2.amazonaws.com"
        }
      }
    }
  ]
}
```

Prod (mainnet network) is gated behind a separate role with a separate
trust policy (only the `environment: prod` GH Actions environment can
assume it, with required reviewers).

## Rotation

- Rotate one key at a time:
  ```sh
  aws ssm put-parameter --overwrite \
    --name /obsidion/<env>/<service>/<KEY> \
    --type SecureString \
    --value <new-value>
  ```
  Shared keys (e.g. `L1_RPC_URL`) live under `/common/` — rotate once.
- Then redeploy / restart consumers so the loader picks up the new value.
- Per-key version history: `aws ssm get-parameter-history --name /obsidion/<env>/<service>/<KEY>`.
- Old/leaked values must be invalidated at the source (e.g. revoke the L1
  EOA, rotate the Alchemy key in the Alchemy console).
