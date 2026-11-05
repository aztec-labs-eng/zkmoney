---
title: The node-group patch to @aztec-labs/pxe
---

# The node-group patch to @aztec-labs/pxe

`patches/@aztec-labs__pxe@6.0.0.patch` carries, besides its self-send fix, hunks marked `zkmoney patch` that send each tagging secret's log queries through its own Aztec node group, so a node behind per-group Tor circuits never sees two counterparties' tags together (design "Tor Circuit Isolation for Obsidion Desktop", R12). It is an exception to the rule against locally patching `@aztec/*` logic.

## Why

`createGroupedNode` (`packages/sdk/src/node/createNode.ts`) routes node calls by method and arguments, but a siloed tag does not name its secret, and recipient sync merges every pending secret's tags into one query. Only the PXE knows which tags belong to which secret, and it has no seam to pass that on. The hunks:

- `nodeForSecret` returns `aztecNode.forGroup("tags:<id>")`, where `<id>` is the last 40 hex digits of `sha256ToField([secret, app])`, or `aztecNode` when it has no `forGroup`.
- Recipient sync (`fetchLogsForSecrets`) queries once per secret through `nodeForSecret` when the node has `forGroup`, and keeps the merged query otherwise, so the hosted wallet and Desktop with Tor off are unchanged (R11). Sender sync (`loadAndStoreNewTaggingIndexes`) queries through `nodeForSecret`.
- `withCache` forwards `forGroup` over the same cache.

Accepted limit: the log queries a contract asks for (`#fetchPrivateLogs` and `#fetchPublicLogs` in `logs/log_service`) name no tagging secret, so they stay on the per-tag `tags:bucket-<n>` groups. Tags in one bucket can be linked to each other.

## Drift test

pnpm refuses to install a patch that no longer applies. `packages/sdk/test/node/groupedNode.test.ts` runs the installed PXE's `syncTaggedPrivateLogs` and `withCache`: over a grouped node, two secrets must give two `tags:` groups with one secret's tags each; over a plain node, one merged query must carry both.

## Owner and removal

Owner: the sdk owners (`/packages/sdk/` in `.github/CODEOWNERS`). No upstream issue is filed yet; the draft is below. When a release that the vendored Oxide pin also takes gives the PXE such a seam, use it and delete the `zkmoney patch` hunks and this file.

### Draft upstream issue

> **PXE: let the node client see which tagging secret a log query is for**
>
> A wallet that sends node traffic over separate network paths (one Tor circuit per group) must keep different counterparties' log queries apart, or the node can link them. `syncTaggedPrivateLogs` merges every pending secret's siloed tags into one `getPrivateLogsByTags` batch, and a node wrapper cannot split it because a siloed tag does not name its secret.
>
> Proposal: an optional `forGroup?(group: string): AztecNode` on the PXE's node, or a config callback `nodeForTaggingSecret(secret)`. Recipient and sender sync query each secret through the node it returns, with a group key derived locally from the secret; without it, behavior is unchanged. `CachingAztecNode` forwards it over its shared cache.
