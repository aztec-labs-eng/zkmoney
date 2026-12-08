# Serve the wallet at a public URL

A browser on another machine cannot reach the stack's `localhost` ports. Put the dev server behind any https tunnel or reverse proxy (ngrok, a Codespaces or Capy published port, Tailscale Serve, a proxy of your own) and name its origin in `SANDBOX_PUBLIC_ORIGIN`. Only port 5173 has to be reachable. On Capy, follow [Remote preview on Capy](SKILL.md#remote-preview-on-capy) instead.

1. Publish port 5173 over https and note its origin, for example `https://wallet-dev.ngrok.app`.
2. Write the origin into `packages/web-wallet/.env.local`, which git ignores. A running dev server restarts itself when the file changes. A shell export also works, and wins over the file.
   ```shell
   echo SANDBOX_PUBLIC_ORIGIN=https://wallet-dev.ngrok.app >> packages/web-wallet/.env.local
   ```
3. Run `pnpm sandbox:up --wallet`. It starts only what is not running, so it is also the command to rerun after the machine restarts. A run started while another is going waits for it.
4. Open the public URL.

Treat the URL as a secret. Anyone who has it can read this checkout's source through the dev server and call the sandbox's anvil, node, config service and resolver, so share it only with people who may read the repository.

With `SANDBOX_PUBLIC_ORIGIN` set, the dev server (`packages/web-wallet/serviceMounts.ts`):

- accepts the public host, which vite's host check otherwise refuses with 403. A forwarder that rewrites `Host` to `localhost:5173`, as Capy's does, gets the page either way, but without the next point every sandbox request goes to the viewer's own `localhost`;
- runs a script before the app that sends each request for a loopback service to the path the dev server always serves it at on its own origin: `/svc/node` (8080), `/svc/l1` (8545), `/svc/config` (8083), `/svc/resolver` (5070), `/svc/account` and `/svc/enclave`;
- uses the public host as the passkey RP. A local build may name any host outside zk.money; a deployed environment's RP cannot change ([browser passkey RPs](../../../internal-docs/account/web-passkey-rps.md)).

The profile, the Oxide manifest and the chain keep their `localhost` URLs, because the sandbox writes the manifest's resolver gateway URL into the operator record on L1, and SIPA discovery still matches that URL for a `sandbox.json` written before the manifest named its `resolverOperator`. So only where a request goes changes. Analytics has no mount: point `VITE_ZKMONEY_API_URL` at `/svc/usage` and `ANALYTICS_TARGET` at `http://localhost:5090`.

`sandbox:up --wallet` binds the dev server to 127.0.0.1, which a tunnel or port forwarder on the same machine dials. A plain `pnpm dev` binds vite's default `localhost`, which can be `::1` alone, so start it with `--host 127.0.0.1` behind a tunnel, or `--host` for a proxy in another network namespace such as a container.

Only the dev server reads `SANDBOX_PUBLIC_ORIGIN`: a build, `vite preview` and the e2e suites in the same checkout still serve at localhost. Remove the line to go back to `http://localhost:5173`. Under public mode that page still works, but its passkeys belong to the public host.
