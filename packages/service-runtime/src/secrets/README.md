# Backend secrets loader

AWS SSM Parameter Store integration for the backend. Per-key SecureString parameters; the loader walks `GetParametersByPath` over exactly one service-specific path and copies those values into `process.env`.

## Naming convention

```
/obsidion/<env>/<service>/<KEY>  ← service-specific
```

- `<env>` is the deployment **tier**, one of `dev`, `staging`, `prod`. The tier is orthogonal to the
  L2 network the services point at.
- `<service>` is a slug like `oidc-jwk-cron` or `account-service`.
- `<KEY>` is the env-var name (e.g. `ADMIN_SECRET_KEY`).

Each parameter is a `SecureString`; its `Value` is the env-var value verbatim (NOT a JSON blob). A value used by more than one consumer is mirrored into each consumer's namespace by `iac/scripts/seed-secrets.sh`; the loader never crosses that boundary.

## Per-namespace key inventories

| Path                                  | Consumer                   | Keys                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/obsidion/<env>/common/`             | deploy-time tooling only   | `L1_RPC_URL`, `AZTEC_NODE_URL`; runtime IAM access remains temporarily authorized for the image-first rollout but the new loader does not read it                                                                                                                                                                                                                                                                                                           |
| `/obsidion/<env>/deploy/`             | `scripts/deploy.ts` (CI)   | `ADMIN_SECRET_KEY`, `FPC_PASSWORD`, optional `AZTEC_NODE_API_KEY`, `L1_PRIVATE_KEY`, `GOOGLE_CLIENT_ID`, `CLAIM_FPC_PASSWORD` _(the ClaimFPC pubkey is not seeded — it resolves from the `services/account-service/domain-owner-key-arn` fact via `GetPublicKey`)_                                                                                                                                                                                               |
| `/obsidion/<env>/oidc-jwk-cron/`      | `oidc-jwk-cron`            | `ADMIN_SECRET_KEY`, `FPC_PASSWORD`, optional `AZTEC_NODE_API_KEY` — consumer-scoped mirrors of the deploy-time sources                                                                                                                                                                                                                                                                                                                                   |
| `/obsidion/<env>/account-service/`    | `account-service/app.ts`   | optional `AZTEC_NODE_API_KEY`, `OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN`, `OXIDE_ACCOUNT_PIMLICO_API_KEY`, `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`, `OXIDE_ACCOUNT_L1_RPC_URL`, `ACCOUNT_RATE_LIMIT_PEPPER`, `DATABASE_URL` (rds-bootstrap) _(the `OXIDE_ACCOUNT_REGISTRY`/`FACTORY`/`CHAIN_ID` params may still exist in SSM but are unread — the profile + oxide manifest supply those values; the domainOwner key is a KMS arn in staging/prod — §4.7 custody; raw `_\_PRIVATE_KEY`s, incl. the self-mode paymaster-signer/bundler keys, are dev/IS_TEST_MODE only; the pepper keys rate-limit counters AND the identity-column HMACs — rotating it resets limiter buckets and orphans stored identity digests until the retention sweeps clear them)\* |

## Runtime usage (long-lived services)

```ts
import { loadSecretsIntoEnv } from "@obsidion/service-runtime/secrets"

await loadSecretsIntoEnv({ environment: "staging", service: "oidc-jwk-cron" })
// process.env now has only the keys under /staging/oidc-jwk-cron/
```

Set `OBSIDION_SECRETS_SOURCE=aws` to fetch; default (`env` or unset) reads from `process.env` /
`.env` directly so local dev keeps working.

The loader walks only `/obsidion/<env>/<service>/` and sets each returned key into `process.env`. During the image-first rollout, task roles retain their previous `/common/` grants so an old image can still restart; the follow-up IAM change removes those grants after every service is running this loader.

## CI usage (GitHub Actions)

The deploy workflow assumes an OIDC-authenticated AWS role with `ssm:GetParameter` on the parameter
ARNs and `kms:Decrypt` (scoped via `kms:ViaService = ssm.<region>.amazonaws.com`). Per-key fetches:

```yaml
- name: Fetch deploy parameters
  run: |
    fetch() {
      v=$(aws ssm get-parameter --name "$1" --with-decryption \
        --query Parameter.Value --output text)
      echo "::add-mask::$v"
      echo "$2=$v" >> "$GITHUB_ENV"
    }
    fetch /obsidion/${{ inputs.environment }}/deploy/ADMIN_SECRET_KEY ADMIN_SECRET_KEY
    fetch /obsidion/${{ inputs.environment }}/common/L1_RPC_URL       L1_RPC_URL
    fetch /obsidion/${{ inputs.environment }}/deploy/L1_PRIVATE_KEY    L1_PRIVATE_KEY
```

`add-mask::` keeps values out of logs.

## IAM role policy (sketch)

During the image-first rollout, each runtime consumer's IAM still grants `/common/*` and its own service path. Once every service is running the service-only loader, the follow-up IAM change removes the common resources and unused actions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:DescribeParameters"],
      "Resource": [
        "arn:aws:ssm:eu-west-2:<account>:parameter/obsidion/<env>/common/*",
        "arn:aws:ssm:eu-west-2:<account>:parameter/obsidion/<env>/<service>",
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

Prod (mainnet network) is gated behind a separate role with a separate trust policy (only the
`environment: prod` GH Actions environment can assume it, with required reviewers).

## Rotation

- Rotate a canonical key first, then each manifest `mirror:` entry in the same maintenance window:
  ```sh
  aws ssm put-parameter --overwrite \
    --name /obsidion/<env>/<service>/<KEY> \
    --type SecureString \
    --value <new-value>
  ```
- Runtime-shared credentials are duplicated intentionally for IAM containment; rotate the canonical value and each consumer mirror together. The seeder and deploy validator compare mirrors without printing their values and fail on missing, stale, or divergent copies.
- Then redeploy / restart consumers so the loader picks up the new value.
- Per-key version history: `aws ssm get-parameter-history --name /obsidion/<env>/<service>/<KEY>`.
- Old/leaked values must be invalidated at the source (e.g. revoke the L1 EOA, rotate the Alchemy
  key in the Alchemy console).
