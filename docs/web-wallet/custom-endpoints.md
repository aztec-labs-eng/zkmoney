---
title: Custom endpoints
---

# Custom endpoints

The web wallet lets a user point it at their own Aztec node, old-network node, Ethereum RPC and enclave from Settings → Advanced → Endpoints, and before sign-in from the pages that lead to it. The desktop app shows the same editor in the wallet and on the launcher's settings page, which is a screen of the same bundle. This page says what each endpoint can and cannot do to the wallet, where the URLs come from, and what changes when one is not the default.

## What a node can and cannot do

The wallet takes its chain identity from L1, not from the node. The oxide portal named in the config profile publishes the rollup version, the rollup address and the Inbox address as immutables (`OxidePortal.ROLLUP_VERSION()`, `ROLLUP()`, `INBOX()`); at boot the wallet reads them over the Ethereum RPC (after `eth_chainId` has confirmed the RPC is on the expected chain) and compares the node's `getNodeInfo()` with them field by field. That identity is then pinned inside the wallet SDK, so every transaction context, authorization witness, account build and paylink stamp uses it even if the node changes its answer later. The user's L1 account is computed from the factory address and the bootstrap key rather than asked of any contract the node named, and an account's keys are trusted only when the L1 name registry holds a name for that computed address.

A node can still lie about what it shows. Balances, incoming payments, receipts and pending-payment status are the node's word under every node, the default included; the wallet does not verify them against L1. A custom node can therefore show fake balances, hide real payments, or mark pending payments as dropped. That is why a "Custom node" marker stays on Home while one is active. [TA-1](../conventions/trust-assumptions.md#ta-1-l1-and-l2-endpoints-are-trusted) treats the default node and one the user chose alike as trusted, so what a lying node leaves behind is an accepted cost, not a defect.

A node also learns who uses it. To sync, the wallet asks it for the log tags, note hashes and nullifiers that belong to the wallet, and to send, it hands the node each transaction, so the node's operator can link the wallet's activity to the user's IP address; notes and their amounts stay encrypted. This holds for every node, the default included, and the editor says so under the node field.

## Where the URLs come from

The node and the Ethereum RPC are each resolved at boot from three sources, first match wins (`mergeProfileConfig` in `packages/web-wallet/src/config/env.ts`):

1. **A URL saved in this browser's endpoint editor.** The user's own node or RPC, so they don't need to trust the operator's: whoever serves the node can link notes and nullifiers to the user, and whoever serves the RPC can link the accounts and SIPA addresses the wallet reads.
2. **The build variable** (`VITE_NODE_URL`, `VITE_L1_RPC_URL`). On deploy the endpoints from GitHub secrets are included in the build.
3. **The config profile's value** (`nodeUrl`, `l1RpcUrl`), fetched at boot. The profile is public, so its RPC is a keyless public one (`l1RpcUrl` in `targets/<tier>.json`); a build without its own, such as a local one, falls back to it.

The enclave has no profile default: it is the editor's value, then `VITE_ENCLAVE_URL`. The desktop app works the same way: its launcher injects no endpoint, and its settings page edits the same record. No URL is ever taken from a query string, a hash, a payment link, a request link or a message.

The old network's node is the fourth field, for a migration between rollups: the node the wallet reads the version being retired through while it upgrades the account's funds ([metadata migration](../state-migration/metadata-migration.md), "Another rollup"). Its default is the v5 archive node the build names (`VITE_V5_ARCHIVE_NODE_URL`), else the node the profile records for each retired version; the editor's value replaces it for every retired rollup and has no effect on anything but the upgrade. It counts as the default when it matches the one node those rollups would otherwise share; where the profile names no old network, or several on different nodes, a saved value is custom. The build's archive key goes only to the default old node, as the build's key goes only to the default node. The active node field stays the destination's: during a cutover from one rollup to the next, the user sets the new network's node there and the old network's node here.

A saved URL must be an absolute http(s) URL, scheme and `//` included, without embedded credentials; the enclave URL must also carry no query, fragment or `/rpc` path, and loses any trailing slash, because the wallet appends `/rpc` to it. The wallet dials the URL as typed. For deciding whether a URL is the default, it compares a normalized form (scheme, host, port, path and query as the URL parser leaves them, fragment dropped), so a retyped default still counts as the default and a same-origin URL with another path or query does not. The four overrides and the node's key are one stored record, replaced in a single write on save; a save is refused, with the edits kept, when the browser refuses the write or when another tab changed the record since the editor opened, and saving is blocked while a transaction is being sent, since the reload would lose it.

## What changes with a custom node

- **Its own PXE store and scan cursors.** A non-default node opens `pxe_data_<rollup>_<digest>` instead of `pxe_data_<rollup>`, where the digest is 128 bits of SHA-256 over the normalized URL, and the transfer and paylink scan cursors carry the same digest. Nothing a custom node writes reaches the default node's store, and its empty scans never move the cursor the default node resumes from. The default node's names are unchanged, so existing users do not resync. Each store is its own OPFS directory, so its pool lock does not keep a default-node tab and a custom-node tab apart; the active-tab lock does, since one tab of the origin runs the wallet whatever its node.
- **A full sync on the first visit to each node.** The editor says so before saving: "Switching starts a fresh sync of your history for this node. Your history on the default node is kept." Each node's store persists when the browser offers persistent storage, so only the first visit pays. Desktop users who had already set a custom node before this store naming shipped resync once.
- **The same for a custom old-network node.** The source rollup's PXE store takes the digest of that URL the same way, so a custom old node syncs the old network afresh into its own store and never writes into the one the default old node filled. The old network's store is only read while an upgrade runs.
- **Its own API key, or none.** A key goes only to the URL it came with. A key saved in Settings beside a node URL is sent to that node alone, as `x-api-key`, and a key cannot be saved without its node. The build's key goes only to the build or profile default node, retyped or not, unless the user saved their own key beside it. The key is masked in the editor and shown nowhere else, and changing it does not start a new sync.
- **What does not come back.** Rows a custom node inserted into the shared transaction list stay after switching back (the scanner skips a transaction it has already stored), and a pending payment it marked dropped keeps that label. Payments it omitted do reappear, because the default node re-scans from its own cursor. The cached balance is keyed by network and account, not by node, so the last figure a custom node reported shows on Home, marked as updating, until the default node's first sync replaces it.

## Boot refusals and the way back

Boot refuses, before opening the PXE store, when the node disagrees with L1 on any identity field, when the Ethereum RPC answers `eth_chainId` with another chain, or when a custom Ethereum RPC cannot simulate (below). The error screen names the endpoint at fault and the field. Every boot failure offers "Change endpoints", which opens the editor even with nothing saved, so a dead default node is not a dead end; when the node or the Ethereum RPC saved in Settings is not the default it also offers "Use default endpoints", which clears the saved URLs and reloads (a custom enclave or old-network node alone earns no such offer: the boot never reads them). The screen also points at the operator.

Settings sits behind sign-in, so the pages before it carry the editor too. The invitation frame's top bar (sign-in, signup, payment link and payment request) always shows an "Endpoints" pill, which names the custom endpoints once any is set. The `/enter` sign-in card is a modal that makes that bar unclickable, so it has its own "Endpoints" link. Neither works until the wallet has booted, on the default endpoints for a fresh browser, so a first visit contacts the default node once; saving reloads onto the new endpoints. The pill is disabled while the wallet starts (the payment-request page shows before it has) and while a sign-in or a signup's "Unlock access" runs, since the reload would cut them short. Desktop has both.

When L1 yields no usable identity at all (unreachable, an error page, a revert, an undecodable answer), the default node boots on its own answers and the wallet reports that the check was skipped; the one field that needs no L1 read, the chain id, is still checked against the network's constant. The wallet does not try to tell an outage from a bad answer, because an attacker who can make the trusted RPC misbehave has already beaten the anchor, and the operator's node is the one the wallet trusts for everything it shows anyway. A custom node refuses in that case. A profile whose `shared.rollupVersion` differs from the pinned version (the portal's, or the default node's when L1 is silent) refuses boot until the operator publishes a corrected profile, or, when a custom node or RPC produced that version, until the user goes back to the defaults: browser storage is partitioned by the profile's version and the PXE store follows the pinned identity, so booting would file wallet state under two rollups. The payment-request page, which reads the portal before the wallet boots, follows the same rule: the default node stands in when L1 gives no answer, a custom node never does. The profile's portal, likewise, is what the node is checked against, so a default node rolled to a new rollup mismatches for every user until the profile naming the new portal is published: publish the profile with the roll.

## The Ethereum RPC and the enclave

The Ethereum RPC is the trust anchor for the check above and for every L1 read the wallet makes (deposit and withdrawal status, registry lookups, the portal). A user who sets their own RPC has chosen their own anchor, as with any wallet's RPC setting; the chain-id check catches a wrong network, not a dishonest provider. The default RPC's credentials live in its URL, so a custom RPC simply replaces it.

Every Ethereum RPC the wallet runs on must also serve `eth_simulateV1` with a state override, because swap withdrawals price the relayer's tip that way, as oxide's relayer does (see [withdrawals](../bridge/withdrawals.md)). Each source is checked where it enters, with one probe (`assertL1RpcSimulates` in `@obsidion/core/oxide`).

The enclave URL is routing, not trust. Before encrypting anything to an enclave, the wallet fetches its attestation and requires that enclave's keys to match its registration on the L1 `TeeRegistry` the portal is bound to (`FleetSigner.connect`), and the registry admits only enclaves that run its PCR0, so a fake enclave gets nothing and a relay sees only ciphertext. A self-hosted enclave must be registered on that `TeeRegistry` the same way and must answer with permissive CORS headers, because the browser dials it directly.

## Desktop and Tor

zk.money Desktop has an optional Tor setting, off by default and saved by the launcher (`torEnabled` in its `endpoints.json`, see [the launcher README](../../packages/web-wallet-desktop/README.md#tor)); a change applies when the launcher restarts. The wallet reads it from the launcher's bridge global: the `tor` capability and a `tor.state` taken when the page loaded. The hosted wallet has no such setting.

In the Desktop build the wallet sends every L1 read to the launcher's `/svc/l1/<group>` proxy, tagged with an isolation group (`shared`, `account`, `deposits`, one `deposit:<address>` per SIPA address, one `withdrawal:<id>` per withdrawal record), with the RPC from this page in a header. The proxy gives each group its own connection, and with Tor on its own Tor circuit, so the RPC provider cannot link the groups by IP or connection; with Tor on the wallet waits 30 s per L1 request instead of 15 s. The rest of the Chrome profile's traffic, the Aztec node included, goes through Tor on one shared circuit, so the node sees no IP address but can still link the requests it gets. Splitting node requests by group is a separate design phase and is not part of this setting.

Three things stay outside it, and the Endpoints editor says so under zk.money Desktop:

- A personal API key, in a custom RPC URL or as the node key, names the user in every group.
- The L1 submit helper opens in the user's default browser, outside the launched profile and outside Tor. That browser wallet's own RPC sees the deposit addresses it funds.
- Group names stay on the machine: viem errors carry only `/svc/l1`, and no analytics event or error report has a field for a group (`test/config/l1Transport.test.ts`).

While Tor is on, Home shows a Tor marker beside the custom-endpoints one, with the state the page loaded with. The launcher opens the wallet only once Tor has connected, so the marker shows a reconnect only after a reload.

## Reporting

The skipped-check and profile-skew events go through the wallet's analytics, which only sends with the user's consent, and carry bounded fields (the failing L1 call, the two version numbers), never a URL or a raw error. No safety property depends on an operator seeing them: a skewed profile already stops every boot.
