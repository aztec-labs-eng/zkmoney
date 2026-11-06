<!--
sf:triage Linear comment for REJECT. Edit the wording freely.
Placeholders: {{verdict}} {{issue}} {{runId}} {{commit}} {{branch}} {{reviewers}}
{{runbook}} {{profile}} {{matrix}} {{expected}} {{observed}} {{reproduction}}
{{acceptanceCriteria}} {{verification}} {{evidence}} {{limitations}} {{reason}} {{question}}
{{runDir}} {{relatedFindings}}
Every placeholder used must exist. This comment block is removed when rendering,
and the run footer that keeps updates idempotent is appended automatically.
-->
## Triage: rejected

**Reason**

{{reason}}

Assessed at `{{commit}}` ({{branch}}) by {{reviewers}} independent reviewers. Each rejected the report, and none of their checks conflicted. If this is wrong, add the missing evidence in a comment and rerun `/sf:triage {{issue}}`.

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

**Open questions**

{{question}}

Runbook `{{runbook}}`, profile `{{profile}}`.
