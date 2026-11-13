---
title: Trust assumptions
---

# Trust assumptions

What the wallet assumes rather than defends against. A bug, audit finding or security report whose trigger needs one of these assumptions to fail is out of scope. Cite the IDs in triage evidence.

## TA-1 L1 and L2 endpoints are trusted

The wallet trusts its L1 RPC and L2 RPC endpoints. Each is either the wallet's default or one the user explicitly and knowingly set in place of it. If a default becomes unreachable, the user can always set their own instead. The same holds for the RPC endpoint of each chain the features document names: each is the document's default or one the user set in Settings in its place. Nothing else can change an endpoint; any way to do so is a security bug.

## TA-2 The operator's build and config profile are trusted

The wallet trusts the build it runs and the config profile it loads, including the default endpoints and the deployment the profile names. The profile comes only from the URL the build names, or from one the user explicitly sets in its place. Nothing else can change the profile the wallet loads; any way to do so is a security bug.

The features document beside the profile is trusted the same way, including the bridge endpoints and contracts it names. Its URL derives only from the profile's. It cannot change anything the profile pins, and it names Oxide contracts only through Oxide features of the profile's pinned deployment.

## TA-3 The user's device is trusted

The wallet trusts the device it runs on: its operating system, browser, browser extensions and passkey authenticator. A finding that needs malware, a malicious extension or access to the unlocked device is out of scope. Other websites, and any link, paylink or message the user opens, are not trusted.
