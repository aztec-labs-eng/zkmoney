# Copied from Oxide

Every file of this package that comes from Oxide, with its path at Oxide c6806ecc. A file is **adapted** when it differs from Oxide's: the wallet's paths and package names, zk.money's AWS layout, the bridges that Oxide's bridges file now gives (README.md, "Choices made when moving the code"), the `fees` unit, which only the wallet has (docs/oxide-periphery/fpc-funding.md), the deposit configs of the name-core seeds, which moved there from the bridge seeds, or bridges with no ClaimFPC (README.md, "Choices made when moving the code"). The seeds are byte for byte with Oxide temp-main f7496754, whose commits this package ports; global-dev, which temp-main lacks, has their shape.

## Generic copies

Oxide keeps these files (they are at the `vendor/oxide` pin); the app half calls them.

| Oxide path at c6806ecc | Wallet path | |
| --- | --- | --- |
| `deployer/bash/etherplan/etherplan_backend_config.sh` | `bash/etherplan/etherplan_backend_config.sh` | adapted |
| `deployer/bash/etherplan/run_deployment_root.sh` | `bash/etherplan/run_deployment_root.sh` | adapted |
| `deployer/bash/etherplan/run_etherplan.sh` | `bash/etherplan/run_etherplan.sh` | adapted |
| `deployer/bash/shared/ci_ref_allowed.sh` | `bash/shared/ci_ref_allowed.sh` | adapted |
| `deployer/bash/shared/decrypt_keystore.sh` | `bash/shared/decrypt_keystore.sh` | byte for byte |
| `deployer/bash/shared/image_config_digest.sh` | `bash/shared/image_config_digest.sh` | byte for byte |
| `deployer/bash/shared/load_deploy_env.sh` | `bash/shared/load_deploy_env.sh` | adapted |
| `deployer/bash/shared/write_ref_output.sh` | `bash/shared/write_ref_output.sh` | byte for byte |
| `environments/profiles/devnext.json` | `targets/devnext.json` `oxidePeriphery` | adapted |
| `environments/profiles/v6-dev.json` | `targets/dev.json` `oxidePeriphery` | adapted |
| `environments/profiles/v6-prod.json` | `targets/prod.json` `oxidePeriphery` | adapted |
| `environments/profiles/v6-staging.json` | `targets/staging.json` `oxidePeriphery` | adapted |
| `etherplan/.backend/devnext.json` | `etherplan/.backend/devnext.json` | adapted |
| `etherplan/.backend/v6-dev.json` | `etherplan/.backend/v6-dev.json` | adapted |
| `etherplan/.backend/v6-prod.json` | `etherplan/.backend/v6-prod.json` | adapted |
| `etherplan/.backend/v6-staging.json` | `etherplan/.backend/v6-staging.json` | adapted |
| `etherplan/deployment/main.ethp` | `etherplan/deployment/main.ethp` | adapted |
| `etherplan/deployment/main.ethpconfig` | `etherplan/deployment/main.ethpconfig` | byte for byte |
| `etherplan/deployment/variables.ethp` | `etherplan/deployment/variables.ethp` | adapted |
| `etherplan/modules/bridge/main.ethp` | `etherplan/modules/bridge/main.ethp` | adapted |
| `etherplan/modules/bridge/subsidies.ethp` | `etherplan/modules/bridge/subsidies.ethp` | adapted |
| `etherplan/modules/bridge/variables.ethp` | `etherplan/modules/bridge/variables.ethp` | adapted |
| `deployer/src/bridge/bridge_receipt.ts` | `src/bridge/bridge_receipt.ts` | adapted |
| `deployer/src/bridge/parse_bridge_seed.ts` | `src/bridge/parse_bridge_seed.ts` | adapted |
| `deployer/src/bridge/prepare_bridge_inputs.ts` | `src/bridge/prepare_bridge_inputs.ts` | adapted |
| `deployer/src/bridge/publish_seed.ts` | `src/bridge/publish_seed.ts` | byte for byte |
| `deployer/src/cli.ts` | `src/cli.ts` | adapted |
| `deployer/src/composer/compose_deployment.ts` | `src/composer/compose_deployment.ts` | adapted |
| `deployer/src/composer/entry_diff.ts` | `src/composer/entry_diff.ts` | byte for byte |
| `deployer/src/composer/publish_deployment_manifest.ts` | `src/composer/publish_deployment_manifest.ts` | adapted |
| `deployer/src/deployment/check_root_plan.ts` | `src/deployment/check_root_plan.ts` | adapted |
| `deployer/src/deployment/prepare_root_bindings.ts` | `src/deployment/prepare_root_bindings.ts` | adapted |
| `deployer/src/deployment/prepare_root_inputs.ts` | `src/deployment/prepare_root_inputs.ts` | adapted |
| `deployer/src/deployment/publish_root_records.ts` | `src/deployment/publish_root_records.ts` | adapted |
| `deployer/src/deployment/root_result.ts` | `src/deployment/root_result.ts` | adapted |
| `deployer/src/etherplan/etherplan_signer.ts` | `src/etherplan/etherplan_signer.ts` | byte for byte |
| `deployer/src/lib/aws_param_helpers.ts` | `src/lib/aws_param_helpers.ts` | adapted |
| `deployer/src/lib/aztec_node.ts` | `src/lib/aztec_node.ts` | byte for byte |
| `deployer/src/lib/commands.ts` | `src/lib/commands.ts` | adapted |
| `deployer/src/lib/environment.ts` | `src/lib/environment.ts` | adapted |
| `deployer/src/lib/l1_receipt.ts` | `src/lib/l1_receipt.ts` | byte for byte |
| `deployer/src/lib/l2.ts` | `src/lib/l2.ts` | byte for byte |
| `deployer/src/lib/operations_funder.ts` | `src/lib/operations_funder.ts` | byte for byte |
| `deployer/src/lib/release_schema.ts` | `src/lib/release_schema.ts` | byte for byte |
| `deployer/src/lib/s3_catalog_store.ts` | `src/lib/s3_catalog_store.ts` | byte for byte |
| `deployer/src/lib/seed_name.ts` | `src/lib/seed_name.ts` | byte for byte |
| `deployer/src/lib/unit_id.ts` | `src/lib/unit_id.ts` | adapted |
| `deployer/src/lib/unit_record.ts` | `src/lib/unit_record.ts` | adapted |
| `deployer/src/lib/unit_result.ts` | `src/lib/unit_result.ts` | byte for byte |
| `deployer/src/load_aws_params.ts` | `src/load_aws_params.ts` | byte for byte |
| `deployer/src/seed_aws_params.ts` | `src/seed_aws_params.ts` | adapted |
| `deployer/src/test/fixtures.ts` | `src/test/fixtures.ts` | adapted |

## The app half

oxide#1678 deletes these files.

| Oxide path at c6806ecc | Wallet path | |
| --- | --- | --- |
| `deployer/bash/composer/run_smoke.sh` | `bash/composer/run_smoke.sh` | adapted |
| `deployer/bash/lib/relayer_common.sh` | `bash/lib/relayer_common.sh` | adapted |
| `deployer/bash/lib/resolver_common.sh` | `bash/lib/resolver_common.sh` | adapted |
| `deployer/bash/observer/deploy_observer.sh` | `bash/observer/deploy_observer.sh` | adapted |
| `deployer/bash/relayer/build_relayer_image.sh` | `bash/relayer/build_relayer_image.sh` | adapted |
| `deployer/bash/relayer/relayer_state.sh` | `bash/relayer/relayer_state.sh` | adapted |
| `deployer/bash/resolver/apply_resolver_runtime.sh` | `bash/resolver/apply_resolver_runtime.sh` | adapted |
| `deployer/bash/resolver/bootstrap_resolver_db.sh` | `bash/resolver/bootstrap_resolver_db.sh` | byte for byte |
| `deployer/bash/resolver/bootstrap_resolver_foundation.sh` | `bash/resolver/bootstrap_resolver_foundation.sh` | adapted |
| `deployer/bash/resolver/build_resolver_image.sh` | `bash/resolver/build_resolver_image.sh` | adapted |
| `deployer/bash/resolver/configure_resolver_db_url.sh` | `bash/resolver/configure_resolver_db_url.sh` | adapted |
| `deployer/bash/resolver/read_resolver_foundation.sh` | `bash/resolver/read_resolver_foundation.sh` | adapted |
| `deployer/bash/shared/seed_secrets.sh` | `bash/shared/seed_secrets.sh` | byte for byte |
| `environments/deployments/seeds/dev/features/migration-example.json` | `environments/deployments/seeds/dev/features/migration-example.json` | byte for byte |
| `environments/deployments/seeds/dev/features/sky-example.json` | `environments/deployments/seeds/dev/features/sky-example.json` | byte for byte |
| `environments/deployments/seeds/dev/forwarding-tables/example.json` | `environments/deployments/seeds/dev/forwarding-tables/example.json` | byte for byte |
| `environments/deployments/seeds/dev/forwarding-tables/ftb-standalone-v6.json` | `environments/deployments/seeds/dev/forwarding-tables/ftb-standalone-v6.json` | byte for byte |
| `environments/deployments/seeds/dev/name-cores/example.json` | `environments/deployments/seeds/dev/name-cores/example.json` | adapted |
| `environments/deployments/seeds/dev/name-cores/nc-standalone-v6.json` | `environments/deployments/seeds/dev/name-cores/nc-standalone-v6.json` | adapted |
| `environments/deployments/seeds/devnext/forwarding-tables/ftb.json` | `environments/deployments/seeds/devnext/forwarding-tables/ftb.json` | byte for byte |
| `environments/deployments/seeds/devnext/name-cores/nc.json` | `environments/deployments/seeds/devnext/name-cores/nc.json` | adapted |
| `environments/deployments/seeds/global-dev/features/fea-multistep.json` | `environments/deployments/seeds/global-dev/features/fea-multistep.json` | byte for byte |
| `environments/deployments/seeds/global-dev/features/fea-sky.json` | `environments/deployments/seeds/global-dev/features/fea-sky.json` | byte for byte |
| `environments/deployments/seeds/global-dev/forwarding-tables/ftb.json` | `environments/deployments/seeds/global-dev/forwarding-tables/ftb.json` | adapted |
| `environments/deployments/seeds/global-dev/name-cores/nc.json` | `environments/deployments/seeds/global-dev/name-cores/nc.json` | adapted |
| `environments/deployments/seeds/local/name-cores/example.json` | `environments/deployments/seeds/local/name-cores/example.json` | adapted |
| `environments/deployments/seeds/sky-prod/accounts/acc-v1.json` | `environments/deployments/seeds/sky-prod/accounts/acc-v1.json` | byte for byte |
| `environments/deployments/seeds/sky-prod/features/sky-example.json` | `environments/deployments/seeds/sky-prod/features/sky-example.json` | byte for byte |
| `environments/deployments/seeds/sky-staging/features/sky-example.json` | `environments/deployments/seeds/sky-staging/features/sky-example.json` | byte for byte |
| `environments/deployments/seeds/v6-dev/features/fea-multistep.json` | `environments/deployments/seeds/v6-dev/features/fea-multistep.json` | byte for byte |
| `environments/deployments/seeds/v6-dev/features/fea-sky.json` | `environments/deployments/seeds/v6-dev/features/fea-sky.json` | byte for byte |
| `environments/deployments/seeds/v6-dev/forwarding-tables/ftb.json` | `environments/deployments/seeds/v6-dev/forwarding-tables/ftb.json` | byte for byte |
| `environments/deployments/seeds/v6-dev/name-cores/nc.json` | `environments/deployments/seeds/v6-dev/name-cores/nc.json` | adapted |
| `environments/deployments/seeds/v6-prod/accounts/acc-v6.json` | `environments/deployments/seeds/v6-prod/accounts/acc-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-across-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-across-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-cctp-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-cctp-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-migdai-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-migdai-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-migsusds-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-migsusds-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-sky-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-sky-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/features/fea-swap-v6.json` | `environments/deployments/seeds/v6-prod/features/fea-swap-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/forwarding-tables/ftb-v6a.json` | `environments/deployments/seeds/v6-prod/forwarding-tables/ftb-v6a.json` | byte for byte |
| `environments/deployments/seeds/v6-prod/name-cores/nc-v6.json` | `environments/deployments/seeds/v6-prod/name-cores/nc-v6.json` | adapted |
| `environments/deployments/seeds/v6-staging/accounts/acc-v6.json` | `environments/deployments/seeds/v6-staging/accounts/acc-v6.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/features/fea-migv12-v6b.json` | `environments/deployments/seeds/v6-staging/features/fea-migv12-v6b.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/features/fea-migv12sky-v6b.json` | `environments/deployments/seeds/v6-staging/features/fea-migv12sky-v6b.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/features/fea-multistep-v6c.json` | `environments/deployments/seeds/v6-staging/features/fea-multistep-v6c.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/features/fea-sky-v6b.json` | `environments/deployments/seeds/v6-staging/features/fea-sky-v6b.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/forwarding-tables/ftb-v6b.json` | `environments/deployments/seeds/v6-staging/forwarding-tables/ftb-v6b.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/forwarding-tables/ftb-v6c.json` | `environments/deployments/seeds/v6-staging/forwarding-tables/ftb-v6c.json` | byte for byte |
| `environments/deployments/seeds/v6-staging/name-cores/nc-v6b.json` | `environments/deployments/seeds/v6-staging/name-cores/nc-v6b.json` | adapted |
| `etherplan/modules/accounts/main.ethp` | `etherplan/modules/accounts/main.ethp` | adapted |
| `etherplan/modules/channel/main.ethp` | `etherplan/modules/channel/main.ethp` | adapted |
| `etherplan/modules/features/across/main.ethp` | `etherplan/modules/features/across/main.ethp` | adapted |
| `etherplan/modules/features/across/variables.ethp` | `etherplan/modules/features/across/variables.ethp` | byte for byte |
| `etherplan/modules/features/cctp/main.ethp` | `etherplan/modules/features/cctp/main.ethp` | adapted |
| `etherplan/modules/features/cctp/variables.ethp` | `etherplan/modules/features/cctp/variables.ethp` | byte for byte |
| `etherplan/modules/features/migration/main.ethp` | `etherplan/modules/features/migration/main.ethp` | adapted |
| `etherplan/modules/features/migration/variables.ethp` | `etherplan/modules/features/migration/variables.ethp` | byte for byte |
| `etherplan/modules/features/multistep/main.ethp` | `etherplan/modules/features/multistep/main.ethp` | adapted |
| `etherplan/modules/features/multistep/variables.ethp` | `etherplan/modules/features/multistep/variables.ethp` | byte for byte |
| `etherplan/modules/features/sky/main.ethp` | `etherplan/modules/features/sky/main.ethp` | adapted |
| `etherplan/modules/features/sky/variables.ethp` | `etherplan/modules/features/sky/variables.ethp` | byte for byte |
| `etherplan/modules/features/swap/main.ethp` | `etherplan/modules/features/swap/main.ethp` | adapted |
| `etherplan/modules/features/swap/variables.ethp` | `etherplan/modules/features/swap/variables.ethp` | byte for byte |
| `etherplan/modules/forwarding-table/main.ethp` | `etherplan/modules/forwarding-table/main.ethp` | adapted |
| `etherplan/modules/forwarding-table/row/main.ethp` | `etherplan/modules/forwarding-table/row/main.ethp` | adapted |
| `etherplan/modules/forwarding-table/variables.ethp` | `etherplan/modules/forwarding-table/variables.ethp` | adapted |
| `etherplan/modules/name-core/main.ethp` | `etherplan/modules/name-core/main.ethp` | adapted |
| `etherplan/modules/name-core/variables.ethp` | `etherplan/modules/name-core/variables.ethp` | adapted |
| `etherplan/modules/name-row/ceiling/main.ethp` | `etherplan/modules/name-row/ceiling/main.ethp` | adapted |
| `etherplan/modules/name-row/main.ethp` | `etherplan/modules/name-row/main.ethp` | adapted |
| `etherplan/modules/name-row/variables.ethp` | `etherplan/modules/name-row/variables.ethp` | adapted |
| `deployer/src/bridge/derive_claim_fpc_address.ts` | `src/bridge/derive_claim_fpc_address.ts` | adapted |
| `deployer/src/bridge/withdrawal_executor_pins.ts` | `src/bridge/withdrawal_executor_pins.ts` | adapted |
| `deployer/src/channel/channel_record.ts` | `src/channel/channel_record.ts` | byte for byte |
| `deployer/src/channel/deploy_l2_broadcaster.ts` | `src/channel/deploy_l2_broadcaster.ts` | adapted |
| `deployer/src/channel/derive_broadcaster_salt.ts` | `src/channel/derive_broadcaster_salt.ts` | byte for byte |
| `deployer/src/channel/publish_channel.ts` | `src/channel/publish_channel.ts` | adapted |
| `deployer/src/composer/serving_relayer.ts` | `src/composer/serving_relayer.ts` | byte for byte |
| `deployer/src/deployment/owner_call_inputs.ts` | `src/deployment/owner_call_inputs.ts` | byte for byte |
| `deployer/src/feature/feature_pins.ts` | `src/feature/feature_pins.ts` | adapted |
| `deployer/src/feature/feature_record.ts` | `src/feature/feature_record.ts` | adapted |
| `deployer/src/feature/feature_seed.ts` | `src/feature/feature_seed.ts` | adapted |
| `deployer/src/feature/prepare_feature_inputs.ts` | `src/feature/prepare_feature_inputs.ts` | adapted |
| `deployer/src/forwarding_table/forwarding_table.ts` | `src/forwarding_table/forwarding_table.ts` | adapted |
| `deployer/src/lib/unit_salt.ts` | `src/lib/unit_salt.ts` | byte for byte |
| `deployer/src/names/accounts.ts` | `src/names/accounts.ts` | byte for byte |
| `deployer/src/names/common.ts` | `src/names/common.ts` | adapted |
| `deployer/src/names/name_core.ts` | `src/names/name_core.ts` | adapted |
| `deployer/src/names/names_smoke.ts` | `src/names/names_smoke.ts` | adapted |
| `deployer/src/operations/common.ts` | `src/operations/common.ts` | byte for byte |
| `deployer/src/operations/ens_cutover.ts` | `src/operations/ens_cutover.ts` | byte for byte |
| `deployer/src/operations/freeze_portals.ts` | `src/operations/freeze_portals.ts` | byte for byte |
| `deployer/src/operations/fund_migration_subsidies.ts` | `src/operations/fund_migration_subsidies.ts` | byte for byte |
| `deployer/src/operations/verify_etherscan.ts` | `src/operations/verify_etherscan.ts` | adapted |
| `deployer/src/relayer/common.ts` | `src/relayer/common.ts` | adapted |
| `deployer/src/relayer/prepare_relayer.ts` | `src/relayer/prepare_relayer.ts` | adapted |
| `deployer/src/relayer/publish_relayer.ts` | `src/relayer/publish_relayer.ts` | byte for byte |
| `deployer/src/relayer/publish_relayer_image.ts` | `src/relayer/publish_relayer_image.ts` | byte for byte |
| `deployer/src/relayer/relayer_record.ts` | `src/relayer/relayer_record.ts` | byte for byte |
| `deployer/src/relayer/relayer_runtime.ts` | `src/relayer/relayer_runtime.ts` | byte for byte |
| `deployer/src/relayer/selection.ts` | `src/relayer/selection.ts` | byte for byte |
| `deployer/src/resolver/account_factory_pins.ts` | `src/resolver/account_factory_pins.ts` | adapted |
| `deployer/src/resolver/check_operator_runtime.ts` | `src/resolver/check_operator_runtime.ts` | byte for byte |
| `deployer/src/resolver/check_resolver_bootstrap.ts` | `src/resolver/check_resolver_bootstrap.ts` | byte for byte |
| `deployer/src/resolver/operator.ts` | `src/resolver/operator.ts` | adapted |
| `deployer/src/resolver/publish_resolver_image.ts` | `src/resolver/publish_resolver_image.ts` | byte for byte |
| `deployer/src/resolver/read_resolver_operator_account.ts` | `src/resolver/read_resolver_operator_account.ts` | byte for byte |
| `deployer/src/resolver/write_resolver_db_url.ts` | `src/resolver/write_resolver_db_url.ts` | byte for byte |
| `deployer/src/test/test_account_factory_pins.ts` | `src/test/test_account_factory_pins.ts` | byte for byte |
| `deployer/src/test/test_accounts_adoption.ts` | `src/test/test_accounts_adoption.ts` | adapted |
| `deployer/src/test/test_claim_fpc.ts` | `src/test/test_claim_fpc.ts` | byte for byte |
| `deployer/src/test/test_derive_broadcaster_salt.ts` | `src/test/test_derive_broadcaster_salt.ts` | byte for byte |
| `deployer/src/test/test_feature.ts` | `src/test/test_feature.ts` | adapted |
| `deployer/src/test/test_names.ts` | `src/test/test_names.ts` | adapted |
| `deployer/src/test/test_operator_image_record.ts` | `src/test/test_operator_image_record.ts` | byte for byte |
| `deployer/src/test/test_owner_call_inputs.ts` | `src/test/test_owner_call_inputs.ts` | adapted |
| `deployer/src/test/test_owner_call_recovery.ts` | `src/test/test_owner_call_recovery.ts` | byte for byte |
| `deployer/src/test/test_relayer_host_prepare.ts` | `src/test/test_relayer_host_prepare.ts` | adapted |
| `deployer/src/test/test_relayer_prepare.ts` | `src/test/test_relayer_prepare.ts` | adapted |
| `deployer/src/test/test_serving_relayer.ts` | `src/test/test_serving_relayer.ts` | adapted |
| `deployer/src/test/test_verify_etherscan.ts` | `src/test/test_verify_etherscan.ts` | byte for byte |
| `deployer/src/test/test_withdrawal_executor_pins.ts` | `src/test/test_withdrawal_executor_pins.ts` | byte for byte |

## Ported from Oxide temp-main

Oxide temp-main f7496754 adds these files. The wallet keeps only the parts its root calls.

| Oxide path at f7496754 | Wallet path | |
| --- | --- | --- |
| `deployer/src/names/row_bridges.ts` | `src/names/row_bridges.ts` | adapted |
| `deployer/src/names/sipa_factories.ts` | `src/names/sipa_factories.ts` | adapted |
| `deployer/src/names/table_rows.ts` | `src/names/table_rows.ts` | adapted |

## New in the wallet

- `bash/lib/periphery_root.sh`
- `bash/relayer/apply_relayer.sh`
- `bash/shared/build_service_image.sh`
- `bash/lib/service_images.sh`, `bash/lib/targets.sh`, `src/lib/targets.ts`, `src/deployment/run_local_root.ts`, `src/test/test_run_local_root.ts`
- `src/bridge/bridges_file.ts`
- `etherplan/modules/fees/`, `src/fees/fees.ts`, `src/test/test_fees.ts` and the fees seeds, `environments/deployments/seeds/*/fees/`
- `etherplan/modules/name-core/registration-factory/main.ethp`
- `environments/deployments/seeds/v6-prod/forwarding-tables/ftb-v6b.json`, `environments/deployments/seeds/v6-staging/forwarding-tables/ftb-v6d.json`
- `src/test/fixtures/oxide-c6806ecc-root.json`
- `src/test/fixtures/root-inputs.json`
- `src/test/test_root_reuse.ts`
- `src/test/test_table_rows.ts`
- `package.json`, `tsconfig.json`, `.gitignore`, `.prettierrc`
- `iac/oxide-periphery/env.json`: the root's inputs, from Oxide's `infra/root/env.json` without the TEE and per-service state entries, with facts in place of Oxide's Terraform-managed parameters
