<!--
sf:triage Linear comment for a REJECT where every reviewer rejected on check 1
(not found, already fixed, code unreachable, out of scope, or another stated
reason), so no reproduction ran. Verification
lists what the reviewers executed and the fix commits they cited. Edit the
wording freely.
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

Assessed at `{{commit}}` ({{branch}}) by {{reviewers}} independent reviewers. Each rejected the report from the code and documentation at this commit, and none of their checks conflicted. If this is wrong, add the missing evidence in a comment and rerun `/sf:triage {{issue}}`.

{{matrix}}

**Verification**

{{verification}}

**Evidence**

{{evidence}}

**Limitations**

{{limitations}}

**Related findings, not this ticket**

{{relatedFindings}}

**Open questions**

{{question}}

Runbook `{{runbook}}`, profile `{{profile}}`.
