# Staging account API generations

This root creates a separate API for a fresh staging registry. It uses account `482881544723` in `eu-west-2`. It shares bootstrap network resources and the KMS domain signer. It owns no registry and does not move existing database records.

Bootstrap publishes `/obsidion/staging/facts/account-generations/bootstrap` and a separate SecureString for the origin header. Apply the bootstrap change with an administrator before planning this root. This root creates and changes IAM roles and policies. Every apply and destroy needs a principal with that authority.

Use one S3 state key per generation: `iac/account-generations/<generation>/terraform.tfstate` in `obsidion-tfstate-staging`. Use the default Terraform workspace and the S3 lockfile. Keep saved binary plans, variables and review output in a private directory. They contain the origin header value.

The desired-state caller supplies a digest-pinned image, the profile checksum and version, registration prices, an unused listener priority, and the reviewed bootstrap values. The API uses `account_<generation>` as its database schema. Hyphens become underscores. The API host is `account-gen-<generation>.staging.zk.money`. Test mode is limited to this staging root.

Prepare a new generation with `active_task_definition = null`. This creates its candidate task without a service. Run that exact task with command `node --import tsx src/db/migrate.ts`, the reviewed private subnets and security group, and Fargate capacity. Require success for the complete migration and seed command. Save a new activation plan that sets `active_task_definition` to the candidate ARN. Verify the primary ECS deployment, running image digest and API health identity after apply.

When preparing an update, preserve the current active ARN. The candidate image can change independently. Migrate the candidate, then activate it with a new saved plan. Automatic ECS rollback is disabled because a task rollback does not undo database changes. A failed migration invalidates readiness and can interrupt the generation API until forward repair succeeds.

The task keeps old task definitions when the candidate changes. Retiring a generation requires a separate review of its task revisions, service, DNS, profile and database records. Destroying this root does not delete the database schema.

The staging bootstrap creates an origin secret for account generations. This secret does not depend on the canonical staging origin gate. Each generation uses it for its CloudFront origin header and load-balancer listener condition. The bootstrap still requires the KMS registration signer.
