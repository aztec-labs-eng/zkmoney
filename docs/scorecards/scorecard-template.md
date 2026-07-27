---
title: Scorecard template
---

# `<group>` - Scorecard

[← All scorecards](README.md#component-groupings)

**This template is meant to be copied to `<component>-scorecard.md`.**

Five pillars: CI/CD, Security, Observability, Scalability, Resilience. No more than 3 checks per
pillar. Every check gets a **value**, a **status** (GREEN, YELLOW, RED), and a **one-line
justification** (link to further details). **Unknown = RED, never blank.**

## Overview

1. **Component group:** Domains / Deployments / Account service / Web wallet / Mobile app / Wallet
   contracts / Backend services
2. **Owner:** name / none
3. **Backup owner:** name / none
4. **Component group status:** GREEN, YELLOW, RED = worst check below (not average)
5. **Last reviewed:** YYYY-MM-DD

## Component Description

Open with one or two sentences: what this group is, and what it does. Put any status that changes
how to read the card (for example "not shipped yet") in its own short paragraph, directly after.

Then list the parts, one bullet each, as `**name** — what it is and what it does`. Group the bullets
under a short bold heading when the parts fall into sets, as the account-service and
wallet-contracts cards do. Do not hide a list of six things inside a paragraph.

Close with **Out of scope:** and say where each excluded thing is scored instead — especially
components that oxide owns. Those belong on oxide's cards, not here.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:** endpoints, CLIs, contract entrypoints, files served at a URL.
2. **Indirect:** the effects of those interfaces — signatures issued, messages consumed, and state
   written that other components read.

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

## Tier

What is the highest severity vulnerability/incident we can conceive of concerning this component?

**Tier definitions:**

- **Tier 0** — loss of funds
- **Tier 1** — more than one hour of inability to serve a critical user journey
- **Tier 2** — everything else

1. **Tier:** 0 / 1 / 2
2. **Justification:**

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to staging: , to prod:
   2. **Status:**
   3. **Justification:**
2. Rollback last tested _(record the date, derive "days since", decide on status)_
   1. **Value:** YYYY-MM-DD or never
   2. **Status:**
   3. **Justification:**
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** frequent / occasional / never / or number
   2. **Status:**
   3. **Justification:**

## Security

1. Secrets securely and consistently handled?
   1. **Value:** yes / no
   2. **Status:**
   3. **Justification:**
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa) +MFA?
   1. **Value:** list or link
   2. **Status:**
   3. **Justification:**
3. Date of last open HIGH/CRITICAL finding (audits / reviews) _(record the date, derive "days
   since", decide on status)_
   1. **Value:** YYYY-MM-DD, yes / no (audits running / unpaused)
   2. **Status:**
   3. **Justification:**

## Observability

> Note: journeys should be listed in a common place and call out the components they involve.

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective) -backed alert?
   1. **Value:** yes / partial / no
   2. **Status:**
   3. **Justification:**
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:**
   2. **Status:**
   3. **Justification:**
3. Time to root cause tooling: alert → offending request/trace/log in one tool? Trace coverage on
   the critical path is the proxy.
   1. **Value:**
   2. **Status:**
   3. **Justification:**

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** measurement, date (YYYY-MM-DD or never)
   2. **Status:**
   3. **Justification:**
2. Presumed bottleneck is named and monitored
   1. **Value:** name, link to monitor
   2. **Status:**
   3. **Justification:**
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** # minutes or days
   2. **Status:**
   3. **Justification:**

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** graceful degradation / full outage / keeps running on wrong data / funds lost or
      inaccessible / ...
   2. **Status:**
   3. **Justification:**
2. Last tested RTO / RPO _(date last restore/failover drill actually happened)_
   1. **Value:** RTO: , RPO: , date (YYYY-MM-DD or never)
   2. **Status:**
   3. **Justification:**
   4. **Objectives**
      - **Recovery time objective**:
      - **Recovery point objective**:
3. SPOF count _(single instances, single-AZ resources, singleton cron jobs, single humans who alone
   understand it)_
   1. **Value:** count
   2. **Status:**
   3. **Justification:** list

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.
Name oxide components here; do not score them.

1. `<name>` - external / internal - when it fails:
2. ...

[← All scorecards](README.md#component-groupings)
