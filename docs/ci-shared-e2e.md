---
title: Shared E2E infrastructure rollout
---

# Shared E2E infrastructure rollout

Status: prerequisite verification. The E2E matrix still gives every shard its own sandbox. Shared sandbox execution must remain disabled until private Gantry transport, runner capacity, instance destruction, suite isolation and the acceptance runs below are verified.

## Private transport probe

Dispatch the existing sandbox workflow on the implementation branch with `connectivity_probe=true`:

```sh
gh workflow run ci-sandbox.yml --ref mv/shared-e2e-infrastructure -f connectivity_probe=true
```

This skips contract builds and sandbox suites and calls `ci-e2e-connectivity.yml`. Its host and consumer use `gantry-aztec-8cpu-ondemand`. A separate hosted readiness job waits up to three minutes for an attempt-specific descriptor, so the consumer can start while the host job is running. [Actions v4 artifacts are downloadable immediately after upload](https://github.blog/changelog/2023-12-14-github-actions-artifacts-v4-is-now-generally-available/).

The host advertises its private IPv4 address on its default route and binds a dedicated OpenSSH daemon there on TCP 2222. Two dummy HTTP services bind only to loopback; no sandbox RPC starts. The descriptor carries repository, run, attempt, commit, Aztec and Oxide pins, public host key, allowed ports and expiry. Public artifacts contain no private keys or application credentials. The consumer generates its own temporary key and uploads only its public key. The host authorizes that key for `127.0.0.1:18080`. The consumer pins the host key and verifies that shell sessions, remote forwarding, another live loopback port, the metadata address, an unknown consumer key and the wrong host key are refused. The SSH configuration also disables agent, Unix socket, X11 and tunnel forwarding; [`MaxSessions 0` denies sessions while allowing forwarding](https://man.openbsd.org/sshd_config#MaxSessions).

The host needs Linux, Node, OpenSSH server/client, `ip`, `unzip`, and passwordless sudo for a dedicated temporary SSH user and daemon. The user has no shell access and no home directory. This daemon does not modify system SSH configuration or the runner's authorized keys. GitHub grants only `contents: read` and `actions: read`; no AWS or production credentials are involved.

Host lifetime is bounded internally at eight minutes, before its twelve-minute Actions timeout. Tunnel establishment is bounded at ninety seconds. The host observes the consumer's terminal job state, an attempt-specific completion artifact, workflow termination and process signals. Cleanup revokes authorization, terminates sessions and the daemon, deletes the temporary account and host private key, and tolerates repeated calls. Consumer cleanup removes its tunnel and private keys. Normal cleanup should complete within thirty seconds of the host observing completion. GitHub or runner failure still requires Gantry's ephemeral instance destruction; `always()` is not evidence of that destruction.

Rerun the entire probe. Consumer-only reruns cannot reuse another attempt's descriptor and fail with an instruction to rerun the group. Diagnostics are retained for seven days under attempt-specific host/client artifacts; descriptor, key and stop artifacts expire after one day.

## Infrastructure prerequisite

A passed probe proves two distinct runners were available together and restricted private forwarding worked. It does not prove capacity for a host plus four consumers and isolated migration, nor destruction of the underlying instances. The Gantry operator must confirm those conditions and a teardown bound for normal completion, cancellation and runner loss. Repository runner inventory currently returns 404 with the available GitHub credential, so the implementation must not infer instance destruction from disappearance of a job.

If forwarding cannot connect, request private routing and security-group access between this runner class on TCP 2222, plus any missing runner tooling. Do not expose sandbox RPC publicly or add an AWS provisioner as a fallback.

## Shared stack acceptance (pending)

After prerequisites pass, add the host, per-suite ordinary matrix at concurrency four, ordered exclusive expiry phase, host fixture/control service, and isolated migration job behind a default-off rollout switch. Bind every fixture to run, attempt, suite and case; separate relayer and deployment signers; serialize owner minting with idempotency IDs; coalesce mining against observed progress. Initialize chain time once and test later expiry fixtures against current chain time. Consumer global setup must use remote health checks, with existing local developer behavior preserved.

Start with two ordinary suites, then require three complete successful zero-retry runs of the compatible matrix. Exercise consumer and host failure, cancellation, interrupted provisioning, stale descriptors, denied forwarding and repeated cleanup. Verify accumulated chain drift, fresh-device date assumptions and migration isolation. Collect host, readiness, consumer and completion runner seconds against a fresh baseline at `f854309e3`; require at least 20% less aggregate E2E runner consumption and no more than 10% slower gate duration. Preserve the per-job-stack workflow until those criteria pass.
