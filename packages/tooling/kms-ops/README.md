# KMS operator checks

`@obsidion/kms-ops` inspects KMS-backed Ethereum keys and can send a small Sepolia transaction to verify signing. It uses the same `@obsidion/service-runtime` KMS signer as account-service and the L2 deployer. Commands build that dependency before running, so they work after a root `pnpm install` on a clean checkout.

From the repository root, with AWS credentials for the key:

```sh
pnpm --silent --dir packages/tooling/kms-ops address <kms-key-arn-or-id>
SEPOLIA_RPC_URL=https://… pnpm --silent --dir packages/tooling/kms-ops send:sepolia <kms-key-arn-or-id> <to-address> <amount-eth>
```

`address` prints the Ethereum address. `send:sepolia` checks the RPC chain ID before signing or broadcasting, checks the account balance, and prints the transaction hash on stdout. `AWS_REGION` overrides the key ARN's region; a key ID or alias without a region uses `eu-west-2`. The sender uses KMS through the AWS SDK credential chain.

From the repository root, use `packages/tooling/kms-ops/scripts/kms-import-hex.sh` to import a raw private key into the production domainOwner key, or `packages/tooling/kms-ops/scripts/kms-import-material.sh --key-id <key-id> --priv-pem <path>` to import an existing PKCS#8 PEM. Both scripts accept `--region`; the hex command accepts `--key-id` to override its production default.

These commands use an operator's AWS credentials. The running service needs its own `kms:GetPublicKey` and `kms:Sign` grants. `send:sepolia` is a sequential signing check; concurrent transactions from one key require nonce coordination. A BYOK key in `PendingImport` cannot sign until its material is imported.
