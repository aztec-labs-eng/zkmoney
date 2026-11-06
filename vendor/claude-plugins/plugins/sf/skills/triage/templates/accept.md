<!--
sf:triage Linear comment for ACCEPT. Edit the wording freely.
Placeholders: {{verdict}} {{issue}} {{runId}} {{commit}} {{branch}} {{reviewers}}
{{runbook}} {{profile}} {{matrix}} {{expected}} {{observed}} {{reproduction}}
{{acceptanceCriteria}} {{verification}} {{evidence}} {{limitations}} {{reason}} {{question}}
{{runDir}} {{relatedFindings}}
Every placeholder used must exist. This comment block is removed when rendering,
and the run footer that keeps updates idempotent is appended automatically.
-->
## Triage: accepted

The reported bug is present at `{{commit}}` ({{branch}}), reproduces, and is worth fixing. Each of the {{reviewers}} independent reviewers accepted it on every check. Priority was not assessed.

{{matrix}}

**Expected:** {{expected}}

**Observed:** {{observed}}

**Reproduction**

{{reproduction}}

**Acceptance criteria**

{{acceptanceCriteria}}

**Evidence**

{{evidence}}

**Limitations**

{{limitations}}

**Related findings, not this ticket**

{{relatedFindings}}

**Open questions**

{{question}}

Runbook `{{runbook}}`, profile `{{profile}}`.
