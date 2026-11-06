# deployctl

Deploys a target (`dev`, `staging`, `prod`, `playground/<deployment>`) from a workstation or CI with the same commands. `bin/deployctl` routes each command to the script that owns it; `deployctl --help` lists them.

## Layout

```
bin/deployctl     the router
deploy.sh         every selected layer, one commit, one identity
go_live.sh        deploy.sh's steps after every track has succeeded
lib/              shared by every layer: target, profile, artifacts, tracks
infra/            prepare.sh, deploy.sh, lib/
backend/          prepare.sh, deploy.sh, lib/
contracts/        prepare.sh, deploy.sh, lib/
web/              prepare.sh, deploy.sh, lib/
src/              the TypeScript target resolver and playground setup
```

## Rules

- `prepare` builds and checks; nothing live changes. `deploy` ships, running whatever prepare it needs. `web deploy` is the exception: it publishes the bundle `web prepare` built.
- Entrypoints parse their own flags and call lib scripts in order.
- A layer's `lib/` is private to it. Layers never call each other; only `deploy.sh` and `go_live.sh` combine them.
- `lib/` never calls into a layer.
- Lib scripts are named `verb_object.sh`; sourced ones say so in their usage line.
- No script is longer than 200 lines.
