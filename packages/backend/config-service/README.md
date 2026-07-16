# config-service

Publisher for the canonical config registry (see `packages/config-registry`). Packages an entry source into a published config document and deploys it.

## Layout

One document per (schema major, environment); profiles live inside the document:

```
{target}/v1/{env}.json              mutable pointer, what clients fetch (max-age=60)
{target}/v1/{env}/{sequence}.json   immutable snapshot per publish (max-age=1y, immutable)
```

## Publish

```shell
# local directory (dev)
pnpm publish:entry -- --entry entries/staging.json --target ./out

# S3 + CloudFront (requires aws CLI credentials)
pnpm publish:entry -- --entry entries/staging.json --target s3://zk-money-config \
  --distribution-id E123ABC
```

The sequence is read from the currently-published pointer and bumped; a first publish starts at 1. If the current pointer is unreadable, publishing requires an explicit `--sequence` so a corrupted target can't silently reset the counter. `--dry-run` validates and reports without writing.

## Serve locally

```shell
CONFIG_REGISTRY_ROOT=./out pnpm serve   # http://localhost:8083/v1/staging.json
```

## Entries

`entries/<env>.json` are the maintained sources: the document minus publish metadata (`schemaVersion`, `sequence`, `publishedAt`), which the publisher stamps. Oxide-owned values are never copied into entries. A profile carries an `oxide` reference (`manifestUrl` plus pinned `version`) and consumers resolve the live tuple from oxide's env-registry manifest at runtime.
