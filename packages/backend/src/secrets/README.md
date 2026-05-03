# Backend secrets loader

AWS Secrets Manager integration for the backend. See `index.ts` for the loader and the naming
convention.

## Secret IDs

| Secret ID                                          | Consumer                  | Keys                                                               |
| -------------------------------------------------- | ------------------------- | ------------------------------------------------------------------ |
| `zk_money/<env>/deploy/runtime`                    | `scripts/deploy.ts` (CI)  | `ADMIN_SECRET_KEY`, `L1_PRIVATE_KEY`, `L1_RPC_URL`                 |
| `zk_money/<env>/bridge-relayer/runtime`            | `bridge-relayer/app.ts`   | `RELAYER_PRIVATE_KEY`, `L1_RPC_URL`, `AZTEC_NODE_URL`              |
| `zk_money/<env>/fees/runtime`                      | `fees/app.ts`             | `OBSIDION_FPC_OPERATOR_KEY`, `APP_ATTEST_SIGNING_KEY`, `L1_RPC_URL`|
| `zk_money/<env>/email-registry-jwk/runtime`        | `email-registry-jwk-cron` | `ADMIN_SECRET_KEY`                                                 |
| `zk_money/<env>/ens-gateway/runtime`               | `ens-gateway/app.ts`      | `GATEWAY_SIGNER_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, `L1_RPC_URL` |
| `zk_money/<env>/sender-discovery/runtime`          | `sender-discovery/app.ts` | (TBD; currently no operator key)                                   |

`<env>` is the deployment **tier**, one of `dev`, `staging`, `prod`. The tier is orthogonal to
the L2 network the services point at — staging tier typically deploys against the Aztec testnet,
prod against mainnet, dev against either. See `iac/README.md` for the tier model.

## Runtime usage (long-lived services)

```ts
import { loadSecretsIntoEnv } from "../../src/secrets/index.js"

await loadSecretsIntoEnv({ environment: "staging", service: "bridge-relayer" })
// now process.env.RELAYER_PRIVATE_KEY etc. are populated
```

Set `ZK_MONEY_SECRETS_SOURCE=aws` to fetch; default (`env` or unset) reads from process.env / .env
directly so local dev keeps working.

## CI usage (GitHub Actions)

The deploy workflow assumes an OIDC-authenticated AWS role (see
`.github/workflows/deploy-contracts-*.yml`) with `secretsmanager:GetSecretValue` on the secrets
listed above. Values are pulled into the workflow env by a single step before the deployer runs:

```yaml
- name: Fetch deploy secrets
  id: secrets
  run: |
    aws secretsmanager get-secret-value \
      --secret-id zk_money/${{ inputs.environment }}/deploy/runtime \
      --query SecretString --output text > /tmp/secrets.json
    echo "ADMIN_SECRET_KEY=$(jq -r .ADMIN_SECRET_KEY /tmp/secrets.json)" >> $GITHUB_ENV
    echo "L1_PRIVATE_KEY=$(jq -r .L1_PRIVATE_KEY /tmp/secrets.json)" >> $GITHUB_ENV
    echo "L1_RPC_URL=$(jq -r .L1_RPC_URL /tmp/secrets.json)" >> $GITHUB_ENV
    rm /tmp/secrets.json
```

The actions/deploy steps mark these as masked via `add-mask::` so they don't appear in logs.

## IAM role policy (sketch)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:<account>:secret:zk_money/dev/*",
        "arn:aws:secretsmanager:us-east-1:<account>:secret:zk_money/staging/*"
      ]
    }
  ]
}
```

Prod (mainnet network) is gated behind a separate role with a separate trust policy (only the
`environment: prod` GH Actions environment can assume it, with required reviewers).

## Rotation

- Each secret has a single canonical version. Rotation = update the secret in AWS, then redeploy
  consumers (or restart with the new value). Long-lived services re-fetch on startup only.
- Old/leaked values must be invalidated at the source (e.g. revoke the L1 EOA, rotate the Alchemy
  key in the Alchemy console).
