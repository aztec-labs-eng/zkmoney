---
title: The node-group patch to @aztec-labs/pxe
---

# The node-group patch to @aztec-labs/pxe

`patches/@aztec-labs__pxe@6.0.0.patch` carries, besides its self-send fix, the hunks marked `zkmoney patch` in `tagging/` and `node/caching_aztec_node`. They let the Desktop build send each tagging secret's log queries through its own Aztec node isolation group, so a node behind per-group Tor circuits never sees two counterparties' tags together (design "Tor Circuit Isolation for Obsidion Desktop", R12). This is an exception to the rule against locally patching `@aztec/*` logic: pnpm applies it to the package's built output on every install.

## Why it exists

The wallet routes node calls by their method and arguments (`createGroupedNode` in `packages/sdk/src/node/createNode.ts`). A tag query cannot be routed that way: a siloed tag does not name the secret it came from, and recipient sync merges the tags of every pending secret into one batched query. Only the PXE knows which tags belong to which secret, and it exposes no seam for passing that on.

The hunks:

- `nodeForSecret(aztecNode, secret)` in `tagging/get_all_logs_by_tags` returns `aztecNode.forGroup("tags:<id>")`, or `aztecNode` when the node has no `forGroup`. The id is the last 40 hex digits of `sha256ToField([secret, app])`, never the secret.
- `fetchLogsForSecrets` in `tagging/recipient_sync/sync_tagged_private_logs` queries once per secret through `nodeForSecret` when the node has `forGroup`, and keeps the original merged query otherwise. The hosted wallet and Desktop with Tor off pass a plain node, so their requests do not change (R11).
- `loadAndStoreNewTaggingIndexes` (sender sync, one secret per call) queries through `nodeForSecret`.
- `withCache` forwards `forGroup`: a group's handle reads through the same cache.

## Drift

pnpm refuses to install when the patch no longer applies. `packages/sdk/test/node/groupedNode.test.ts` runs the patched PXE's own `syncTaggedPrivateLogs` and `withCache` from the installed package. Over a grouped node it checks that two secrets give two `tags:` groups, each holding one secret's tags. Over a plain node it checks that one merged query carries both secrets' tags. Either check fails if an upgrade drops or changes the hunks.

## Removal

Upstream gap: `aztec-labs-eng/aztec-node` gives the PXE no way to tell its node which tagging secret a log query is for. No issue is filed yet; the draft is below. When a release that the vendored Oxide pin also takes ships such a seam, use it, delete the `zkmoney patch` hunks named above, and delete this file. Owner: the sdk owners (`/packages/sdk/` in `.github/CODEOWNERS`).

### Draft upstream issue

> **PXE: let the node client see which tagging secret a log query is for**
>
> A wallet that sends Aztec node traffic over separate network paths, such as one Tor circuit per isolation group, needs to keep the log queries of different counterparties apart. Otherwise the node can link a user's counterparties to one another. Today `syncTaggedPrivateLogs` merges the siloed tags of every pending secret into one `getPrivateLogsByTags` batch. A siloed tag does not name its secret, so a node wrapper below the PXE cannot split the batch.
>
> Proposal: an optional hook on the node the PXE is given, for example `forGroup?(group: string): AztecNode`, or a PXE config callback `nodeForTaggingSecret(secret: AppTaggingSecret): AztecNode`. Recipient sync and sender sync would query each secret through the node it returns. When no hook is set, behavior stays as it is: one merged batch. `CachingAztecNode` would forward the hook over its shared cache.
>
> The group key should be derived locally (for example a hash of the secret and app) and never sent to the node.
