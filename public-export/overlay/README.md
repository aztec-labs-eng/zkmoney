# zk.money wallet

Source of the zk.money web wallet and the zk.money Desktop app. `EXPORT-MANIFEST.json` records the private source commit and the exact Oxide pin used for this export. This preview has not been released. Aztec is pinned to `6.0.0`.

## Layout

| Path | Contents |
| --- | --- |
| `packages/web-wallet` | The browser wallet (React + Vite). The PXE runs in the browser. |
| `packages/web-wallet-desktop` | The Electron launcher that serves the built web wallet locally. |
| `packages/core`, `contracts`, `sdk`, `front-core`, `wallet-features` | The wallet stack: shared types, Noir contracts and circuits, contract calls, app logic, and each wallet domain's screen logic. |
| `packages/config-client`, `passkey-web`, `design-system`, `metrics-policy` | Libraries that the wallet imports. |
| `packages/l1-contracts` | The zk.money L1 contracts in Solidity, their ABIs, and the TypeScript that calls them. |
| `packages/app-client`, `watcher-lib` | The L1 operation, quote and withdrawal clients, and the L1 log scanning and sanctions screening, that the relayer and the resolver use. |
| `packages/backend/oxide-relayer` | The relayer. See [Relayer](#relayer). |
| `packages/backend/resolver-service`, `packages/resolver-proof`, `packages/resolver-lib` | The SIPA resolver gateway, its proofs, and its resolution math. See [Resolver](#resolver). |
| `packages/oxide-build` | Builds the vendored Oxide packages. |
| `vendor/oxide` | The selected Oxide package dependency closure, the Oxide L1 contracts, and the refund circuits, at the commit in `EXPORT-MANIFEST.json`. |

## Prerequisites

| Tool | Version |
| --- | --- |
| Node.js | the release in `.nvmrc` |
| pnpm | 9.14.4 (`corepack enable`) |
| Yarn | 4 (`corepack` supplies it for `vendor/oxide/l1-contracts`) |
| Foundry (`forge`) | 1.8.5 |
| Aztec toolchain | 6.0.0 (`aztec`, `aztec-nargo`) |
| rsync, bash | any; macOS and Linux have them |
| Google Chrome | any; the desktop app opens the installed Chrome (or set `CHROME_PATH`) |

The contract build fetches Noir dependencies from github.com.

## Build

```shell
git clone --recursive <this repo>
cd zkmoney-public
pnpm install --frozen-lockfile
pnpm build-contracts        # Noir contracts, Oxide build, then the contracts package
pnpm build:web-deps
```

You must supply three values yourself: an Aztec mainnet node URL (`VITE_NODE_URL`), its API key if the node needs one (`VITE_NODE_API_KEY`), and an Ethereum mainnet RPC URL (`VITE_L1_RPC_URL`). The example files hold all other mainnet values.

### Web wallet

```shell
cp packages/web-wallet/.env.mainnet.example packages/web-wallet/.env.production
# Fill VITE_NODE_URL, VITE_NODE_API_KEY and VITE_L1_RPC_URL.
pnpm --filter @obsidion/web-wallet build
```

The build fetches the `prod-v5` config profile and bakes it into the bundle. The build fails if the profile, the network, or the Oxide pointer does not agree. The output is in `packages/web-wallet/dist`.

### Desktop app

```shell
cd packages/web-wallet-desktop
cp config/mainnet.env.example config/mainnet.env
# Fill VITE_NODE_URL, VITE_NODE_API_KEY and VITE_L1_RPC_URL.
npm ci
ENV_FILE=config/mainnet.env SKIP_MONOREPO_BUILD=1 pnpm build:web
pnpm start                  # run from source
pnpm dist:mac               # or dist:linux, dist:win
```

The installers are in `packages/web-wallet-desktop/dist`. They are not signed. macOS shows a Gatekeeper warning for an unsigned app.

See [packages/web-wallet-desktop/README.md](packages/web-wallet-desktop/README.md) for how the launcher serves the wallet under `wallet.zk.money`.

## Desktop releases

`.github/workflows/release-desktop.yml` builds the macOS, Windows and Linux installers and attaches them to a draft GitHub release.

1. In the repository settings, create the environment `production`. Add the secrets `WEB_WALLET_NODE_URL`, `WEB_WALLET_L1_RPC_URL` and, if the node needs one, `WEB_WALLET_NODE_API_KEY`.
2. Optional: add the signing secrets. The comment at the top of the workflow lists them. Without them, the installers are unsigned.
3. Push a tag: `git tag desktop-v0.1.0 && git push origin desktop-v0.1.0`. A tag with a hyphen, such as `desktop-v0.1.0-rc1`, makes a pre-release.
4. Review the draft release and publish it. The download links `releases/latest/download/zkmoney-desktop-mac-arm64.dmg` and the other installer names then resolve to it.

**Caution:** the node URL, the node API key and the L1 RPC URL go into every installer in plain text. Use endpoints that you can make public.

## Enclave host

The wallet sends signature requests to the Oxide enclave at the `enclaveUrl` in the Oxide manifest. `vendor/oxide/yarn-project/tee-proxy` is the host's HTTP front end. The EIF (Enclave Image File) build and the host tooling that starts it are in the Oxide repository, under `enclave/` and `tee-host/`, at the commit in `EXPORT-MANIFEST.json`. The portal accepts an enclave only if the portal owner approved its PCR0. Each new enclave must also be registered: `OxidePortal.registerTee` on L1, then the L2 consume into the token's `approved_signers`. The Oxide repository does this in `yarn-project/tee-registrar`.

To make the desktop app use your own host, set `OBSIDION_ENCLAVE_TARGET` or the enclave URL on the settings page.

## Relayer

`packages/backend/oxide-relayer` is the Oxide relayer. It completes L1 operations for users, so that users do not need ETH for gas. It builds on `packages/app-client`, `packages/watcher-lib` and `packages/l1-contracts`, and on Oxide packages in `vendor/oxide` from the Oxide commit in `EXPORT-MANIFEST.json`.

To build the relayer, clone the repository and run `pnpm install --frozen-lockfile` as in [Build](#build). Then run:

```shell
pnpm build-contracts        # writes the Broadcaster contract's artifact, among others
pnpm build:relayer          # builds the Oxide packages and the L1 contracts, then compiles the relayer
node packages/backend/oxide-relayer/dist/bin/oxide-relayer.js run --help
```

For the relayer configuration, see [packages/backend/oxide-relayer/README.md](packages/backend/oxide-relayer/README.md).

## Resolver

`packages/backend/resolver-service` is the SIPA resolver gateway. It answers the EIP-3668 (CCIP-Read) requests of the Resolver module: for an ENS name it returns a fresh SIPA (Segregated Incoming Payment Address) with a proof of the resolver circuit. The resolver does not watch or broadcast SIPAs. The wallet finds its own SIPAs. `packages/resolver-proof` generates the proofs from the pinned resolver circuit that `pnpm build-contracts` writes.

To build the resolver, clone the repository and run `pnpm install --frozen-lockfile` as in [Build](#build). Then run:

```shell
pnpm build-contracts        # writes the pinned resolver circuit, among others
pnpm build:resolver
node packages/backend/resolver-service/dist/main.js
```

The Resolver module accepts only proofs signed with a resolver key that is registered on L1. The public key of `OXIDE_RESOLVER_PRIVATE_KEY` must be the key of a resolver entry in the `NameRegistry`. For the configuration and the run modes, see [packages/backend/resolver-service/README.md](packages/backend/resolver-service/README.md).

## Circuits

These are the Noir sources of the Oxide circuits whose proofs L1 contracts verify. The refund circuits are in `vendor/oxide/noir-projects`, with their library `refund_lib`. The resolver circuit is in `packages/contracts/circuits`.

| Circuit | L1 verifier | Contract that uses the verifier |
| --- | --- | --- |
| `vendor/oxide/noir-projects/frozen_notes_refund` | `vendor/oxide/l1-contracts/src/generated/FrozenNotesRefundVerifier.sol` | `OxidePortal` |
| `vendor/oxide/noir-projects/frozen_deposits_refund` | `vendor/oxide/l1-contracts/src/generated/FrozenDepositsRefundVerifier.sol` | `OxidePortal` |
| `vendor/oxide/noir-projects/unprocessed_deposit_refund` | `vendor/oxide/l1-contracts/src/generated/UnprocessedDepositRefundVerifier.sol` | `OxidePortal` |
| `packages/contracts/circuits/resolver_circuit` | `packages/l1-contracts/solidity/src/pinned/PinnedResolverVerifier.sol` | The Resolver module |

To compile the circuits and check them against the verifiers, run [Build](#build) to `pnpm build-contracts`, then run:

```shell
pnpm build:oxide-circuits
```

For each circuit, the script writes `target/<circuit>.json` and the vk in `target/keys/vk`. It then generates a Solidity verifier from the vk. The script fails if this verifier is not the same as the verifier in the table. `@oxide/refund-proof` reads the compiled refund circuits from `target/`.

## Tests

Package test scripts have different environment requirements. Check a package's scripts before running its tests.

The desktop smoke test (`packages/web-wallet-desktop`, `pnpm test`) expects a time zone at UTC or east of UTC. In a time zone west of UTC, run it with `TZ=UTC pnpm test`.

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for third-party material.
