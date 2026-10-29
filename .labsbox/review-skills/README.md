# LabsBox review skills

The LabsBox PR reviewer runs each skill in this folder on every pull request it reviews.

- It reads this folder at the pull request's base commit. A pull request never changes the skills that review it.
- It applies each skill read-only. It skips steps that run code, measure coverage, or edit files, and applies the skill's decision rules to the tests and code the diff adds or changes.
- A finding starts with the skill name. It needs no engineering-standards citation.

To add a skill that developers also run locally, keep it in `.claude/skills/` and link it here:

```bash
ln -s ../../.claude/skills/<skill> .labsbox/review-skills/<skill>
```
