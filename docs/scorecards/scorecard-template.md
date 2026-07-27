---
title: Scorecard template
---

# `<group>` - Scorecard

[← All scorecards](README.md#component-groupings)

**This template is meant to be copied to `<component>-scorecard.md`.**

Five pillars: CI/CD, Security, Observability, Scalability, Resilience. No more than 3 checks per
pillar. Every check gets a **value**, a **status** (GREEN, YELLOW, RED), and a **one-line
justification** (further details should be linked). **Unknown = RED, never blank.**

## Overview

1. **Component group:** Domains / Deployments / Account service / Web wallet / Mobile app / Wallet
   contracts / Backend services
2. **Owner:** name / none
3. **Backup owner:** name / none
4. **Component group status:** GREEN, YELLOW, RED = worst check below (not average)
5. **Last reviewed:** YYYY-MM-DD

## Component Description

What this group is and where the boundary sits. Say explicitly what it excludes — especially
anything oxide owns, which belongs on oxide's cards, not here.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:** endpoints, CLIs, contract entrypoints, files served at a URL.
2. **Indirect:** the effects that fall out of those — signatures issued, messages consumed, state
   written that something else reads.

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

## Tier

What is the highest severity vulnerability/incident we can conceive of concerning this component?

**Tier definitions:**
Tier 0: Loss of funds Tier 1: >1 hour inability to service critical user journeys Tier 2: everything
else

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
2. Who can touch prod? Least-privilege behind SSO+MFA?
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

1. Does every critical user journey through this component/group have an SLO-backed alert?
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

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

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
Name oxide components here rather than scoring them.

1. `<name>` - external / internal - when it fails:
2. ...

[← All scorecards](README.md#component-groupings)
