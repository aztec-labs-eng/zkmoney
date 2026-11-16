# Preview wallet configuration editor

The preview editor opens from Settings → Advanced → Config profile when `VITE_CONFIG_EDITOR=true` is baked into the wallet. It uses the shared centered page modal, whose header and actions stay fixed. The summary fits its content up to 80% of the viewport height and scrolls in the inner viewport when needed; the edit view uses 80% of the viewport height and scrolls only the JSON textarea. The summary shows the profile ID and current version above the network, RPCs, services, assets, portal, and contract count, with a primary Edit JSON action. The edit view replaces that action with Save & reload and offers a Back to summary link, which discards unsaved edits. Validation failures show a count and open a compact error modal with an internal scroll panel. The full document is editable as JSON, or can be loaded from an HTTP(S) URL after passing the same validation. A valid draft is stored in the current tab's session storage and applied through the normal boot path after a reload. Preview and playground builds bake in the flag; production builds do not.

Settings → Advanced → Features opens the same editor for the [features document](../../packages/backend/config-service/README.md#features-documents). Its draft is checked by the publisher's rules and the build's identity, kept in the tab beside the profile's, and served at the features URL at boot. A features draft cannot stop a boot, so the recovery button covers the profile's draft only.

The tables map every profile field and the adjacent build and browser inputs. The editor's JSON view can change any profile field that passes the same schema and identity checks as boot. Structured field controls remain a UI follow-up.

## Profile document

| Field | Wallet effect | Editing consideration |
| --- | --- | --- |
| `profileId`, `network` | Must match `VITE_CONFIG_EXPECTED_PROFILE_ID` and `VITE_NETWORK`. `network` fixes the L1 chain ID. | `network` is shown in the summary. Edit `profileId` in JSON or load another document, but it must still match the build. |
| `current`, `versions` | Selects the active deployment snapshot. Old entries can remain alongside new ones. | Edit `current` in JSON or load another document. |
| `shared.rollupVersion` | Chooses wallet storage partition and must match the L1 portal and node identity. | Show as a deployment identity with a matching-chain warning, not an ordinary text preference. |
| `shared.l1ChainId` | Schema derives it from `network`; the app also derives it from the build network. | Read-only derived value. |
| `shared.xmtpEnv` | Selects the XMTP environment. The profile wins even if `VITE_XMTP_ENV` is present in the build. | Editable in the profile JSON. |
| `versions[current].nodeUrl` | Default Aztec node, unless a saved endpoint or `VITE_NODE_URL` wins. Node choice also partitions PXE data and scan cursors. | Editable with saved/build/profile precedence visible. |
| `versions[current].l1RpcUrl` | Default Ethereum RPC, unless a saved endpoint or `VITE_L1_RPC_URL` wins. The chain and `eth_simulateV1` are checked. | Editable with precedence visible. |
| `versions[current].accountServiceUrl` | Account service URL, even when `VITE_ACCOUNT_SERVICE_URL` is baked into the bundle. Local SIP ports 5060/5061 use the same-origin `/svc/account` proxy because browsers refuse those ports. | Editable with effective-source display. |
| `versions[current].oxide.manifestUrl`, `.portal`, `.expectedGitSha` | Select the Oxide deployment and manifest. Contract addressing, registration, deposits, withdrawals, and identity checks depend on this tuple. Mainnet requires a SHA pin. | Edit as one deployment group. Validate with existing policy and show the resolved manifest tuple. |
| `versions[current].contracts` | ContractService snapshot: each known L2 name has `classId`, optional fleet address, optional `meta`. Per-instance names cannot have an address. `claimFpc.address` also feeds registration. | Structured rows for known contracts, with an advanced JSON escape hatch for `meta` and future keys. Class IDs must agree with deployed classes/artifacts. |
| `versions[current].artifactManifestSha256` | Pins the artifact catalog used when resolving unbundled historical classes. Its URLs derive from the profile URL and selected version. | Advanced field; changing it requires a matching catalog and blobs at the derived URLs. |
| `versions[current].vkeys.zkJwtVkeyHash` | Compared with the bundled key and reported as skew; it does not replace the bundled key. | Diagnostic/advanced field. |
| `versions[current].assets` | Passed into the wallet's config. Changing an entry's portal or pin changes the deployment the wallet uses for that asset. Savings does not read this list: it comes from the pinned deployment's Sky feature and the version's `portals.savings` (see [Savings moves](../bridge/savings-moves.md#where-savings-is-found)). The schema validates symbols, portals, and pins, and the editor lists the symbols. | Edit the array in JSON; each portal must be an entry in the Oxide manifest. |
| `versions[current].holdings` | Lists the holdings the wallet shows, by Oxide feature id, in order; `@obsidion/core/oxide`'s `holdingCatalog` keeps the pinned deployment's holdings it names, one per L2 token, and leaves out a named holding the deployment lacks. A version without the key shows the deployment's first Sky feature, when its `dai` bridge is the pinned one. An empty array shows none; shares the account already holds can still move out. The schema checks that each id is a non-empty string, and one that `portals.savings` names when the version has `portals`; an id no feature of the pinned deployment has lists nothing. | Edit the array in JSON. Each id must name a holding feature of the pinned deployment, such as its Sky feature. Remove the key to show the deployment's Sky savings. |
| `versions[current].portals` | Says what each portal of the pinned deployment is to the wallet, by L1 address. `main` lists the portals whose tokens the deposit, funding, request and limits surfaces offer; it must hold `oxide.portal`, and the fee token's row is offered whether listed or not. `savings` lists each savings portal with an `id` of the profile's choosing, its `base` portal and a `conversion` (`None`, `DaiUsds` or `Psm`; another value is rejected as unsupported). A savings entry whose `id` is a manifest holding feature's, such as `fea-sky-v6`, is that feature's holding, and an entry whose portals differ from the feature's is reported as rejected. An `id` of a manifest feature that is no holding is rejected. An `id` no manifest feature has is a vault on the executor (`deploymentHoldings`). With `portals`, a version without `holdings` shows the deployment's Sky savings only when `savings` names its feature id, and `holdings` may name only ids that `savings` names. A savings `id` appears once, and no portal is in both lists. A portal in neither list shows nowhere, but for the fee token's, and an entry whose portal the deployment lacks does nothing. A version without the key offers the deposit of its `assets`' portals that no manifest feature binds as a product, and the fee token's, and shows the deployment's Sky savings. A version with neither key splits the rows by the manifest's features. | Edit the object in JSON. Name a new portal here to show it; a bridge Oxide publishes shows nowhere until then. Keep a savings entry while any account may hold its shares: without it the holding and its open moves are gone. To rename one, add the new `id` on the same portal beside the old one. |
| `versions[current].zkmoneyApiUrl`, `.paylinkDomain` | Required profile fields, but the web wallet currently does not read these into its effective config. Analytics uses `VITE_ZKMONEY_API_URL`; paylink behavior uses other sources. | Shown in the summary; changing them does not change wallet analytics or paylink routing. |
| `publishedAt`, `expiresAt`, top-level `gitSha`; per-version `schemaVersion`, `gitSha`, `deployedAt` | Freshness, compatibility, and publication metadata. Expiry can refuse boot. | Show as metadata; allow advanced edits only where valid. Never auto-stamp a local draft as a published release. |

Sources: `packages/config-client/src/schema.ts`, `walletProfile.ts`, `walletProfilePolicy.ts`, `toContractServiceConfig.ts`; `packages/web-wallet/src/config/env.ts`.

## Inputs outside the profile

| Input | Current behavior | Editor treatment |
| --- | --- | --- |
| `VITE_CONFIG_PROFILE_URL`, `VITE_CONFIG_EXPECTED_PROFILE_ID`, `VITE_NETWORK` | Build-selected source and identity. Only Desktop can override the URL through its launcher today. | Show the source and identity. A browser-local draft can replace the document body while retaining the build identity. |
| Saved endpoint settings | Node URL/API key, L1 RPC URL, enclave URL win over defaults. | Keep the existing Endpoints editor; show its precedence in the config editor. |
| `VITE_NODE_URL`, `VITE_NODE_API_KEY`, `VITE_L1_RPC_URL` | Can mask profile edits. The key is tied to the default node. | Show effective values and source. Decide whether the preview editor also needs an override layer for these values. |
| `VITE_XMTP_ENV` | Ignored by profile boot; `shared.xmtpEnv` owns the XMTP environment. | Keep the profile value authoritative. |
| `VITE_ACCOUNT_SERVICE_URL` | Ignored by profile boot; the selected profile version owns the account-service URL. | Keep the profile value authoritative. |
| `VITE_ENCLAVE_URL` | Explicit routing override; otherwise sandbox proxy or manifest enclave URL. The manifest, not the profile, supplies the default enclave. | Keep endpoint override separate from the Oxide deployment group. |
| `VITE_PASSKEY_ENVIRONMENT`, `VITE_PASSKEY_RP_ID`, `VITE_PASSKEY_RP_NAME` | Determine RP and ceremony identity. RP changes can make existing passkeys unusable. | Build identity/diagnostic, not a profile field. |
| `VITE_GOOGLE_CLIENT_ID`, `VITE_WALLETCONNECT_PROJECT_ID` | Google OAuth, wallet connector integrations. | Separate build/integration section if these must become editable. Changes can require matching remote redirect/origin configuration. |
| `VITE_ACCOUNT_SERVICE_TEST_MODE`, `VITE_PROVER_ENABLED`, `VITE_FPC_REFUEL_THRESHOLD`, Predicate variables | Policy and operational behavior. Mainnet rejects some bypasses; screening must match the relayer. | Keep validations. Treat as advanced preview overrides, not profile fields. |
| `VITE_ZKMONEY_API_URL`, `VITE_METRICS_ENVIRONMENT`, `VITE_APP_VERSION` | Analytics destination, metrics build policy, build identity. Analytics URL is read at module scope. | Requires a distinct runtime seam if editable; profile `zkmoneyApiUrl` does not currently control it. |
| `VITE_EMAIL_LOCKED_LINKS`, `VITE_FRESH_ADDRESS_SHOWCASE`, registration ask overrides | Build-time feature and presentation switches. | Separate preview controls if needed. Some are read as build literals and would need code changes to become runtime editable. |
| `VITE_DESKTOP_BUILD`, `VITE_PROFILER`, `VITE_E2E_*`, demo flags | Packaging, instrumentation, and test harness behavior. | Exclude from the profile editor. |
| Local preferences such as analytics consent and hide balances | Stored device or wallet preferences. | Leave in existing Settings controls. |

## Behavior and follow-ups

1. **Scope:** the draft replaces the document body at the build's profile URL. It cannot change the expected profile ID or network, and it cannot change build values or saved endpoint overrides that mask profile fields. The card names build fields that override the profile. Endpoint overrides remain in the existing Endpoints editor.
2. **Apply:** configuration, PXE, and services are created at boot. Save validates the document and reloads. It refuses to reload while a transaction is being sent.
3. **Recovery:** a saved draft can be cleared from Settings or either boot error screen. A broken live profile with no saved draft still requires fixing the config service or build URL.
4. **Consistency:** migration detection uses the same profile fetch wrapper as boot, so a draft remains the comparison target. Loading JSON from another URL imports its document only; artifact catalog URLs continue to derive from the build's original profile URL, so a changed pin requires matching artifacts there.
5. **Storage:** the draft is scoped to one tab and one profile URL. Loading a URL does not save or publish it. Save stores its validated JSON as the tab's draft, which can be reset with “Use live profile.” Export, field-level forms, and a display of saved endpoint precedence are UI follow-ups.
6. **Build boundary:** `VITE_CONFIG_EDITOR=true` gates both the Settings row and boot override. Preview and playground builds bake the flag into their bundles. Production builds should omit the editor UI and ignore stored drafts.

## Local setup

From a clean checkout, install dependencies and run `pnpm build-contracts` followed by `pnpm build:web-deps` at the repository root. Run `pnpm sandbox:up` from `packages/web-wallet`; it serves a generated sandbox profile at `http://localhost:8083/profiles/sandbox.json`. In a separate terminal in `packages/web-wallet`, start Vite with:

```shell
VITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json \
VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox \
VITE_CONFIG_EDITOR=true \
pnpm dev --host 127.0.0.1
```

Open `http://127.0.0.1:5173/settings?demo=recovery` for a seeded UI walkthrough, then Settings → Advanced → Config profile. Demo mode uses its own in-memory profile; a saved draft applies when the real wallet boots without `?demo=recovery`. Keep both local services running. If the wallet reports `profile fetch failed: Load failed`, check `http://localhost:8083/health` and restart the sandbox stack if that health check fails. A generated sandbox profile expires after 24 hours; rerun `pnpm sandbox:up` when it expires.

To test L1 chain 1 locally, the Vite build must set `VITE_NETWORK=mainnet` and point at a mainnet profile with `network: "mainnet"` and `shared.l1ChainId: 1`. `VITE_CONFIG_EXPECTED_PROFILE_ID` must equal that document's `profileId`; the ID is an identity string, not the chain selector, though using `sandbox` for a mainnet profile would be misleading. The mainnet profile must also satisfy the existing HTTPS endpoint, Oxide SHA pin, and Predicate screening rules. The generated sandbox profile cannot be changed to chain 1 inside the editor while the build still expects `sandbox` network, because schema validation rejects that combination.
