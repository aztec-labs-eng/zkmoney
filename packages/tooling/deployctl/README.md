# deployctl

Deploys a target (`dev`, `staging`, `prod`, `playground/<deployment>`) from a workstation or CI with the same commands. `bin/deployctl` routes each command to the script that owns it; `deployctl --help` lists them. The layout follows oxide's deployer: shell under `bash/`, TypeScript under `src/`, each grouped by component.

## Layout

```
bin/deployctl         the router
bash/
  lib/                sourced only: <component>_common.sh function libraries and run_tracks.sh
  shared/             runnable helpers more than one component calls
  deploy/             deploy_all.sh, plan_config_profile.sh, go_live.sh: the only scripts that combine components
  infra/              prepare_infra.sh, deploy_infra.sh and their steps
  backend/            prepare_backend.sh, deploy_backend.sh and their steps
  contracts/          prepare_contracts.sh, deploy_contracts.sh and their steps
  web/                prepare_web.sh, deploy_web.sh and their steps
  config_profile/     the config profile and its class release: snapshot, compose, publish, promote
src/
  target/             resolves a target into its settings
  playground/         a playground deployment's secrets, env and database
test/
```

## Rules

- Shell orchestrates; TypeScript builds and validates documents.
- `prepare_<component>.sh` builds and checks; nothing live changes. `deploy_<component>.sh` ships, running whatever prepare it needs. `deploy_web.sh` is the exception: it publishes the bundle `prepare_web.sh` built.
- Components never call each other; only `bash/deploy/` combines them.
- `bash/lib/` holds only sourced files; everything else is a runnable step.
- Every script is named `verb_object`, and no file is longer than 200 lines.
