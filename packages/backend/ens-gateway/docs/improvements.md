# ENS Gateway — Improvements

These are TODOs

## 1. userId-based lookups

Tag-based lookups (e.g. `GET /lookup/:tag`) are fragile because tags are mutable — users can rename
via `updateTag`. The `userId` (derived from `taggingPublicKey`) is the immutable identity anchor.

Routes like `lookupTag`, `resolveL2`, and `depositAddress` should support querying by `userId` as
the source of truth to avoid syncing issues and race conditions that can occur when the mutable tag
changes between client reads.

## 2. Return userId on registration

When a user registers their tag via `POST /register-tag`, the response currently returns
`{ tag, l2Address, rollupId }`. It should also include the `userId` so the client can store and use
the immutable identifier going forward, rather than relying solely on the mutable tag.

## 3. Return userId on tag resolution

When resolving a tag (e.g. `GET /resolve-l2/:tag`), the response should include the `userId`
alongside the `l2Address`. This enables the client to build a stable contact book keyed on
`userId` rather than the mutable tag.

Without this, a client storing `{ tag: "alice", userId: "abc123" }` has no way to detect that
`"alice"` was renamed or — if tag recycling is ever supported — reassigned to a different user.
Returning `userId` on every resolution lets the client compare against the stored identity and
alert the user when a contact's tag has changed, preventing funds being sent to the wrong
recipient.
