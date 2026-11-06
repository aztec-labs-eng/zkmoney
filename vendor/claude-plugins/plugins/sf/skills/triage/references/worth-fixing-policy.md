# Worth-fixing policy

The one policy every `sf:triage` reviewer applies for check 3, "Worth
fixing?". It is copied into each review package, so all reviewers of a run
judge against the same text. Rule IDs are validated by the triage helper:
cite them exactly as written in the headings below.

Check 3 decides whether fixing the bug is worthwhile backlog work. It does
not set priority. A small, contained defect can be worth fixing and still be
low priority.

## Factors

Judge the bug as it behaves at the assessed commit, after the mitigations
that actually exist:

- **Residual harm**: what users, operators, data, or the product lose when
  the bug triggers, after existing guards, retries, validation, and
  monitoring have done their part.
- **Mitigations**: workarounds a user can reasonably find and use, and
  safeguards that limit the damage. A workaround only users with internal
  knowledge could use is not a mitigation.
- **Recovery burden**: what it takes to get back to a correct state, and who
  has to do it.
- **Likely fix cost and risk**: the size of the probable fix and what it
  could break. Estimate from the code; do not design the fix.

## Deciding

- **YES** when at least one `WF-Y` rule applies and no `WF-N` or `WF-U`
  rule does. Cite every `WF-Y` rule that applies.
- **NO** when at least one `WF-N` rule applies and no `WF-Y` rule does. A
  NO settles the issue even if reproduction is UNCERTAIN, so it needs evidence
  of its own (a recorded decision, a link, or the code that shows there is
  no effect).
- **UNCERTAIN** otherwise, including when `WF-Y` and `WF-N` rules both apply.
  Cite the `WF-U` rule that names the open question and record, as missing
  evidence, the exact fact or decision a human must supply.

If reproduction is UNCERTAIN, judge the harm the report describes as if it
were real, mark that reasoning as inferred, and say so in the summary.

Not sufficient on their own for NO:

- **Intentional design.** Behaviour someone meant to build can still harm
  users. Without a recorded decision that accepts this specific harm, it is
  `WF-U1`.
- **Rarity.** A rare trigger lowers priority, not worthiness.
- **Recoverability.** Easy, self-service recovery lowers residual harm; it
  does not remove it. Burdensome recovery is `WF-Y4`.
- **Low priority.** Priority is decided separately and never by triage.

## Rules

### WF-Y1 Data loss, corruption, or irreversible wrong state

The bug loses, corrupts, or permanently misrecords data or state, or leaves
it in a state the product cannot repair on its own.

### WF-Y2 Security, privacy, or funds exposure

The bug exposes data or capabilities to someone who should not have them,
weakens an authentication or authorization boundary, or can move, lock, or
misstate funds or balances.

### WF-Y3 Core flow blocked or wrong result without a reasonable workaround

A user or operator cannot complete a core task, or completes it with a wrong
result, and no workaround exists that an ordinary user can find and use.

### WF-Y4 Recovery needs support, manual intervention, or knowledge users do not have

Getting back to a correct state requires a support ticket, an operator, a
manual data fix, or steps users cannot be expected to know.

### WF-Y5 Real user-visible defect with a proportionate fix

A confirmed defect that users or operators can notice, where the likely fix
is small and contained relative to the harm. This covers most ordinary bugs
that do not reach `WF-Y1` to `WF-Y4`.

### WF-N1 No residual effect

The defect has no observable effect on users, operators, data, or product
behaviour in any supported configuration, and none is plausible from the
code. Cite the code or observation that shows the effect is nil.

### WF-N2 Surface removed or scheduled for removal by a recorded decision

The affected surface is already removed at the assessed commit, or a
recorded decision (link it in the evidence) removes it before a fix could
ship, and no `WF-Y1` or `WF-Y2` harm continues until then.

### WF-N3 Covered by an adjudication that decided not to fix

An entry in the Adjudications section below decided not to fix this same
tradeoff. Cite the entry ID in the evidence. A similar but different
tradeoff is `WF-U2`, not `WF-N3`.

### WF-U1 Intended behaviour disputed, no recorded decision

The report and the implementation disagree about what should happen, and
no specification, design decision, or adjudication settles it.

### WF-U2 Genuine product tradeoff

The harm is real and not trivial, and so is the likely fix cost or risk, so
whether to fix is a product decision.

### WF-U3 Missing facts that would change the answer

Facts the decision depends on are missing: how many users or which
configurations are affected, how often it triggers, or whether data is
affected. Name the missing fact.

## Adjudications

Human decisions on tradeoffs this policy left open. Each entry is binding
for the same tradeoff in later runs (`WF-N3` for "do not fix"; a "fix"
decision makes the matching `WF-Y` rule apply). When a human resolves an
UNCERTAIN policy question, add an entry here and a case with the same ID
in `../evals/adjudicated.json` in the same change, so later edits to the
skill are evaluated against it.

Format:

```text
### ADJ-001 <short title>
- Date: <YYYY-MM-DD>
- Issue: <Linear ID or URL>
- Question: <the open WF-U question triage raised>
- Decision: <fix | do not fix>, decided by <role>
- Rule: <the rule this establishes, in one sentence>
- Eval case: ADJ-001
```

None recorded yet.
