<!--
sf:triage Linear comment for UNCERTAIN. Edit the wording freely.
Placeholders: {{verdict}} {{issue}} {{runId}} {{commit}} {{branch}} {{reviewers}}
{{runbook}} {{profile}} {{matrix}} {{expected}} {{observed}} {{reproduction}}
{{acceptanceCriteria}} {{verification}} {{evidence}} {{limitations}} {{reason}} {{question}}
{{runDir}} {{relatedFindings}}
Every placeholder used must exist. This comment block is removed when rendering,
and the run footer that keeps updates idempotent is appended automatically.
-->
## Triage: uncertain, needs a human

**Decision or fact needed**

{{question}}

**Why it is uncertain**

{{reason}}

Assessed at `{{commit}}` ({{branch}}) by {{reviewers}} independent reviewers. The issue stays open with the `needs-human` label. Answer in a comment, then rerun `/sf:triage {{issue}}`; the answer is treated as an established fact.

{{matrix}}

**Expected:** {{expected}}

**Observed:** {{observed}}

**Reproduction**

{{reproduction}}

**Evidence**

{{evidence}}

**Limitations**

{{limitations}}

**Related findings, not this ticket**

{{relatedFindings}}

Runbook `{{runbook}}`, profile `{{profile}}`.
