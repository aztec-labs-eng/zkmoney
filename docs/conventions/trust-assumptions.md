---
title: Trust assumptions
---

# Trust assumptions

What the wallet assumes rather than defends against. A bug, audit finding or security report whose trigger needs one of these assumptions to fail is out of scope. Cite the IDs in triage evidence.

## TA-1 L1 and L2 endpoints are trusted

The wallet trusts its L1 RPC and L2 RPC endpoints. Each is either the wallet's default or one the user explicitly and knowingly set in place of it. If a default becomes unreachable, the user can always set their own instead. Nothing else can change an endpoint; any way to do so is a security bug.

## TA-2 The operator's build and config profile are trusted

The wallet trusts the build it runs and the config profile it loads, including the default endpoints and the deployment the profile names. The profile comes only from the URL the build names, or from one the user explicitly sets in its place. Nothing else can change the profile the wallet loads; any way to do so is a security bug.

The features document beside the profile is trusted the same way, including the bridge endpoints and contracts it names. Its URL derives only from the profile's. It cannot change anything the profile pins, and it names Oxide contracts only through Oxide features of the profile's pinned deployment.

## TA-3 The user's device is trusted

The wallet trusts the device it runs on: its operating system, browser, browser extensions and passkey authenticator. A finding that needs malware, a malicious extension or access to the unlocked device is out of scope. Other websites, and any link, paylink or message the user opens, are not trusted.

## TA-4 The OHTTP relay and gateway do not collude

A build that pins OHTTP sends its data-plane requests through a third party's relay to zk.money's gateway ([OHTTP](../architecture/edge-and-network.md#a-pinned-wallet-request-ohttp)). The relay sees the user's IP address but not the requests. The gateway sees the requests but not the address. The wallet trusts that the two do not combine what they see. A finding that needs them to share logs is out of scope.

The build fixes the gateway, its key and the relays, so every user of a build shares them. A build or a config profile served to one user alone could still single that user out; that is [TA-2](#ta-2-the-operators-build-and-config-profile-are-trusted).

OHTTP does not hide timing, size or request count from the gateway. It does not cover a stand-in relay, which zk.money runs and the wallet marks degraded, an endpoint set in Settings, or the flows under [egress outside OHTTP](../architecture/edge-and-network.md#egress-outside-ohttp). A report that one of these shows the user's IP address describes documented behavior.
