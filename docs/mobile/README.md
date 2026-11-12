---
title: The mobile app
---

# The mobile app

The mobile app is an Expo app for iOS that runs the web wallet's own code. The wallet's logic is a
web page with no interface: the sdk, front-core and a full PXE, as the browser wallet runs them. The
app loads that page into a web view that never shows, and draws its screens in React Native from
what the page reports.

## Why the wallet runs in a web view

React Native's JavaScript engine, Hermes, cannot run WebAssembly. The PXE needs WebAssembly to
simulate circuits, to prove with bb.js and to keep its sqlite store. A web view runs all three
unchanged, so the app takes a new Aztec version when the web wallet does, with no native port of
any Aztec package. That keeps the rule against copying `@aztec/*` logic.

The earlier native app took the other path. It replaced each WebAssembly package with a native
one, and every Aztec release meant porting them again. It was removed in
[#1941](https://github.com/aztec-labs-eng/obsidion-wallet/pull/1941).

iOS runs a web view's content in a process of its own, so the PXE's memory does not count against
the app's.

## The two packages

| Package | What it is |
| --- | --- |
| `packages/mobile-engine` | The page. A workspace member, built with Vite against sdk and front-core. `src/app` composes the wallet, `src/platform` holds the web view adapters, and `src/protocol.ts` types the bridge. |
| `packages/mobile` | The Expo app. It is outside the pnpm workspace, with its own lockfile, so React Native stays out of the monorepo's install. `modules/wallet-engine` is its one native module, in Swift. |

The app takes two things from the page: its built `dist`, which `pnpm engine:sync` copies into the
native module, and the types in `protocol.ts`, which the app's tsconfig maps by path. It imports no
workspace package at run time. The app's README has
[the steps to run it](../../packages/mobile/README.md#run-it-on-a-simulator).

## The bridge

The page and the app exchange JSON text, so neither side converts a value on the way.

- **State, from the page.** The page posts its whole `EngineState` each time it changes: whether
  the wallet is loading, ready or failed, where the PXE keeps its data, and whether the page can
  prove on several threads. The native module keeps the last state, for an app that starts
  listening after the page posted it.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result. A
  request never rejects: the reply is `{ ok: true, value }` or `{ ok: false, failure }`, where
  `failure` holds a `WalletError` code. A page that cannot answer, because it has not loaded or
  iOS ended its process, gives `wallet.notReady`.

A screen turns a failure's code into its own words. A failure's `detail` is debug text, and only
a development build shows it.

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as
a **Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, because a
phone loses its network often. In the app, `createEngineClient` turns the native module into a
store that a screen reads with `useSyncExternalStore`.

## The web view

`modules/wallet-engine` owns one `WKWebView` for the life of the process. Reloading the app's
JavaScript makes a new native module, which takes over the same web view: a second page could not
open the PXE's data while the first holds it.

- It serves the page from the app bundle at `zkm-engine://app/`, through a URL scheme handler. A
  page loaded from a file URL gets no response headers, and the page needs the cross-origin
  isolation headers to share memory between its proving threads. WebKit treats the scheme as a
  secure context, so the page has OPFS.
- It sits in the app's window, one point wide and almost transparent. WebKit suspends a web view
  that is in no window.
- It refuses every navigation away from its own origin, and hears messages only from the page's
  own main frame. WebKit gives a message handler to every frame.
- It asks for mobile content, so its user agent names an iPhone and bb.js applies its own iPhone
  memory settings. A desktop user agent gets a Mac's sizes, which exhaust a phone's memory
  ([why](../conventions/bb-ios-settings.md#why-it-exists)).
- Safari can inspect it only in a debug build. A debug build also writes the page's uncaught
  errors to the device log, marked `[wallet page]`, because a hidden web view has no console.
- When iOS kills the web view's process to free memory, the module tells the app the page has no
  state, and loads the page again. The PXE opens the data it saved.

The PXE's data is sqlite over OPFS, in the web view's own storage, named by rollup. A web view
without OPFS keeps it in memory, and the state says so.

The app is built for iPhone only. Nobody has run it on an iPad.

## What the app does

The app boots the PXE against the node its config profile names, shows the page's state, and asks
the page for the newest block. The page proves with bb.js, as the web wallet does on an iPhone.

It has no accounts, so it holds no keys and no funds. These are not built:

- **Accounts and passkeys.** The master key comes from a passkey under `auth.zk.money`, so the app
  needs an `apple-app-site-association` file on that host that names its bundle id. That file gives
  the app full passkey authority over every account, as the related-origins file does for a web
  origin.
- **The web wallet's boot checks.** The page trusts the profile and the node as it finds them. The
  web wallet also checks the profile against its policy and the node's rollup against L1, and
  names its stores after the rollup that L1 reports. Those checks live in `web-wallet/src`, and
  the page needs them before it handles an account.
- **Sessions.** The web wallet builds its **Page** and **Session** in `web-wallet/src`, which no
  package may import. The mobile page needs that composition moved down to front-core before it
  can open a session. Signing out must also end the page: reloading the app's JavaScript leaves
  the web view, and whatever it holds in memory, in place.
- **Where keys rest.** The PXE's data sits in the web view's default data store, which iOS
  includes in device backups. That needs a decision before the PXE holds an account's keys.
- **Native proving.** A native barretenberg prover replaces only the final Chonk proof, through
  the PXE's `proverOrOptions`.
- **Paylink deep links.** A paylink's fragment is a bearer secret, and iOS does not reserve a
  custom URL scheme for one app. Expo registers the bundle id as such a scheme in every build.
  Paylinks must open the app through universal links only, and the app must ignore a URL that
  arrives on a custom scheme.
- **Android.**

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats three small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore`
  does.

A package below both fronts should own them, beside `passkey-web`. The page's bundle is also
larger than it needs to be, about 80 MB: front-core has one entry point, so importing its
**Service** and **Store** brings in all of it.
