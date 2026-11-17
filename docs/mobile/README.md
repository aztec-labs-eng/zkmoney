---
title: The mobile app
---

# The mobile app

The mobile app is an Expo app for iOS and Android that runs the web wallet's own code. The wallet's logic is a web page with no interface: the sdk, front-core and a full PXE, as the browser wallet runs them. The app loads that page into a web view that never shows, and draws its screens in React Native from what the page reports.

## Why the wallet runs in a web view

The PXE needs WebAssembly to simulate circuits, to hash, sign and prove with bb.js, and to keep its sqlite store. bb.js ships one WebAssembly build, which needs shared memory and worker threads. A web view runs all of it unchanged, so the app takes a new Aztec version when the web wallet does, with no native port of any Aztec package. That keeps the rule against copying `@aztec/*` logic. The app's one native piece of Aztec is its prover, which is barretenberg itself at a pinned commit ([Proving](#proving)).

React Native's JavaScript engine, Hermes, cannot host the PXE. Its WebAssembly support is [a preview](https://tmikov.blogspot.com/2026/02/webassembly-comes-to-hermes_01829874520.html) that interprets a module and has no shared memory, so bb.js does not load. Hermes also has no worker threads and no store the PXE can open. An iOS app's own process may not compile code at run time, so any JavaScript engine inside it would interpret WebAssembly. A web view's process compiles it.

Two things would reopen the choice: Hermes shipping WebAssembly with shared memory in a React Native release, or Aztec publishing bb.js and the ACVM for React Native. The app's screens reach the page only through the bridge, so another host would change no screen.

The earlier native app took the other path. It replaced each WebAssembly package with a native one, and every Aztec release meant porting them again. It was removed in [#1941](https://github.com/aztec-labs-eng/obsidion-wallet/pull/1941).

iOS runs a web view's content in a process of its own, and so does Android, so the PXE's memory does not count against the app's.

## The packages

| Package | What it is |
| --- | --- |
| `packages/mobile-engine` | The page. A workspace member, built with Vite against sdk and front-core. `src/app` composes the wallet, `src/platform` holds the web view adapters, and `src/protocol.ts` types the bridge. |
| `packages/mobile` | The Expo app. It is outside the pnpm workspace, with its own lockfile, so React Native stays out of the monorepo's install. `modules/wallet-engine` holds its native code, in Swift for iOS and in Kotlin for Android ([the Android app](./android.md)): the web view's module, and on iOS the links module. In `src`, `views` holds a folder per view with its copy, when it has one; `logic` holds a folder per module of code with no UI (the engine client, and the rules and formatting the views use) with its copy and tests. |
| `packages/design/mobile` | The app's design system, `@obsidion/mobile-ds`: its tokens and React Native components, over [design-core](../conventions/design-core.md). It sits with the other design packages, but it is a member of the app's pnpm root, so React Native stays out of the monorepo's install. The app's Metro compiles it and resolves its imports from the app. |
| `packages/mobile-prover` | The build of [the native prover](./native-prover.md). A workspace member with no dependencies, which writes one framework per Aztec major version. |

The app takes two things from the page: its built `dist`, which `pnpm engine:sync` copies into the native module, and the types in `protocol.ts`, which the app's tsconfig maps by path. It takes the prover's built framework the same way, with `pnpm prover:sync`. At run time it imports no workspace package but design-core's dependency-free modules, which its design system imports from source. The app's README has [the steps to run it](../../packages/mobile/README.md#run-it-on-a-simulator).

## The bridge

The page and the app exchange JSON text, so neither side converts a value on the way.

- **State, from the page.** The page posts its whole `EngineState` each time it changes: whether the wallet is loading, ready or failed, which rollup it syncs and whether L1 confirmed it, where the PXE keeps its data, and whether the page can prove on several threads. Once an account signs in, the state adds its address, its name and its balance. The balance is whole base units as decimal text, because the amount can exceed what a JSON number holds. While the page runs work that iOS would pause with the app, the state adds `busy` ([Leaving the app](#leaving-the-app)). The native module keeps the last state, for an app that starts listening after the page posted it.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result: `blockNumber`, `signIn`, `signOut`, `createPasskey` ([Creating a passkey](#creating-a-passkey)), the four an account pays and asks with, `findTag`, `send`, `createPaylink` and `createRequestLink` ([Paying and requesting](#paying-and-requesting)), the three that keep its contact book, `addContact`, `renameContact` and `removeContact`, `classifyInput`, which reads what a pasted, scanned or tapped text opens ([Reading a link](#reading-a-link)), `openLink`, `closeLink` and `forgetPendingLink`, which open a paylink in the page, close it, and stop keeping it through a sign-in ([Opening a link](#opening-a-link)), and `openRequestLink`, which reads what a request link asks the account to pay ([Opening a request](#opening-a-request)). A request never rejects: the reply is `{ ok: true, value }` or `{ ok: false, failure }`, where `failure` holds a `WalletError` code. A page that cannot answer, because it has not loaded or iOS ended its process, gives `wallet.notReady`.
- **Signatures, from the page.** To send a transaction the page asks the app for the signed-in passkey's signature over the transaction's hash, and the app decides whether to ask iOS ([Signing a payment](#signing-a-payment)).
- **New passkeys, from the page.** During a sign-up the user confirmed, the page asks the app to create a passkey, and to read its PRF once when the creation gave none ([Creating a passkey](#creating-a-passkey)).
- **The app's lifecycle, from the app.** Swift calls the page's `zkmEngine.lifecycle` when the app leaves or returns to the foreground, and when iOS ends the background time it held. The page tells Swift when its work that needs that time starts and ends ([Leaving the app](#leaving-the-app)).
- **Proofs, from the page.** An app built with the native prover installs a second handler, named for the prover's Aztec major: `zkmProverV6`. The page asks for the handler of its own Aztec version, sends it a transaction's steps and gets the proof back ([Proving](#proving)). Both cross as base64, because a web view's messages carry no bytes.

A screen turns a failure's code into its own words. A passkey refusal is the exception: passkey-web words its refusals itself, so the failure carries the refusal's name and those words, and a screen shows them as they are. A failure's `detail` is debug text, and only a development build shows it.

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as a **Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, because a phone loses its network often. The signed-in account is a second **Service**, its deposits a **Task** and its balance a **Query**. In the app, `createEngineClient` turns the native module into a store that a screen reads with `useSyncExternalStore`.

### A flow on the bridge

The page's `src/protocol.ts` joins the bridge's types, and each area types its own in a file of `src/protocol/`: `account.ts`, `payments.ts`, `contacts.ts`, `activity.ts`, `passkeyCreation.ts`, `lifecycle.ts`, `links.ts` and `requestLinks.ts`. A new flow, such as a withdrawal, adds a file named after it, so two flows never edit the same lines. `protocol.ts` re-exports every file, and the app imports from it alone.

A flow crosses the bridge in two pieces:

- **One slice of state.** The flow's state is one serializable value in `EngineState`, or in its `account` when the flow belongs to the account, named after the flow, such as `withdraw`. The page computes it with a front-core **Selector** over its **Stores**, and the app draws it as it is. A screen reads where the flow stands from the slice, never from a reply.
- **One request, `<flow>Action`.** Its params name the action, as `{ action: "confirm" }`, with that action's own fields beside it. Its reply holds only what the state can't carry, such as a paylink's address, and `null` otherwise.

An action that sends a transaction asks for the passkey's signature, and `signedRequests` in `src/protocol/signing.ts` names it: `true` for a request whose every call signs, such as `send`, or the action that signs, such as `withdrawAction: "confirm"`. The app sends those through `requestSigned`, whose params type allows only that action. The build writes the same list beside the page as `signing.json`, and the native module reads it (`SigningPolicy.swift`, and `SigningPolicy.kt` on Android): it opens a signing window only for a request the list names, and for an action request only when its params name that action, so the flow's other actions open none. A new signed flow adds its entry to the list and changes no Swift or Kotlin.

The state carries the bridge's version, `protocol`. The app compares it with its own (`PROTOCOL` in the app's `src/logic/engineClient/engineClient.ts`), and when they differ it says it can't run the wallet, as for a page bundled from another build. `ProtocolVersion` types both values, so raising it fails each side's typecheck until that side is raised too. Raise it for a change that an app built before it would misread, such as a removed or renamed field or request. A new optional field doesn't need it.

## The web view

`modules/wallet-engine` owns one `WKWebView` for the life of the process. Reloading the app's JavaScript makes a new native module, which takes over the same web view: a second page could not open the PXE's data while the first holds it. The rules below are iOS's; [the Android app](./android.md#the-web-view) says how each holds there.

- It serves the page from the app bundle at `zkm-engine://app/`, through a URL scheme handler. A page loaded from a file URL gets no response headers, and the page needs the cross-origin isolation headers to share memory between its proving threads. WebKit treats the scheme as a secure context, so the page has OPFS.
- It sits in the app's window, one point wide and almost transparent. WebKit suspends a web view that is in no window.
- It refuses every navigation away from its own origin, and hears messages only from the page's own main frame. WebKit gives a message handler to every frame.
- It asks for mobile content, so its user agent names an iPhone and bb.js applies its own iPhone memory settings. A desktop user agent gets a Mac's sizes, which exhaust a phone's memory ([why](../conventions/bb-ios-settings.md#why-it-exists)).
- Safari can inspect it only in a debug build. A debug build also writes the page's uncaught errors to the device log, marked `[wallet page]`, because a hidden web view has no console.
- When iOS kills the web view's process to free memory, the module tells the app the page has no state, and loads the page again. The PXE opens the data it saved.

The PXE's data is sqlite over OPFS, in the web view's own storage, named by the rollup the boot checks settle on. Beside it, a second sqlite database named the same way holds what the web wallet keeps on disk of each account: its transfers, links and deposits, how far each of their scans got, and its contact book. A relaunch reads them back and scans only what is new, so a contact someone deleted stays deleted. A web view without OPFS keeps both databases in memory, and the state says so. Signing out deletes both.

The app is built for iPhone only. Nobody has run it on an iPad.

## The boot checks

The page runs the web wallet's checks before it opens the PXE's data. The rules are shared code, so one changes in one place. Each front builds its own L1 client and words its own refusals.

- **The profile's policy.** `assertProfilePolicy`, in `@obsidion/config-client`, refuses a profile with no Oxide deployment, a mainnet one that pins no deploy cut, and a dev or sandbox manifest on a durable network.
- **The rollup's identity.** The page reads the rollup's version and addresses from the profile's portal on L1, and asks the node for the same. `bootIdentity`, in front-core, judges the two reads: the node must agree with L1. When L1 gives no identity at all, the node's own answer stands in, because the node is always the build's own, and the state reports `identity` as `node`. The profile's rollup version must match too.
- **The pinned wallet.** The PXE's data is named after the rollup the check settled on, and the wallet takes that identity in place of the node's later answers.

A node or an L1 RPC that goes silent holds the boot for about 30 seconds. The node's read has that deadline in front-core, and the page's L1 client tries each of its two requests twice, for 7.5 seconds each. The L1 read has no deadline of its own: an RPC that answers and then stalls, or that asks the page to wait before a retry, holds the boot for longer.

A node, L1 RPC or profile that disagrees with L1 fails the boot with `config.invalid`. The L1 RPC is the profile's, or `VITE_L1_RPC_URL` when the build sets it.

The page leaves out what the web wallet does for cases the app does not have: a node or RPC the user set in Settings, a profile baked into the build for when the config service is down, and the zkJWT key comparison.

## Signing in

`signIn` takes a passkey's answer and opens the account it finds. Whoever asks the passkey picks the challenge and the wallet's two PRF salts, never the page. An account accepts a passkey's signature over a transaction's hash whatever domain it names, so a page that chose the challenge could have the passkey sign a payment.

The app asks in Swift (`modules/wallet-engine/ios/PasskeyPrompt.swift`). It picks a random challenge, asks iOS for a passkey of the build's domain with both salts, and hands the answer to the page's `signIn` itself, so the PRF outputs never enter the app's JavaScript. A release build refuses a `signIn` request that comes from that JavaScript.

The domain and the salts come from `passkey.json`, which the page's build writes beside the page: the domain from the web wallet's `VITE_PASSKEY_ENVIRONMENT`, and the salts from passkey-web's `prfSalts`. The app reads the file from its bundle, so Swift holds no copy of a salt. `pnpm engine:sync` refuses a page built for a domain that `app.config.ts` does not name.

iOS shows its passkey sheet only for a domain whose `apple-app-site-association` file lists the app's ID under `webcredentials`, and that the app's entitlement names. That file gives the app full passkey authority over every account on the domain, as the related-origins file does for a web origin. Each build of the app names one domain (`APP_VARIANT` in `app.config.ts`): the staging build, `money.zk.mobile.staging`, names `staging.zk.money`, and the store build, `money.zk.mobile`, names `auth.zk.money`. Each domain's file lists its build, and staging's lists the store build too. Both still list the prototype build, `money.zk.mobile-proto`, until no test phone runs it. The sandbox's passkeys live under `localhost`, which no app can be associated with. Android reads another file, the domain's Digital Asset Links ([the Android app](./android.md#signing-in)).

The page runs the web wallet's rule for a device that has never held the account (`src/app/signIn.ts`). The rules are passkey-web's and front-core's, and the page orders them:

1. Each PRF slot gives a candidate master key, behind passkey-web's gates on the answer.
2. The signature recovers to two possible public keys. The account a candidate predicts on Ethereum lists the keys installed on it. That list picks the passkey's key and gives the account's whole key set.
3. The Registry's record must name the address a candidate derives with that set. The account's name is the one the passkey carries, when it hashes to the name that record registered.

Only the passkey an account was created with derives its master key, so a backup passkey finds no account. An account registered only on a retired rollup finds none either. A refusal is passkey-web's own error, such as `NoWalletForPasskeyError`, worded for an iPhone.

The page then registers the account in the PXE. Its signer asks the app ([Signing a payment](#signing-a-payment)). A PXE holds one account. When it lists another account, from a sign-in on an earlier launch, the page deletes its data and boots the wallet again before it registers this one. The PXE lists an account once its registration finished. A page killed halfway through one leaves that account's keys unlisted, which this check cannot see: the PXE has no call that lists the keys it holds.

The master key stays in the page's memory, and nothing saves it between launches. A reload therefore signs the account out, though the PXE and the wallet database keep their data until the same account signs in again or another replaces it. `signOut` stops the PXE, deletes everything the page keeps on disk, every rollup's store included, and reloads the page. It needs no booted wallet. It reloads even when the delete fails, and its reply says which happened.

## The balance

A PXE that never held the account reads a balance of zero until it has three things. The page sets them up after a sign-in (`src/app/account.ts`):

- the token's immutables, read from its L1 portal and checked against the ones its bridge publishes (`portalTokenImmutables`, in front-core);
- the senders the account's notes are tagged by (`setupSipaDiscovery`);
- the account's swept deposits, which the PXE stores again from Ethereum. Storing one is a simulation and sends nothing. A deposit is stored on the token of the row it settled on, so a Savings deposit is stored too, though the state reports Main's balance alone.

A **Task** replays the deposits every minute with front-core's `scanSipaDeposits` and `claimSipaDeposits`, and a **Query** reads the balance every 15 seconds. The state's balance says `complete: true` only while the last pass stored every deposit and the last balance read succeeded. It says `false` while a pass fell short, and while a swept deposit has not reached L2, when the next pass comes after 15 seconds. The balance is read again after a deposit is stored and before `complete` turns true, so a complete figure never predates a stored deposit.

The page publishes nothing. A deposit sent to the account's name waits at its address until a wallet publishes that address, which the web wallet does and this page does not. Once it is published and swept, the page's next pass stores it.

## Paying and requesting

A signed-in account can send to a name, make a paylink and make a request link (`src/app/payments.ts`). The page calls the sdk's token and paylink services itself, as the keyboard prototype's page does.

- **A send to a name.** The page reads the name's account from the registry on Ethereum with front-core's `resolveTagViaRegistry`, when the user types the name and again when the payment is sent. It sends with `TokenService.sendToken`. The payment carries both names and the note, as the web wallet's does.
- **A paylink.** `PaylinkService.createPaylinkContract` puts the amount in a direct link's escrow. The link can be claimed for 30 days, after the web wallet's grace period. The reply holds the link once the node has the deposit. Its address is `<wallet>/link#…`, in the short form when the deployment announces links.
- **A request link.** front-core's `mintRequestLink` makes the web wallet's compact Receive code, `<wallet>/pay/<name>#…`, which asks for seven days. It carries the account's name and address, so an account whose passkey carries no name cannot ask. It sends no transaction.
- **Fees.** Each transaction pays through the SponsorFPC, which pays for any account off mainnet. The page refuses to pay on mainnet.
- **The TEE signer.** A send needs the token's co-signer, which a balance does not. The first payment connects it, through front-core's `openTeeSigner`.
- **One payment at a time.** The reply comes when the node has the transaction. The page refuses the next payment until that transaction is in a block, then reads the balance again. The sdk holds a send until the one before it is in a block, and a payment that waited there could outlast the two minutes the app allows its signature ([Signing a payment](#signing-a-payment)). The page gives up on a transaction after five minutes, so on a stalled network the next payment can still wait there and fail.
- **The page keeps no record of a payment.** The web wallet finds it on the chain. A paylink's address exists only in the reply, so the screen says to share it before leaving.
- **`<wallet>` is the network's web wallet** (front-core's `walletBaseUrl`). `VITE_LINK_ORIGIN` names another, such as a local one for the sandbox.

On the sandbox, a scripted run in a browser has the page send to another account's name, make a paylink that the web wallet claims and make a request link that the web wallet opens, with a virtual passkey standing in for iOS. No phone has paid.

## Creating a passkey

`createPasskey` creates a passkey for a name and holds what it derives from in the page, for the account that follows. It registers nothing, and the page refuses it once an account has signed in. The rules are the web wallet's: the page runs passkey-web's `runPasskeyCreation` on a phone, which checks the route, the provider and the backup flag, and reads the PRF again when the creation gave none. Only the ceremony underneath is the app's (`src/platform/passkeyCeremony.ts`), so no rule has a second copy.

- **The app asks, during a sign-up the user confirmed.** A screen sends `createPasskey` through `requestCreating`. While that request runs, `PasskeyCreator.swift` lets the page ask for one passkey within two minutes, and then lets it read that passkey's PRF once. It refuses any other time, while the app is not in front, and a read of any other passkey.
- **The page writes the passkey's name and handle, and nothing else.** The handle carries the name, as the web wallet's does, so a sign-in on any device reads it back. Swift picks the challenge, and the domain and the salts come from `passkey.json`, as for a sign-in. iOS asks for user verification, because a PRF read without it is another secret.
- **The PRF outputs go from Swift to the page**, as the reply to the page's own message, and never through the app's JavaScript. iOS hands back the attestation object, and the page reads the new key, its flags and its provider's id from it with passkey-web's parsers.
- **The new passkey signs from then on.** When `createPasskey` succeeds, Swift keeps the new passkey's id as the one that signs, as a sign-in does. The page creates one only while no account is signed in, so the id of a signed-in account's passkey never changes.
- **A closed sheet creates nothing.** The request ends as `aborted`. A sheet closed at the read ends it the same way, after iOS saved the passkey. Any failure after iOS saved the passkey carries `passkeyWritten`, so a screen can say a passkey was saved, as passkey-web's refusals do.
- **iOS creates a passkey on this phone alone**, through `ASAuthorizationPlatformPublicKeyCredentialProvider`. The app offers no security key, and passkey-web's phone route refuses a passkey another device made. If iOS gives no PRF output at creation, the read asks for Face ID a second time.
- **A sandbox build replays a recording.** iOS cannot ask under `localhost`, so `createPasskeyFromRecord` takes a `RecordedCreation`: the handle, iOS's answer and the read. Like a recorded sign-in, it must come from a passkey to throw away. A release build refuses it.

Nobody has created a passkey through the app on a phone yet. A failed creation leaves the passkey on the phone, where the person deletes it in the Passwords app: the page's call that asks a browser to forget one does not reach iOS.

## Reading a link

`classifyInput` tells the app what a pasted, scanned or tapped text opens (`src/app/input.ts`). The page runs front-core's `classifyInput`, the rule the web wallet's scanner uses, against the signed-in account's name, its address and the contacts it lists, or against no account when none has signed in. The rule takes a link on any wallet host (`/link`, `/p`, `/claim`, `/request`, `/r`, `/pay/<name>`, `/connect`), a bare fragment, a short link's seed, a name or an address, and never opens junk.

The reply is the destination's kind, with the name a pay link, a contact or a search names, or why the text opens nothing. It holds none of the text. A paylink's fragment is a bearer secret, so the app keeps the text it sent and opens the link with it. The page does not check a connect link's packet yet: the contacts work adds that check. No screen calls the request yet.

## Opening a link

`openLink` opens a paylink in the page, which shows it as the state's `openLink` until `closeLink` or the next `openLink` (`src/app/links.ts`). It needs no account: the page reads a link over its booted wallet, so a link opened before sign-in shows as one opened after. The view names the link by an `id` the page makes for each opening, and holds none of the link. The fragment is a bearer secret, so the page keeps it in memory and logs no part of it.

- **What opens.** Only an https link on `zk.money` opens anything, as on the native side ([Links](#links)). The page reads the link with front-core's `classifyInput` ([Reading a link](#reading-a-link)): a paylink on `/link`, `/p` or the legacy `/claim`, whole or as a short link. A paylink's page whose fragment reads as no paylink shows as `malformed`. Any other link, such as a request or a connect link, shows as `refused`.
- **A whole link.** front-core's `paylinkView` reads it from chain, as the web wallet's link page does. It shows as `unclaimed`, `claimed`, `expired` or `retired`, with the amount, the note, the sender's name, the funding transaction and the claim window once the escrow note is read, and the chain's time of the read. While the note is unread the page reads again every 5 seconds, 12 times at most. A link locked to an email shows as `refused`, because the app neither makes nor claims one.
- **A short link.** front-core's `shortLinkLookup` looks its seed up on chain every 5 seconds until the transaction that announced it lands, and the page then reads the whole link. A link made with another version shows as `refused`. A link whose transaction has not landed after ten minutes shows as `notFound`, and opening it again looks again.
- **While the page reads**, and while the wallet boots, the link shows as `resolving`.
- **A link opened signed out.** A link opened before any account has signed in is pending: the state's `pendingLink` names it by its `id`, and it stays open through a sign-in, so the app can reopen it once the account is in. It stops being pending when the app closes it, when `forgetPendingLink` asks, when the account signs out, and when another link opens in its place. A claim of the link will forget it once the claim lands; claiming is not built yet. Like the link, it lives in the page's memory alone, so it does not outlive the page.
- **Nothing goes to disk.** The page keeps each link's last read in memory, where the web wallet keeps it in the tab's storage. The view's `voucher` is not read yet: the claim to Ethereum that needs it is not built.

## Opening a request

`openRequestLink` reads what a request link asks the signed-in account to pay (`src/app/requestLinks.ts`). It sends nothing: the payment that carries the request's id is not built yet. The checks are front-core's `RequestLinks`, a copy of the web wallet's pay page, so both fronts refuse the same links.

- **What opens.** Only an https link on `zk.money`: a payee's pay page, `/pay/<name>`, with or without a request, a request link on `/request`, or a short one on `/r`. A bare pay page asks for any amount, under an id the page makes for that opening, and the reply marks it `standing`. Any other link, and a pay page whose request names another payee, gives `unreadable`.
- **The link's own terms.** A link past its expiry, or one that names another rollup or another token, gives `expired`, `wrongNetwork` or `wrongToken`. The Receive code the page makes names neither, so it opens on any rollup.
- **The payee.** The page reads the name from the registry on Ethereum, as a payment would reach it. A name no account holds gives `unknownPayee`, and one still on a retired rollup gives `notUpgraded`. When the name now names another address than the one the link pins, the page reads the account's address history: `requesterMoved` when the account held the pinned address before, as after a backup passkey moved it, `requesterChanged` when it never did, and `requesterMismatch` when the history can't be read in 8 seconds. A registry that can't be read fails the request with `contact.unavailable`.
- **A short link.** front-core's `shortLinkLookup` looks its seed up on chain every 5 seconds, as for a paylink. A link whose transaction has not landed after ten minutes gives `pending`, and opening it again looks again. Closing the link, opening another and signing out stop the lookup, and the request fails with `aborted`.
- **A link opened signed out.** The reply is `pending`, and the state's `pendingLink` names it until an account signs in, so the app can open it again then. A request link is no open link: it closes the one that is open, and its `id` names no `openLink`.
- **The reply** holds the payee's name, the amount when the link asks for one, the note, the request's id and the address the link pins. It holds no part of the link, and the page logs none.

## Signing a payment

An account verifies a passkey's signature over a transaction's hash. So a payment needs the passkey to sign a hash the page built, which is what [signing in](#signing-in) never lets a page do.

- **The page asks, and Swift decides.** The page posts the hash to the app (`src/platform/host.ts`). `PaymentSigner.swift` asks iOS only while a request the user has just confirmed is running: a screen sends a payment through `requestSigned`, which allows one signature for the length of that request, and for two minutes at most. The native module takes only the requests the page's signing policy names ([A flow on the bridge](#a-flow-on-the-bridge)). It runs one such request at a time. It refuses a hash that arrives at any other time, or while the app is not in front.
- **Only the passkey that signed in signs.** Swift keeps that passkey's id from the sign-in and asks iOS for it alone. The page never names a passkey. Swift forgets the id whenever a page loads, which a sign-out and a page whose process ended both lead to.
- **The page checks the answer** before it proves anything (`src/app/signer.ts`): the signature is the account's key's, by passkey-web's `signatureMatchesKey`, and it is over the hash the page asked for.
- **Swift cannot read what the hash pays.** The page builds it, so the passkey sheet approves whatever the bundled page built for the request the user confirmed.
- **A closed sheet sends nothing.** The request ends as `aborted`, and the pay sheet returns to its review with no message.
- **A sandbox build cannot pay.** It signs in with a recorded answer, and a recorded answer cannot sign a new hash.

## Proving

A transaction carries one proof, the Chonk proof, and making it is the step that needs a phone's memory and time. The app makes it natively when its build holds [the native prover](./native-prover.md) of the page's Aztec version. Otherwise the page makes it with bb.js, as the web wallet does on an iPhone. The state's `prover` says which.

The page gives the PXE Aztec's own prover with one method replaced (`src/platform/nativeProver.ts`). That method writes the transaction's steps with Aztec's `serializePrivateExecutionSteps`, sends them to the app, and reads the proof back with `ChonkProofWithPublicInputs.fromBufferArray`. The rest of that prover, which simulates the kernel circuits, runs in the page as before. The page calls Aztec's code and copies none of it.

In the app, `ChonkProver.swift` writes the steps to a file and calls the framework's one function on a thread with an 8 MB stack, the size barretenberg's command line proves on. It returns the proof in the two forms the PXE takes.

- **The steps are the transaction's private inputs.** Their file is unreadable while the phone is locked, and is deleted when the proof ends. A launch deletes the file of a proof that a killed app left behind.
- **The CRS is downloaded.** It sits in the app's caches, which iOS may empty, and the prover fetches what a proof needs over plain HTTP. It checks what it downloads against hashes built into the framework before it keeps it. Later proofs read the kept copy unchecked.
- **The phone's memory picks the mode.** A phone that reports under 3 GiB of memory proves in the framework's low memory mode, and any other in normal mode (`ChonkProver.swift`). A phone sold with 3 GB reports less, so it takes low memory mode. The app chooses once, because a low memory proof changes the framework's allocator and its memory budget for the rest of the process. [The prover's doc](./native-prover.md#parity-test) has each mode's measurements.
- **Low memory mode writes a proof's data to files in the app's temp folder** ([what that costs](./native-prover.md#what-the-pin-costs-and-when-it-goes)). The app refuses to start a low memory proof with under 1 GiB free on disk at that moment. The figure is a guess. It goes if the framework's wrapper sets barretenberg's `storage_budget`, which could turn a full disk into an error.
- **The framework is built from code upstream has not approved.** [Its pin](./native-prover.md#the-pin) is ahead of the v6 release for low memory mode alone. So every native proof runs that code over the transaction's private inputs, and a phone in normal mode does so for a benefit it does not take.
- **A proof pauses once the app's background time runs out.** The app holds about 30 seconds of it while a proof runs ([Leaving the app](#leaving-the-app)). Then iOS suspends the app, and the proof goes on when the app returns. It is lost if iOS ends the app first.
- **Each proof writes to the device log, in Release too**, under the app's bundle id with the category `prover`: when it started, then how long it took, its memory mode, whether it succeeded, the proof's size, and how many files and bytes of the CRS it downloaded. The framework downloads inside its one call, so a proof that downloaded counts that time in its own, and the next proof shows proving alone. A proof the app was suspended through counts the suspension too. The app compares the CRS files' sizes, not their dates, which the App Store asks a reason for. The log holds those numbers and the mode, never the steps or the proof. A failure names its step, `free storage`, `files` or `framework`. Its reason is the framework's own text, which could quote an input, so the log keeps it private, and a device shows it only to an attached debugger.
- **The app carries one Aztec version's prover.** `scripts/sync-prover.mjs`, the module's podspec, `ChonkProver.swift` and `EngineHost.swift` name version 6. An app that carries a second version, as during a migration, needs each of them once more.
- **The app's minimum is iOS 18.4.** The app links the framework, which loads on no earlier iOS. Signing in also needs iOS 18.0, the first iOS that gives an app a passkey's PRF outputs. `app.config.ts` and the module's podspec set it, and `pnpm prover:sync` refuses a framework that needs a later iOS than either.

No transaction of the wallet's own has gone through the native prover: a simulator holds no passkey that could sign one. No phone has run it either.

## Leaving the app

iOS suspends an app soon after it leaves the foreground, and the web view with it. Work in the page stops there and goes on when the app returns, unless iOS ends the app first, which loses it. A payment is safe once the node has its transaction: the chain finishes it with no app running.

- **The app tells the page where it is.** `AppLifecycle.swift` calls the page's `zkmEngine.lifecycle` with `background` when the app enters the background, and with `foreground` when it returns. A page that loads hears where the app is with its first state. In the background the page's Tasks and Queries pause, as the web wallet's do in a hidden tab, so they spend none of the app's background time. On return each runs at once, and the page wakes every other poll that waits on its pace (`Pace.wake`).
- **The page asks for time.** `backgroundWork`, in `src/app/lifecycle.ts`, runs the page's long work. It posts `{ kind: "work", body: "start" }` when the first piece starts and `"end"` when the last settles, and Swift holds a `UIApplication` background task in between. A payment holds it from the request until the node has the transaction, not until the block. A native proof holds a task of its own in Swift. No background mode is needed, so `app.config.ts` does not change.
- **The time is short.** iOS gives about 30 seconds once the app leaves the foreground. That covers a short trip out of the app, not a bb.js proof or a slow node, so the person still needs to keep the app open.
- **When the time runs out**, iOS calls the task's expiration handler. Swift ends the task and calls `lifecycle` with `expired`, which the page hears when it next runs. The page marks the work that was running as interrupted and aborts the `expired` signal `backgroundWork` gave it, so a record of that work can say so. The work goes on if the app returns.
- **The state says what runs.** `EngineState.busy` lists the work that needs the app open, `send` or `createPaylink`, and says whether iOS ended its time. A screen that shows it asks the person to keep the app open. None draws it yet.
- **The page listens to the app, not to `visibilitychange`.** By WebKit's source, a web view in a window is visible only while its app is out of the background, so the page's own `visibilitychange` should follow the app. Nobody has watched it on a phone, and the event can come after iOS has suspended the page, so the app tells the page instead.
- **The web view's process is WebKit's to run.** A native proof runs in the app's process, which the background task keeps running. Proving with bb.js, and sending, run in the web view's process. By WebKit's source, WebKit keeps that process running while a request from the app is in flight, which a payment is, and asks iOS for the app's background time itself. Nobody has watched either on a phone.

## Links

A tapped paylink, request or connect link on a host the build names opens the iOS app, whether it was running or not ([The store build's settings](#the-store-builds-settings)). A paylink's fragment is a bearer secret, so the link goes from iOS to the page and never through the app's JavaScript:

1. `UniversalLinkSubscriber` hears the link from the app delegate, keeps it if it is an https link on `zk.money`, and tells the app a link arrived (`modules/wallet-engine/ios/UniversalLinks.swift`). The event carries nothing.
2. Once the page has loaded, the app asks the native module to open the link (`src/logic/links/links.ts`). The module hands it to the page's `openLink`, which opens it as the state's `openLink` ([Opening a link](#opening-a-link)).
3. No screen draws that state yet, so the app also opens each link in Safari, where the web wallet takes it. iOS is reported to open an app's own universal link there rather than in the app, which no phone has confirmed yet. Should iOS hand the link back within five seconds, the app drops it instead of opening it again.

React Native's `Linking` also receives the URL. Nothing in the app reads it, and nothing should.

The links module is iOS's alone. Android has no app links yet, so the app there loads no links module and opens no link (`modules/wallet-engine/links.ts`).

## The store build's settings

`packages/mobile/app.config.ts` holds what App Store Connect checks on each upload. `ios/` is generated from it, so `expo prebuild` runs again after any change.

- **Two builds.** `APP_VARIANT` picks one when `ios/` or `android/` is generated. `store` is the App Store build, `money.zk.mobile`, on production's passkey domain. `staging`, the default, is `money.zk.mobile.staging` on staging's, named "zk staging" on an iPhone's home screen. Their IDs differ on both platforms, so both install on one phone, and App Store Connect takes only the store build under the store record.
- **Version and build number.** `version` is the version the store shows: 1.0.0 for the first release, raised by hand for each one after. `ios.buildNumber` is the minute, in UTC, of the `expo prebuild` that wrote `ios/`, as `YYYYMMDDHHMM`. App Store Connect refuses a build number it already has for a version, so each upload comes from its own `expo prebuild --clean`, and two prebuilds a minute or more apart never collide.
- **No custom URL scheme.** Expo adds the bundle ID as one to every build. `ios.infoPlist` sets `CFBundleURLTypes` to an empty list, which keeps Expo's out of the Info.plist: a paylink's fragment is a bearer secret, and any app can claim a custom scheme ([Links](#links)).
- **Universal links.** `ios.associatedDomains` names `applinks:` for the variant's apex and wallet host: `zk.money` and `wallet.zk.money` for `store`, `staging.zk.money` and `wallet.staging.zk.money` for `staging`. Each host's `apple-app-site-association` lists the build's app ID for the pages a link opens on (`/link`, `/p`, `/request`, `/r`, `/pay/<tag>` and `/connect`), so iOS opens those links in the app ([Links](#links)).
- **Export compliance.** `ios.config.usesNonExemptEncryption` writes `ITSAppUsesNonExemptEncryption` as true, so an upload does not ask the encryption questions each time. The page encrypts and decrypts notes with AES-128 in barretenberg's WebAssembly (`Aes128` in `@aztec/foundation`, and the Oxide token's note delivery), which is encryption beyond the operating system's. The export classification that follows (an exemption, or a self-classification report) is a legal call that nobody has made yet.
- **Launch screen.** iOS shows `assets/LaunchScreen.storyboard` until the app draws its first frame: the canvas color, `#070707`, and nothing else. A config plugin in `app.config.ts` copies it over the storyboard of Expo's template, which points at an image the app does not have.
- **Privacy manifests.** Apple asks each binary that calls a required-reason API to say why ([Describing use of required reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)).
  - The app's manifest, from `ios.privacyManifests`, declares disk space for `E174.1`: `ChonkProver.swift` reads the free space before a low memory proof and refuses one under 1 GiB. When `pod install` runs, React Native adds its own entries and those of each pod that ships a manifest in its `resource_bundles`.
  - The `WalletEngine` pod ships the same declaration, in `modules/wallet-engine/ios/PrivacyInfo.xcprivacy`.
  - The prover framework carries `packages/mobile-prover/src/PrivacyInfo.xcprivacy`, which declares file timestamps for `C617.1`: barretenberg calls `stat` and `fstat` on the cached CRS files in the app's caches folder (`get_bn254_crs.cpp`). Its build refuses a slice that imports a required-reason C function whose category the manifest does not declare, and `pnpm prover:sync` refuses a framework without a manifest ([the native prover](./native-prover.md#build)).
  - Each manifest says the app tracks nobody and collects no data type. Whether the page's requests to the node, the L1 RPC and the account service count as collected data is a legal call that nobody has made yet, and the App Store's privacy answers must agree with it.
  - Xcode's privacy report on an archive, and the email Apple sends after an upload, are the checks that these declarations are complete. Neither has run.

## What the app does

The app boots the PXE against the node its config profile names. Its screens copy the web wallet's phone layout, with its font, colors, icons and words, and show only what the page can do. Deposits, withdrawals and notifications have no place on screen. The page's state picks the screen (`src/logic/screen/screen.ts`):

- **The boot screen**, while the wallet starts or after it failed to: the web wallet's spinner and "Loading zk.money…", with the failure's words while the page tries again.
- **The landing**, once the wallet is ready: the web wallet's landing, with Log in in place of Create Account. Log in asks iOS for a passkey and signs in the account the page finds. Dismissing the sheet returns to the landing with no message. The button is disabled in a build that cannot sign in.
- **The shell**, once an account is signed in: the web wallet's phone header, page and tab bar (`src/views/Shell/Shell.tsx`). The header's search looks a name up as the user types, and a name that can be paid opens the pay sheet. The menu holds the pages and Log out, which asks first, as the web wallet does, and keeps the menu up until the page has signed out. The page's last state shows the account until its reload, so the shell waits for that. When the delete failed, the landing says the data stayed.

The shell has the three pages of the web wallet's tab bar that the app can fill:

- **Home**: the balance, with Receive and Send. The balance is in dollars, floored to the cent, as the web wallet shows it. The page says so while a deposit may be missing from the figure.
- **Requests**: the web wallet's New request page. It makes a request link for the amount, or none for any amount, and the note as the user types, and shows it as the web wallet's code with Share link. An account whose passkey carries no name cannot ask.
- **Send**: Send via paylink, the web wallet's "What is a paylink?" explainer, and the recent contacts, with View all contacts.

A send to a name and a paylink open the web wallet's pay sheet (`src/views/PaySheet/PaySheet.tsx`): an amount within the balance and a note, a review, then the passkey while the page proves. A send ends on what was sent. A paylink ends on the link, with Share and Copy paylink. Leaving a paylink that was never shared or copied asks first, because the app shows it nowhere else.

A sandbox build cannot ask for a passkey, so a development build of one signs in with a test passkey's recorded answer, which it reads from `EXPO_PUBLIC_TEST_PASSKEY` ([how to set it](../../packages/mobile/README.md#sign-in-on-a-sandbox-build)). The page takes a recorded answer as it takes a fresh one, because it never picks the challenge. The answer holds the PRF outputs that derive the account's master key, so it must come from an account to throw away. The app uses it only when iOS cannot be asked (`src/logic/passkey/passkey.ts`). A release build never reads the variable, so a release build of a sandbox page cannot sign in. No build signs in on mainnet, because of where keys rest (below).

These are not built:

- **Creating an account.** The app can create a passkey ([Creating a passkey](#creating-a-passkey)), but no screen asks for one, and nothing opens an account with it yet.
- **Sessions.** The web wallet builds its **Page** and **Session** in `web-wallet/src`, which no package may import. Signing in, a balance and a payment do not need them. Activity, a payment's record and everything else the **Session** owns need that composition moved down to front-core.
- **A request sent to a name.** The web wallet delivers one to the other wallet over XMTP. The page has no XMTP client: the web wallet's sits in `web-wallet/src`, and each page that started one would add an installation to the account's XMTP inbox, which holds ten. A request from the app is a link.
- **The links an account made.** The app lists none and takes none back. The account's master key finds its paylinks again (`PaylinkService.recoverPaylinks`), which no screen uses.
- **Vouchers and short request links.** The web wallet's paylinks carry a voucher, with which someone who has no account can claim. A paylink from the app carries none. A request link from the app is the whole code, where the web wallet can announce a short one.
- **Mainnet fees.** Mainnet's SponsorFPC holds no funds. The web wallet pays through the ClaimFPC's rails, and the code that picks a rail lives in `web-wallet/src`.
- **Where keys rest.** The PXE's data sits in the web view's default data store, which iOS includes in device backups. Once an account signs in, that data holds its viewing keys until `signOut` or another account's sign-in deletes it. The wallet database beside it holds the secret of each link the account made, which can claim the link, in the same backups. That needs a decision before the app signs in on a network with real funds, so the app refuses to sign in on mainnet. Android keeps the data out of cloud backups, but not out of a transfer to a new phone ([Android](./android.md#where-keys-rest)).
- **Screens for links.** A link opens the iOS app, which opens it in the page and hands it on to the web wallet in Safari ([Links](#links)). Claiming a paylink, paying a request and adding a contact from a link are not built. A paylink's screen draws the page's `openLink` state, and the page keeps the link.
- **App links on Android.** A link opens the web wallet in the browser there, never the app.

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats three small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore` does.

A package below both fronts should own them, beside `passkey-web`.

It also orders shared rules its own way in two places, where the web wallet's ordering lives in `web-wallet/src`:

- `src/app/signIn.ts` is the fresh-device branch of the web wallet's `enterOnce` (`features/onboarding/oxideOnboarding.ts`), with the catalog's account factories as `features/registration/oxideGenerations.ts` lists them;
- `src/app/account.ts` reads the deployment's facts as `app/pageChain.ts` does, builds the identity catalog as `oxideGenerations.ts` does, and derives the deposit keys and wires the scan as `features/deposit/sipaRail.ts` and `sipaTasks.ts` do, without the parts that publish or that a screen watches.

A rule that changes in front-core or passkey-web reaches both fronts. A step the web wallet adds to its own ordering does not reach the page. The page's bundle is also larger than it needs to be, about 80 MB: front-core has one entry point, so importing its **Service** and **Store** brings in all of it.
