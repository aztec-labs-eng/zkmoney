---
title: A database file that another page holds
---

# A database file that another page holds

A zk.money page can hold one of the wallet's database files without the store's Web Lock, for example a page that is closing or suspended. Safari then refuses to open the file with an `InvalidStateError` whose text is "The object is in an invalid state.". At `@aztec/kv-store` 5.2.0 the store's worker sends only that text. `openPooledStore` (`packages/web-wallet/src/platform/storage/openPooledStore.ts`) changes this refusal to `SqlitePoolBusyError`, so the wallet waits and tells the person to close the other tab, and does not show a fatal start error.

This text match is an exception to the `CLAUDE.md` rule on local workarounds for upstream defects. The fix upstream reaches the wallet only through an `@aztec/*` release that must match the vendored Oxide pin.

| Item | Value |
| --- | --- |
| Upstream fix | AztecProtocol/aztec-packages PR 25554 (ULT-1198) |
| Drift test | `packages/web-wallet/test/kvStoreHeldFileDrift.test.ts` fails on each `@aztec/kv-store` version change |
| Owner | The web wallet maintainers |
| Removal | At the repin to a release that contains PR 25554, delete the match and the drift test |

The cause of report 78 (ULT-1195) is inferred from the WebKit source, not reproduced on iOS 18. If Safari gives this error with no other page present, the wallet waits and shows no error screen.
