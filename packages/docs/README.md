# zk.money docs

The product docs, served at **docs.zk.money** (on staging, `docs.staging.zk.money`).

```shell
pnpm dev        # Docusaurus dev server, with draft FAQ entries
pnpm build      # Production build to dist/
pnpm serve      # Serve dist/
pnpm test       # vitest run
pnpm typecheck  # tsc --noEmit
```

## Local development

`pnpm dev` renders the real pages; there is nothing to mock.
