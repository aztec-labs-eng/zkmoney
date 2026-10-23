---
title: Named wallet deployments within environments
---

# Named wallet deployments within environments

Status: design reference. The named-installation implementation and operator procedure are documented in [Named dev installations](../named-installations.md). The broader revision catalog and environment identity controls below remain the architectural direction; this document is not evidence of a live migration rehearsal.

Make the dev environment a host for named, composed wallet installations that can each exercise a v5-to-v6 migration at one stable browser origin. Deploy a v5 wallet, create real test state, then publish the v6 wallet to that same installation and migrate the existing account and funds. Several independent installations must support this sequence without changing each other's active release or migration history. Each installation owns its backend workloads and data, config streams, and mutable wallet contract instances. Their Oxide components are selected explicitly, with fresh components wherever independent state is required between installations. Use Oxide's separation of environment profiles, component identities, immutable revisions, and composed deployments as the model.

An environment is a logical operating namespace placed in an AWS account; several environments can use the same account. Keep named deployments inside `dev` for the upcoming tests. Add another logical environment when its foundation, L1 identity, deployment policy, or operational lifecycle needs to differ. A new AWS account is a separate decision about trust and infrastructure isolation.

## Required migration rehearsal

The primary acceptance scenario extends the existing single-deployment dev upgrade to any named installation, for example `dev/migration-a`:

1. Deploy a pinned v5 wallet release from `next` to `https://wallet.migration-a.dev.zk.money`, with its v5 profile, backend bindings, and upstream protocol composition.
2. In a persistent browser profile, create an account with a passkey, deposit funds, and establish the test's source state, including Main, Savings, deposits, or open paylinks as applicable.
3. Prepare a pinned v6 release from `v6` for the same installation. Retain the v5 profile snapshot as its migration ancestor and include the pinned v5 source runtime and required source endpoints. Reuse or adopt the account authority needed for continuity within this installation; do not replace it merely to obtain another deployment ID.
4. Publish the v6 application and its matching backend/config bindings at exactly the same HTTPS origin, preserving the passkey RP and the existing browser state. Reload that browser without clearing local storage, IndexedDB, or OPFS, changing browser profiles, or creating a replacement identity.
5. Detect the existing v5 account and source funds, then exercise the v5-to-v6 migration. For different rollups, the frozen-source path is required: before the source freezes, show the retained source balance and wait; after the freeze, use the v5 runtime to read and refund it into the v6 destination. Preserve the existing passkey identity even when the destination derives a different L2 account address.
6. Verify destination settlement, source recovery, and retained migration progress. Exercise reload and interrupted-approval cases, recording the current source adapter's limits. A second installation, `dev/migration-b`, must retain its own origin, profile ancestry, accounts, funds, and chosen generation throughout.

Different origins are useful for independent installations, but opening v5 and v6 on different origins does not satisfy this rehearsal. The wallet generation, branch, rollup, and protocol composition are release properties; none determines the installation's origin, RP, or stable target ID. The October 22 dev cutover reported by the user is the operational precedent. This plan makes that sequence repeatable for named installations; it does not claim another live migration was run during this design review.

## Oxide source baseline

The Oxide branch snapshots reviewed on October 23, 2026 are [`main` at `294084ab88584375b18ea613207b65b39d651a3f`](https://github.com/aztec-labs-eng/oxide/tree/294084ab88584375b18ea613207b65b39d651a3f) and [`next` at `7e8057c67466d88de5ca75fd3414a4f77b8211bd`](https://github.com/aztec-labs-eng/oxide/tree/7e8057c67466d88de5ca75fd3414a4f77b8211bd). The latest wallet branches were fetched separately for the migration scenario:

| Wallet branch | Source snapshot | Role and existing support |
| --- | --- | --- |
| `next` | [`adc51be6fd82365f21f6347d6864cf060ffb8039`](https://github.com/aztec-labs-eng/obsidion-wallet/tree/adc51be6fd82365f21f6347d6864cf060ffb8039) | v5 starting release; Oxide pin `20fcd809361ad16497f28f5fe922351cb21318be` |
| `v6` | [`500d2b69c07cd621ffced735aa64980ff7be415f`](https://github.com/aztec-labs-eng/obsidion-wallet/tree/500d2b69c07cd621ffced735aa64980ff7be415f) | v6 destination; Oxide pin `a68f12206fa34f91064a673605c9382ede3f3bfb`, schema 4/5 reader, immutable profile lineage, and pinned v5 source runtime |

The latest v6 branch already carries the [profile-lineage publication path](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/.github/scripts/publish-manifest.sh), the [lineage resolver](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/packages/config-client/src/walletProfile.ts), and [`generation-v5`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/packages/generation-v5/README.md). It also selects the v6 backend profile on dev and passes RPC authentication to retired rollups. Generalize those capabilities by named installation instead of designing them as missing v6 features. These are source snapshots; they do not establish which exact artifacts were deployed during the reported cutover.

| Area | Oxide main | Oxide next | Wallet consequence |
| --- | --- | --- | --- |
| Environment profiles | Account, region, root state, domain, catalog and secret namespace, L1 identity, allowed refs | Same separation; `dev`, `devnext`, and `v6-dev` all select the dev AWS account with distinct state and namespaces | Account identity and environment identity have a many-to-one relationship |
| Components and composition | Separate bridge, fleet, channel, accounts, name-core, resolver operator, and relayer records; a deployment composes exact revisions | Adds bridge factories, forwarding tables, and features; an app composes several token bridges | Compose independently owned components rather than cloning an entire environment |
| Revisions | Immutable records addressed by digest, a previous-record link, fixed identity fields, and conditional current pointers | Same contract, with more dependency types | Separate stable identity, immutable revision, and mutable selection |
| ClaimFPC | Salt derives from environment and bridge ID; class and password come from environment inputs | Bridge seed explicitly carries class ID, salt, and password hash; a change can replace funding periphery while retaining the Portal | Independent provisioning already has an upstream path; coordinate it rather than inventing another local derivation |
| Public manifests | Schema 4, one flat Portal entry per deployment | Schema 5, multiple bridges within a deployment; retained bridges can occur in multiple entries | Treat manifest schema and protocol generation as explicit compatibility requirements |
| Toolchain | Aztec 5.2.0 | Aztec 6.0.0 | Adopt the environment model separately from the protocol and SDK migration |

The environment examples are concrete: [`main`'s `v5-dev` profile](https://github.com/aztec-labs-eng/oxide/blob/294084ab88584375b18ea613207b65b39d651a3f/environments/profiles/v5-dev.json) and [`next`'s `devnext` profile](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/environments/profiles/devnext.json) use the same AWS account as `dev`, with their own root-state keys, catalog prefixes, and manifest domains. L1 identity includes chain ID, genesis hash, Aztec Registry address, and Registry code hash. L2 selection belongs to the component: the deployer resolves its rollup through that Registry and verifies that the node serves the expected chain and rollup. See [`environment.ts`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/lib/environment.ts) and [`l2.ts`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/lib/l2.ts).

Both branches' [deployment models](https://github.com/aztec-labs-eng/oxide/blob/294084ab88584375b18ea613207b65b39d651a3f/deployer/docs/deployment-model.md) use the same record and composition principles. The [`next` model](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/docs/deployment-model.md) is the destination for multi-token composition; its concrete bridge and forwarding-table behavior is not part of the wallet's current v5 integration.

## Identity model

| Concept | Meaning | Example |
| --- | --- | --- |
| Environment | Logical namespace with AWS placement, L1 identity, deployment permissions, domain, and shared foundation | `dev`, placed in the dev AWS account |
| Deployment | A stable wallet installation whose origin, RP, and history survive application and protocol generation changes | `migration-a`, first running v5 and then v6 |
| Target | The address of one installation, resolved independently of its active wallet generation | `dev/migration-a` |
| Component identity | A named runtime, contract group, or upstream app that can evolve within fixed identity rules | Wallet contracts A; Oxide accounts `acc-qa-a` |
| Revision | Immutable record of a component's effective facts and dependencies | A digest plus its verified record |
| Release | An immutable composition of exact component revisions, generation, and migration ancestry deployed to a target | v5 source release or v6 destination release of `dev/migration-a` |
| Network and protocol binding | Verified L1/L2 identity and the selected Oxide app composition | Oxide environment, deployment ID, revision digest, and supported public manifest reference |

The wallet deployment ID survives updates and rollbacks. A branch or PR can supply the code for a deployment, but neither becomes its identity. A release belongs to a target; promoting a source commit to another target resolves that target's endpoints, secrets, and contract bindings again. Wallet IDs and Oxide `dep-*` IDs are separate namespaces. A wallet installation can move to a new upstream protocol deployment through an explicit migration that retains the source bindings needed to recover earlier state.

Isolation applies between installations; continuity applies between generations of one installation. Allocate fresh accounts and other state for installation B when it must be independent of A. Within A's v5-to-v6 transition, deliberately preserve or adopt the upstream accounts required by the migration, retain both generations' state, and record the source/destination relationship. A branch switch must not trigger cleanup or another registration as if A were a newly created installation.

```mermaid
flowchart TB
  dev["Environment: dev"]
  foundation["Shared AWS foundation"]
  a["Target: dev/migration-a<br/>Stable origin and passkey RP"]
  b["Target: dev/migration-b<br/>Independent origin and state"]
  ar["Active wallet: v5 to v6<br/>Preserve browser and backend state"]
  br["Active wallet: v5<br/>Independent control installation"]
  ap["A's v5 source and v6 destination<br/>Immutable migration ancestry"]
  bp["B's own Oxide composition"]
  chain["Shared Aztec testnet and Sepolia"]
  dev --> foundation
  dev --> a
  dev --> b
  a --> ar
  b --> br
  ar --> ap
  br --> bp
  ap --> chain
  bp --> chain
```

`dev`, `staging`, and `prod` remain compatibility aliases for `dev/default`, `staging/default`, and `prod/default`. Staging keeps its canonical rehearsal deployment, and production keeps its protected release path. Additional deployments start in dev.

## Composition and revision rules

Start with four wallet-side records: the web bundle and proxy release, the backend runtime and data bindings, the wallet contract group, and the selected upstream Oxide app composition. Each record has a stable identity, verified effective facts, dependency references, and an immutable revision digest. The wallet release composes their exact revisions. Oxide remains the authority for its internal bridge, accounts, name-core, resolver, channel, factory, and fleet records; the wallet records their selected upstream composition rather than implementing a second Oxide deployer.

Use Oxide's dependency rules: an exact link requires a particular revision, an identity link accepts revisions of a component with the same fixed identity, and a fixed field or dependency cannot change under its existing ID. An independently versioned record must have a clear reason to exist; split the initial wallet groups further only when independent updates require it. See the checks in [`unit_record.ts`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/lib/unit_record.ts).

For example, rebuilding an identical bundle publishes no new component revision merely because the commit or timestamp differs. A new backend image produces a backend revision and a new wallet composition while preserving the database identity. An incompatible contract configuration requires a new contract identity. A new wallet origin or passkey RP requires a deliberate identity transition. A protocol move requires a migration plan rather than treating a different Portal as another build of the same state.

Oxide's own deployment identity rules also differ across the branches. On `main`, the deployment stays bound to its bridge and, once added, channel. On `next`, an app stays bound to its accounts; bridge rows can be added but existing bridges cannot leave or move under that deployment ID. A wallet must honor the selected generation's rules rather than infer equivalence from a shared label or source SHA. The [`next` composer](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/composer/compose_deployment.ts) enforces those relationships.

## Current boundaries

The existing implementation couples environment and deployment identity in several places:

| Surface | Current behavior | Required extension |
| --- | --- | --- |
| [`targets/`](../../targets/README.md) and [`deployctl`](../../scripts/deployctl) | A target file selects one account, network, and SSM prefix | Resolve environment metadata and a named deployment into one validated target |
| [`environment.tf`](../../iac/zkmoney-app/environment.tf) and [`ssm-facts.tf`](../../iac/zkmoney-app/ssm-facts.tf) | One app tier, service namespace, and facts subtree per environment | Separate foundation ownership from deployment resources and facts |
| [`tf.sh`](../../iac/scripts/tf.sh) and [`tf-apply.sh`](../../.github/scripts/tf-apply.sh) | One app state key per environment | Independent state and local Terraform data directories per deployment |
| [`publish-manifest.sh`](../../.github/scripts/publish-manifest.sh) | Profile identity is `<target>-<generation>`; one generation stream per config store | Give each deployment its own profile identity, store, and promotion pointer |
| [Latest v6 backend profile selection](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/iac/zkmoney-app/environment.tf) | Dev selects `v6` through an environment-level Terraform condition | Derive profile generation and expected ID from the selected installation release, so A can run v6 while B still runs v5 |
| [`service-runtime` secrets](../../packages/service-runtime/src/secrets/index.ts) | Secret paths are reconstructed from a fixed environment enum | Accept a validated deployment namespace while retaining environment policy |
| [`L2 deployer`](../../packages/tooling/l2-contracts-deployer/src/deploy.ts) | Ordinary contract salt depends on the version slot; ClaimFPC uses the Oxide pin | Add deployment identity to ordinary instance derivation and validate ownership of shared protocol bindings |
| [`deployStateDir.ts`](../../packages/tooling/l2-contracts-deployer/src/deployStateDir.ts) and [`contracts-deploy.sh`](../../.github/scripts/contracts-deploy.sh) | Local resume files are keyed by network; S3 separates them through the tier's bucket | Scope both local and remote resume state by target and chain identity |

Existing PR previews isolate the wallet bundle and browser origin while using staging or production backends and contracts. They remain useful for UI testing, but do not provide the requested backend and contract isolation. A full deployment can be associated with a PR through lifecycle metadata.

## Resource ownership

The environment selects its AWS account and owns its DNS namespace, VPC, NAT, shared ECS cluster, shared ALB, image repositories, and RDS instance. A deployment owns its ECS services and task families, scheduled jobs, routing rules, wallet hosting and service proxy, config store, database roles and databases, workload signing permissions, secrets, logs, and contract instances. The foundation publishes the inputs deployments need; deploying one wallet does not apply the foundation. Distinct logical environments in the same account must also have distinct resource names and state; account equality does not grant permission to reuse another environment's resources.

Sharing an RDS instance is compatible with separate application databases and credentials. Provision one database and role per service per deployment, restrict access to sibling databases, and run migrations against only the selected database. Shared database capacity, ALB capacity, AWS quotas, and testnet availability remain common failure domains. This is isolation for trusted development workloads; a separate AWS account is appropriate when a test requires a different trust or infrastructure boundary.

Use the following names for a new target such as `dev/qa-a`:

| Surface | Example |
| --- | --- |
| Wallet origin and passkey RP | `https://wallet.qa-a.dev.zk.money`, RP `qa-a.dev.zk.money` |
| Backend and config origins | `account.qa-a.dev.zk.money`, `api.qa-a.dev.zk.money`, `cdn.qa-a.dev.zk.money` |
| Resource prefix | `obsidion-dev-qa-a` |
| SSM facts | `/obsidion/dev/deployments/qa-a/facts/*` |
| Service secrets | `/obsidion/dev/deployments/qa-a/<service>/*` |
| Database and role | `dev_qa_a_account_service`, `dev_qa_a_zkmoney_api` |
| Terraform state | `iac/envs/dev/deployments/qa-a/terraform.tfstate` |
| Profile ID | `dev-qa-a-v5` |
| Profile URL | `https://cdn.qa-a.dev.zk.money/profiles/v5/current.json` |
| Private deploy resume objects | `installations/dev-qa-a/<generation>/<rollup>/<network>/state.json` and the matching bootstrap record |

Validate bounded deployment slugs before deriving names, including the length limits of each destination. Allocate shared ALB rule priorities through the deployment registry so independently applied states cannot select the same priority. Task roles read only their deployment's service secrets and explicitly granted foundation facts. Scope inputs by environment, L2, or workload: shared policy and foundation facts belong to the environment; node URLs belong to the verified rollup; database credentials and workload keys belong to a named deployment. This follows Oxide's explicit parameter scopes in [`aws_param_helpers.ts`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/lib/aws_param_helpers.ts), while retaining the wallet's existing SSM secret storage model.

Each installation gets a config bucket and origin initially, with both `/profiles/v5/...` and `/profiles/v6/...` streams retained under that same config origin. Switching the active wallet release does not replace the config store or its historical objects. This preserves the `/profiles/<generation>/<version>.json` and `/artifacts/<generation>/...` layout: [`artifactManifest.ts`](../../packages/config-client/src/artifactManifest.ts) derives artifacts from the origin root. Adding a deployment path prefix alone would break artifact loading.

## Contract and identity isolation

Ordinary wallet contract instances need deployment identity in their address derivation, independently of the existing version slot. Two deployments using the same source and version must derive distinct mutable instances; repeating a deploy to the same target must remain idempotent. Preserve the existing derivation for legacy default deployments. Contract classes and artifact blobs may be shared because identical code does not create separate mutable state. User accounts and paylinks continue to derive their instances through their own protocol rules; a hosting name does not itself separate those identities.

ClaimFPC is the critical exception. The current deployer uses the pinned Oxide entry's `fpcBeneficiarySalt` and verifies that the resulting instance equals `fpcBeneficiary`. Its one-shot configuration binds the registry, name portal, factory, and domain-owner public key. An arbitrary new salt, password, or signer cannot create a second compatible instance behind the existing funding binding. See [`claimFpcPin.ts`](../../packages/tooling/l2-contracts-deployer/src/claimFpcPin.ts) and [`deploy.ts`](../../packages/tooling/l2-contracts-deployer/src/deploy.ts).

The L1 name registry and registration controller also come from the pinned Oxide deployment, as resolved by [`profileBoot.ts`](../../packages/backend/account-service/src/profileBoot.ts). Separate backend databases cannot make name registration, account metadata, or sponsorship independent when those on-chain resources are shared.

Oxide already supports distinct instances of these components. On `main`, [`unit_salt.ts`](https://github.com/aztec-labs-eng/oxide/blob/294084ab88584375b18ea613207b65b39d651a3f/deployer/src/lib/unit_salt.ts) and [`derive_claim_fpc_address.ts`](https://github.com/aztec-labs-eng/oxide/blob/294084ab88584375b18ea613207b65b39d651a3f/deployer/src/bridge/derive_claim_fpc_address.ts) derive the ClaimFPC salt from the environment and bridge ID, including at the v5 wallet's vendor pin. On `next`, the bridge seed supplies its ClaimFPC class ID, salt, and password hash. Changing that selection deploys a new FPC funder and withdrawal executor while keeping the Portal; an app also updates its forwarding table, name-core, and operator. See [`prepare_bridge_inputs.ts`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/bridge/prepare_bridge_inputs.ts) and the [ClaimFPC change procedure](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/docs/changing-a-deployment.md#claimfpc-of-a-bridge). Provision through those upstream workflows and deploy the wallet's ClaimFPC at the resulting pin.

For the upcoming independent deployments, select upstream components according to the state they own:

| Upstream component | Isolation or reuse rule |
| --- | --- |
| Accounts | Fresh `acc-*` for independent names, metadata, and account factory state. Reusing an accounts ID intentionally shares that state |
| Name-core and resolver operator | Fresh `nc-*` and `rop-*` for independent registration rules, resolver state, gateway, and watcher |
| Bridge and ClaimFPC binding | Fresh bridge and ClaimFPC for independent token/Portal limits and sponsorship. Reconfiguring a shared bridge's funder changes a shared dependency |
| Forwarding table on next | Fresh `ftb-*` when independently changing token routes or fees; it is part of the selected upstream app |
| Channel | Share only when the suite accepts a common executor and broadcaster; require the same verified L2 |
| Bridge factory and fleet on next | Reuse only when factory identity, PCR0, L2, and Portal derivation permit it; a fleet must serve that factory |
| Relayer | May discover and serve several deployments from the environment manifest, subject to its L2 and selection policy |

There is an important `next` limit on inexpensive cloning: its PortalFactory derives a Portal from the underlying token and caps, not from the bridge's label. Two new bridge IDs with the same factory, token, and caps predict the same Portal. If a test needs two distinct Portals with identical settings, provision distinct factory identities, with compatible fleets, instead of changing economic parameters to force another address. See [`prepare_bridge_inputs.ts`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/bridge/prepare_bridge_inputs.ts) and [deployment setup](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/docs/deployment-setup.md). Distinct labels and catalog records alone cannot prove contract isolation.

The validator compares actual addresses, chain identities, and authorities across the selected components. An Oxide accounts seed can adopt existing contracts, so even a fresh accounts ID does not necessarily mean fresh state. Reserve adoption for explicit continuity or migration cases; use newly deployed accounts for isolation tests. Shared environment owner and funding keys are operational authorities, not independently scoped wallet credentials. Each account-service signer must match its selected accounts' authorized domain owner; obtain per-accounts signer support upstream if distinct signer custody is required within one Oxide environment.

A deployment may explicitly consume a shared protocol binding for tests that accept shared names, account state, and sponsorship. Record that reduced isolation in its descriptor and test capabilities. Such a deployment does not satisfy a suite that requires independent registration or sponsorship state. Another AWS account pointing at the same binding has the same on-chain limitation.

Give independently configured wallet contracts their own workload admin and funding credentials, with domain-owner access authorized by the selected protocol binding. Keep shared operator keys out of routine wallet workload tasks. A database reset must never imply that its on-chain names, notes, accounts, or sponsorship have been reset; replacing those requires a fresh binding or instance generation.

Distinct wallet origins separate browser storage between installations. Distinct passkey RPs separate credentials between sibling deployments, whereas the existing `dev.zk.money` RP would intentionally share a credential scope. Within one installation, v5 and v6 must keep the same origin and RP; generation-specific PXE stores coexist under that origin, and the upgrade must preserve compatible identity and key material instead of deleting it. Add a validated deployment RP policy to `@obsidion/passkey-web` and its build assertions; the current fixed environment map rejects a new per-deployment RP. Keep production's approved RP policy intact. This follows WebAuthn's [RP ID scope rules](https://www.w3.org/TR/webauthn-3/#relying-party-identifier).

## Configuration and operations

Keep AWS placement and environment policy in the existing `targets/<environment>.json` descriptors, extending them toward Oxide's environment profile shape. Put named deployment intent in `deployments/<environment>/<name>.json`, with its component selections, network/protocol binding, owner, retention policy, and allowed overrides. Resolve the two through one tooling-owned validator, producing the exact descriptor used by Terraform, publishers, backend rolls, and wallet builds. Avoid adding a new environment enum value for each deployment. A wallet environment and an Oxide environment need not have the same name: resolve the upstream environment and deployment ID explicitly.

The proposed CLI keeps target selection explicit:

```sh
# Proposed commands and target syntax; not implemented.
scripts/deployctl infra plan --target dev/qa-a
scripts/deployctl all deploy --target dev/qa-a --web --promote
scripts/deployctl all deploy --target dev/qa-b --web --promote
```

Environment metadata controls AWS placement, L1 identity, allowed networks and deployment refs. Deployment metadata selects the concrete rollup and Oxide binding. Check the L1 chain ID and genesis, Registry address and code hash, and Registry-resolved rollup address and version, then verify the node agrees. Check the selected assets, ClaimFPC pin, accounts, and upstream source compatibility as well. Existing target `network` and `shared` values can seed the default binding during migration. A broad `testnet` enum, source branch, or RPC URL alone is insufficient identity for resume state or contract ownership.

Keep deployment ID, profile generation, config version, and contract slot separate. `v5` continues to identify the profile's rollup generation; it does not become a branch or deployment name. A new deployment has its own version history, and its expected profile ID is set independently in both its wallet build and backend tasks.

Generalize the existing v6 lineage fields per installation. On the first v6 deploy, capture that installation's promoted v5 profile as an immutable version URL with `expectedProfileId` and `expectedVersion`, and set `shared.previousGenerationProfile` to it. Preserve that generation ancestor on subsequent v6 releases; `predecessorProfile` records the release being replaced. The latest wallet resolver follows previous-generation references and legacy embedded sources; it does not traverse every same-generation predecessor as another migration source. Never point ancestry at a generation's mutable `current.json`, reconstruct it from another installation, or substitute a freshly bootstrapped v6 profile for the source history. See the [v6 profile schema](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/packages/config-client/src/schema.ts) and [lineage resolver](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/packages/config-client/src/walletProfile.ts).

The destination build must ship the pinned v5 source-generation bundle at `generations/v5/`, including its manifest integrity pin and compatible boundary protocol. Preserve access to the source's own manifest, artifacts, RPC and authentication, enclave/refund services, and browser PXE store for as long as migration or recovery needs them. The source bundle runs the pinned v5 toolchain and dependencies; the host and destination run v6. A current destination endpoint is not a substitute for a retired source endpoint. The latest v6 branch already passes the build's source RPC key separately from user Settings overrides; retain that distinction when scoping inputs by installation.

Promote each installation as one coherent release: its wallet bundle, backend tasks, active generation profile, artifacts, and migration source runtime must agree. Generation belongs to that release, not to a global `dev` Terraform condition or a mutable GitHub environment variable shared by every installation. Keep database and browser-state continuity through the transition. Retain assets referenced by an existing v5 page, and publish generation runtimes with their integrity pins so a reload cannot combine incompatible source and destination files. Any rollback must check database, browser-state, and on-chain compatibility; moving the hosting pointer back does not reverse a completed migration.

Start with an environment lock for coordinated mutations and a target lock for its application roll. Oxide's [`Deploy Oxide`](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/.github/workflows/deploy-oxide.yml) serializes by environment; its name workflow also serializes the environment's L1 signer, while composition and manifest publication have their own scopes. Separate deployments can remain live together without concurrent deploy mutations. Permit parallel updates only after shared signer nonces, protocol resources, manifest objects, and foundation changes have explicit coordination. Keep conditional pointer writes even while serialized, including for local operator runs. Before changing a slot or protocol binding, check retained namespaces for pending claims so a new path cannot hide an unfinished funding operation.

Use the existing GitHub `dev` environment and AWS account selection for dev deployments. Production source gates remain environment policy and cannot be bypassed with a new target name. Resolve deployment build inputs from the descriptor rather than creating a GitHub environment and duplicated variable set per installation.

Each target's release record identifies the source SHA, effective configuration, profile and artifact versions, image and bundle digests, contract instances, and upstream binding. Source SHA alone is insufficient when the same code is deployed with different configuration. The current publisher reuses a config version for a source SHA; immutable releases require it to distinguish changed resolved inputs while keeping retries of identical inputs idempotent. Pinned tests consume that record and a versioned profile; interactive deployments may follow their own `current.json`. Rollback restores a compatible release's application and config bindings; database schema compatibility and on-chain effects remain explicit constraints.

Oxide's public `apps/current.json` is a category-wide selection, not a current pointer for each test deployment. Both branches also publish an environment `releases.json` for relayers and category release lists; those public files can be rewritten. Keep A and B pinned to their own upstream deployment IDs and exact revisions rather than letting a publication for B retarget A. The immutable catalog record is private, so operator tooling must obtain an upstream-supported immutable public projection and digest for runtime consumption. If no such public revision endpoint exists, add that seam upstream; do not copy Oxide manifest construction into the wallet or mistake a mutable version label for a digest pin. See the [`next` publisher](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/src/composer/publish_deployment_manifest.ts).

Retain earlier protocol bindings and artifact references while accounts, deposits, withdrawals, paylinks, refunds, or pending funding claims still depend on them. Cleanup follows those references as well as owner and expiry metadata. A new test deployment can expire; the historical state needed to recover funds cannot disappear solely because its hosting lease ended.

Metrics and screening use the deployment's own proxy routes and credentials. Adapt [`metrics-policy`](../../packages/metrics-policy/config.mjs), which currently checks fixed per-tier API URLs, to validate resolved deployment destinations while preserving production versus nonproduction reporting policy. Generated paylinks, OAuth callbacks, and CORS allowlists must also resolve to the selected deployment; they must not silently send testers to a canonical sibling wallet.

## Protocol compatibility and rollout

Use the latest wallet `next` as the v5 starting implementation and the latest wallet `v6` as the destination implementation. The required deliverable is their same-origin transition on a named installation, with another installation remaining independent. Implementing several v5 deployments alone is an intermediate milestone. The destination's schema 4/5 parser, generation lineage, and isolated v5 runtime already exist on `v6`; the environment work must make them installation-aware and preserve them across the cutover.

Build and deploy each phase from its own recorded source, SDK version, toolchain, Oxide pin, and protocol composition. The v5 branch uses Aztec 5.2.0 and the schema 4 integration; the v6 branch uses Aztec 6.0.0 with schema 4/5 handling, nested bridge selection, forwarding tables, and multi-token support. A shared origin does not imply shared compiled dependencies or a shared source/destination rollup. Use the existing v5 adapter boundary for historical reads and proofs, and upstream public interfaces for shared behavior. Do not point an unmodified v5 build at a v6 manifest or copy Oxide logic to bridge the versions.

The latest v6 migration documentation reports settlement coverage from a frozen v5 source to v6 for deposits, while frozen v5 notes and sUSDS portals remain outside that tested coverage. It also records that prepared v5 refund proofs are kept in memory, with durable authorization reuse still a follow-up. Include these cases in the named-installation rehearsal matrix and record their results; treat the existing automation as a starting point rather than evidence that every Main, Savings, note, paylink, and cold-restart case is covered. See [v6 migration behavior and limits](https://github.com/aztec-labs-eng/obsidion-wallet/blob/500d2b69c07cd621ffced735aa64980ff7be415f/docs/state-migration/metadata-migration.md).

The ClaimFPC handoff is a concrete contract between the teams: agreed class ID, password hash, salt, counterfactual beneficiary, authorized domain-owner binding, and the upstream funder configured to pay it. `main` shares class and password inputs at environment scope, so tests of different ClaimFPC classes or independently held passwords need an upstream scoped-input extension or another logical Oxide environment. `next` already moves these inputs into individual bridge seeds; backporting a narrow seam upstream is an option if needed before the full v6 migration. The wallet still deploys and configures the ClaimFPC itself.

Keep preflight checks distinct from execution. Oxide's `publication=plan` deploys components and stops before publishing the composition; it is not a dry run. A wallet command advertised as a read-only plan must never invoke that workflow as its preview. After execution, require the capabilities selected by the test: a serving relayer whose policy includes the Portals, resolver readiness, usable sponsorship, and successful funded-deposit and registration checks. Oxide's `funded-deposit-smoke-skipped` and `names-smoke-skipped` warnings mean those paths have not been demonstrated. See its [deployment runbook](https://github.com/aztec-labs-eng/oxide/blob/7e8057c67466d88de5ca75fd3414a4f77b8211bd/deployer/docs/runbook-deploy-oxide.md).

## Implementation sequence

1. Record the required migration scenario for `dev/migration-a`: pinned v5 and v6 source releases, stable origin and RP, source/destination compositions, shared account authority where needed, fixture state, and expected settlement. Record the independent control installation `dev/migration-b` and its active generation.
2. Add target resolution and validation, covering `environment/deployment`, legacy aliases, AWS placement, full chain identity, supported toolchain and manifest schema, lifecycle metadata, and declared shared dependencies. Keep the shell router thin and place structured validation in operator tooling.
3. Add deployment namespaces to secrets, facts, database provisioning, and build inputs. Introduce the initial component records and an immutable composed release with conditional selection pointers. Make active generation a release input, generalizing the v6 branch's profile lineage and source-bundle setup. Preserve existing default paths and URLs while new named targets use the new namespace.
4. Extract reusable foundation and deployment modules. Initially let the existing dev app state keep ownership of the foundation while a new deployment root consumes its published facts. Each new deployment gets independent state. Move existing resources between owners only through a separately reviewed state migration that proves no recreation. Later, the foundation can have its own root. This respects Terraform's [guidance on separate configurations for architectural boundaries](https://developer.hashicorp.com/terraform/cli/workspaces#when-not-to-use-multiple-workspaces).
5. Provision the required upstream components for both phases. Agree on the ClaimFPC handoff and immutable public revision references. Add deployment-aware wallet contract salts and resume paths. Keep sibling installations independent while retaining or adopting the account authority and historical source resources required inside A's migration.
6. Extend deployment workflows, environment and target locks, passkey policy, metrics policy, link routing, and capability checks. Deploy v5 to A and B, populate A's source state, then deploy v6 to A at the same origin and complete the migration. Keep B running v5, verify it was unaffected, then demonstrate a separate transition for B. Roll out to staging and production only after compatibility plans for their defaults are reviewed.

Before any executable changes to selected public packages or deliverables, run the required public export review. Any required overlay, export manifest, or export workflow edits need the user's confirmation under `AGENTS.md`.

## Acceptance criteria

- Deploy a pinned v5 release from `next` to `dev/migration-a`, create and fund its account, then deploy a pinned v6 release from `v6` at exactly the same scheme, hostname, and port. Keep the RP, browser profile, identity records, and source stores. The existing passkey must recover the source account and authorize migration without a replacement registration or storage reset.
- On A's first v6 deployment, verify that `previousGenerationProfile` and the cross-generation predecessor identify A's final promoted v5 version through an immutable URL and expected identity/version. Later v6 releases retain that generation ancestor. No reference may resolve to B's profile or a mutable historical `current.json`.
- Keep `dev/migration-b` on v5 while A runs v6 and migrates. Compare B's bundle, backend generation and task revisions, config pointers, browser identity, protocol bindings, and funds before and after. Generation switches must be scoped to A's release.
- While the v5 source is live on another rollup, show its balance without offering an unsupported live migration. After its controlled freeze, complete the supported refund path into v6, verify destination credits and source L1 nullifiers, and preserve any residual or waiting funds for later recovery. A's freeze must not affect B's independent protocol state.
- Exercise the pinned v5 source bundle, authenticated source RPC, source manifests and artifacts, and source PXE at the same wallet origin after the v6 publication. A missing or inaccessible source is an unavailable migration source, never proof of an empty balance. Record coverage separately for deposits, notes, Savings/sUSDS, paylinks, and interrupted approvals or cold restarts.
- Deploy `dev/qa-a` and `dev/qa-b` from the same commit and contract slot. They have distinct wallet origins, services, databases, secret scopes, config identities, and mutable wallet contract instances.
- Publish or roll back A while B serves traffic. B's workload revisions, config pointer, contract bindings, and data remain unchanged.
- Publish another upstream app as the category's current selection. Both wallet targets retain their selected deployment ID and revision. Reject a schema, toolchain, chain, or component mismatch before deploy mutations.
- A's service role cannot read B's secrets or sign with B's keys, and its database role cannot access B's application database. A's wallet build refuses B's profile and uses a different RP.
- For an independently bound protocol, register the same test tag in both deployments and exercise sponsorship independently. A deployment that shares the registry or ClaimFPC must fail this capability requirement before the suite runs.
- Compare actual upstream component addresses, including adopted accounts. On next, reject a supposedly isolated clone that predicts the same Portal from the same factory, token, and caps.
- Rebuild identical outputs without producing another component revision. Change one component and verify that the new composition names the new revision and preserves unrelated references. Reject incompatible changes to fixed identity fields.
- Interrupt A's fee-juice bootstrap, deploy B, and resume A. Each run retains its own claim records, with no duplicate bridge send or loss of a pending claim.
- Inspect generated paylinks, OAuth callbacks, metrics requests, and screening requests to confirm that they use the selected deployment's destinations.
- Verify a read-only plan performs no upstream component deployment. Require successful registration, deposit, and sponsorship checks for suites that need them; a skipped upstream smoke test cannot satisfy the gate.
- Retire A's cloud resources while preserving B and the foundation. Retain pending claim records and required signing material until their recovery obligations are closed. On-chain contracts are retired from use rather than deleted.
- Plan the legacy default targets and confirm that introducing named deployments causes no resource replacement, endpoint change, or passkey identity change for those installations.

Each test suite should declare whether it needs an independent backend, independent registration state, independent sponsorship, a same-origin generation transition, or control of the chain. Hosted deployments on the shared testnet cover the first four when their bindings and source runtimes support them. Destructive chain resets and reorgs belong to a separately controlled sandbox stack; v5-to-v6 wallet migration at one origin is a required hosted dev scenario.
