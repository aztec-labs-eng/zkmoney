# Central cloud-console deployment

This Terraform root deploys one console for all configured data environments. It is independent of the ingest tier roots. It uses selected existing subnets/VPC routing, creates a dedicated CloudFront distribution, ALB, private ECS service, task role, ECR repository and short-lived OAuth transaction table, and points one DNS host at the edge. Authentication is in the API; there is no ALB OIDC action or Cognito pool.

The infrastructure owner supplies the actual host, zone, regional ALB certificate, us-east-1 edge certificate, central VPC/subnets, image tag and verified private database destination ranges. Inspect deployed ranges first: checked-in defaults overlap at `10.0.0.0/16`. This module deliberately creates no speculative peering or public RDS route. Configure routed connectivity only for non-overlapping ranges; otherwise supply an approved private endpoint or address-translation design. Verify DNS, certificate identity, return routes, destination identity and port 5432 access independently for each environment.

Task ingress is restricted to the ALB security group. The ALB accepts HTTPS from the managed CloudFront origin prefix list, and its forwarding rule also requires a private origin header. Direct origin requests receive 404. Cookies, callback parameters, Origin and CSRF headers are forwarded. Caching and request access logs are disabled; use the API's fixed audit events. Confirm that external logging/WAF/audit systems do not capture callback secrets, search terms or reports.

Google, session and database secret values are not stored in Terraform. The origin-gate secret is a sensitive Terraform input and requires encrypted, access-controlled state. Set these SecureString parameters under `/cloud-console/`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_KEYS`, `CURSOR_KEY`, and `ENVIRONMENTS`. Use the API README for exact JSON formats. Supply their KMS key ARNs through `kms_key_arns`. The task can read only these exact central paths and explicitly configured local reader paths. For a different AWS account, instantiate `../modules/cloud-console-reader-access` there with the exact console task-role trust, reader parameter and KMS key, then add its ARN to `reader_role_arns` and the environment registry. It grants GetParameter and SSM-scoped decrypt for that one parameter.

Create one Google web OAuth client with exact callback `https://<host>/auth/google/callback` and scopes `openid email`. The Workspace administrator confirms hosted domain `aztec-labs.com`, app access and MFA, and chooses Internal consent if the Google Cloud project belongs to the Workspace organization. Do not request refresh tokens. The application validates the hosted-domain claim independently of the consent audience or login hint.

Initialize this root with the team's encrypted S3 backend configuration, then validate and review the plan using owner-supplied values:

```sh
terraform init -backend-config=/secure/path/cloud-console-backend.hcl
terraform validate
terraform plan -var-file=/secure/path/cloud-console.tfvars
```

Leave `deployment_ready=false` during bootstrap: the service exists with zero tasks. This is a deployment prerequisite flag, not environment selection. Configure the GitHub `cloud-console` environment with `AWS_DEPLOY_ROLE_CLOUD_CONSOLE` and `CLOUD_CONSOLE_REGION`, using a deploy role scoped to the console ECR/ECS resources and required task-role PassRole grants. The `Deploy cloud-console` workflow first runs the API, database and frontend checks, builds both bundles from the same commit, and publishes one immutable image. Its default build-only mode supports initial provisioning. Set the reviewed image tag and `deployment_ready=true` only after secrets, Google access and private paths are ready. The service ignores changes to `desired_count` after creation, so the App Auto Scaling minimum changing from zero to `replicas` starts tasks when `deployment_ready` becomes true. Later workflow runs can roll the enabled service. They never deploy an ingest tier or remove workers.

Terraform owns the image selected in this root. After a workflow image rollout, update the owner-maintained `image_tag` input to that deployed source SHA before the next apply. An outdated input would otherwise roll the image back. Record a known-good console image separately from the ingest rollback image with forwarding removed.

Start with staging enabled in the server registry and production disabled. Enable production only after its provenance, reader permissions, TLS/routing and authenticated-read checks pass. The reader uses three connections per environment per replica; budget that total alongside ingestion and maintenance before raising the bounded replica count. Database outages remain local to an environment; the shared API and Google identity service are common dependencies.

`terraform init -backend=false`, `terraform validate` and the mocked `terraform test` plan need no deployed values. They validate configuration behavior; an actual AWS plan, origin-path test, Google sign-in and per-environment submission/read/rotation evidence remain rollout requirements. See the cloud-console API README and the Phase 5 operations runbook for staff and cutover procedures.
