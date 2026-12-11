# writing-well and excalidraw-skill: claims

Base `main` @ a71e2ce283. Classes: restates, enforceable (already enforced or not, with the check), judgment. External tool evidence comes from `mcp-excalidraw-server@2.1.2`, fetched with `npm pack` into `~/.capy/work/xpkg` and read, not installed or run.

## .claude/skills/writing-well/SKILL.md

10741 bytes, 37 claims (1 restates, 10 enforceable, 0 already enforced, 26 judgment). Verdict: **trim**. Used by create-pr/SKILL.md:82-84 and linear-issues/SKILL.md:25,35 (writing-well pass on titles/bodies). Body is hard-wrapped at ~95 cols, breaking AGENTS.md Style 'Markdown is not hard-wrapped' (unenforced; .prettierrc proseWrap:always contradicts it). linear-issues:25 says titles are 'verb first, as writing-well describes' but writing-well never mentions titles. Rule 14 recommends dashes; project Content System bans em dashes in user copy. 10 phrase-list rules are machine-checkable but unenforced. Draft 4288 B.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Distilled from Zinsser 6th ed.; fuller notes in references/book-summary.md, read only if asked about the book | restates | book-summary.md:1-3 says the same; file pointer | delete with book-summary.md; keep one attribution line |
| 2 | The one idea: strip every sentence; ask 'what am I trying to say / have I said it'; drafts lose half their words | judgment | SKILL.md:14-18 | trim to: folded into rule 1 and the rewrite pass |
| 3 | Bracket each word; if the sentence works without it, cut it | judgment | SKILL.md:22-24 | keep |
| 4 | Clutter phrase table (in order to, due to the fact that, utilize, head up, personal friend, experiencing ...) -> plain word | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 5 | Delete throat-clearing (It should be noted that, Note that, Basically ...) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 6 | Cut redundant modifiers (blared loudly, end result, fully verified) | judgment | SKILL.md:44-45; open class, list is examples | keep |
| 7 | Prefer short words and short sentences (Lincoln, Orwell parody) | judgment | SKILL.md:50-55 | trim to: one clause in rule 2, drop the quotes |
| 8 | One thought per sentence; split tangled sentences | judgment | SKILL.md:57-63 | keep |
| 9 | Active verbs, name the actor, precise verb | judgment | SKILL.md:65-71; passive detectors exist but are noisy | keep |
| 10 | Replace concept nouns and noun stacks with people doing things | judgment | SKILL.md:73-80 | trim to: one example |
| 11 | Hedge word list (a bit, sort of, quite, very, arguably, I think ...) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 12 | When unsure, say what you know and don't, one plain sentence each | judgment | SKILL.md:86-87 | keep |
| 13 | Hype adjective list (robust, powerful, seamless, elegant, comprehensive, cutting-edge, simple) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 14 | Keep an adjective only when it carries a judgment; suspect easy phrases | judgment | SKILL.md:95-97 | trim to: drop |
| 15 | Pre-reaction words (surprisingly, interestingly, importantly, of course, notably, crucially) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 16 | No exclamation points | enforceable (not enforced) | not enforced for PR/issue prose: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config); Content System bans them around money in user copy (also unenforced) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 17 | Never overstate; one caught exaggeration taints everything | judgment | SKILL.md:102-103 | keep |
| 18 | Journalese/fad word list (leverage, paradigm, synergy, streamline, deep dive, moving forward ...) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 19 | Repeat the plain word rather than hunt for a synonym | judgment | SKILL.md:108-109 | keep |
| 20 | Formal connectives list (indeed, moreover, thus, hence, furthermore, it is to be hoped that) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 21 | Write as you talk: contractions, I/you, neither pompous nor breezy, never talk down | judgment | SKILL.md:111-120 | trim to: one sentence, drop the three long examples |
| 22 | Keep pronoun, tense and tone consistent | judgment | SKILL.md:121 | keep |
| 23 | Upside-down pyramid: start with the one fact, then ask what the reader wants next | judgment | SKILL.md:123-127 | keep |
| 24 | Relate the unfamiliar to something picturable; define a term at first use; keep a person in the story | judgment | SKILL.md:126-128 | trim to: define a term at first use |
| 25 | Lead with the point, never scene-setting or a restatement of the question | judgment | SKILL.md:133-140 | keep |
| 26 | Make each paragraph's last sentence a springboard | judgment | SKILL.md:135-136 | trim to: drop |
| 27 | Stop when done: no 'In summary', recap or closing pleasantry | enforceable (not enforced) | phrase part only; not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 28 | Think small, make one point; reader should feel you know more than you wrote | judgment | SKILL.md:142-145 | keep |
| 29 | Start sentences with But; 'however' never first or last | enforceable (not enforced) | regex-checkable; not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config) | if kept: advisory phrase-list row in .github/scripts/pr-policy.mjs bodyRule (report-only, reused by pr-create-check.mjs) over PR title/body and the Linear description linearParent already fetches (pr-policy.mjs:319-342); noisy, never blocking |
| 30 | Signal a turn early with a short word (but, yet, still) | judgment | SKILL.md:149 | trim to: drop |
| 31 | Prefer the period; dash to amplify; colon before a list; semicolons almost never | judgment | SKILL.md:150; dash advice conflicts with project Content System 'No em dashes' (user copy) | trim to: prefer the period to the semicolon; drop dash advice |
| 32 | Default to 'that'; 'which' only after a comma | judgment | SKILL.md:151 | keep |
| 33 | Put the word that matters at the end of the sentence | judgment | SKILL.md:152 | keep |
| 34 | Short paragraphs, one unit of thought, not a stutter of one-liners | judgment | SKILL.md:153 | trim to: drop |
| 35 | Watch what the last noun points to (Othello/Iago) | judgment | SKILL.md:154 | trim to: pronouns point at the noun you mean |
| 36 | Run the rewrite pass before sending: read as the reader, Zinsser's checklist, steps 1-6 | judgment | SKILL.md:156-168; steps restate rules 3,4,6,11,12 | trim to: 6-step list, done when another pass changes nothing |
| 37 | When a sentence fights you, ask 'Do I need it at all?' | judgment | SKILL.md:169-171 | keep |

## .claude/skills/writing-well/SKILL.md#description

431 bytes, 3 claims (0 restates, 0 enforceable, 0 already enforced, 3 judgment). Verdict: **trim**. Always in context. Triggers on 'any prose (chat replies ... commit messages)' and makes it a turn-wide mode, far wider than the repo's two callers (create-pr, linear-issues). Proposed (241 B): Tighten prose the Zinsser way (cut clutter, one thought per sentence, active verbs, the point first). Use for the writing-well pass that create-pr and linear-issues run, or when the user asks to tighten a title, PR body, issue, doc or reply.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Rewrites prose per Zinsser: simple, active, clutter-free, one thought per sentence, one voice | judgment | SKILL.md:3 | trim to: four rule words in parentheses |
| 2 | Triggers: /writing-well, a Zinsser-style pass, or any prose (chat replies, PR descriptions, docs, commit messages) | judgment | SKILL.md:3; repo callers are only create-pr:82 and linear-issues:25,35 | trim to: the create-pr/linear-issues pass or a user request |
| 3 | Apply to every sentence for the rest of the turn, then run the rewrite pass before sending | judgment | SKILL.md:3 | trim to: drop (the body owns the pass) |

## .claude/skills/writing-well/SOURCE.md

111 bytes, 1 claims (0 restates, 0 enforceable, 0 already enforced, 1 judgment). Verdict: **keep**. Attribution: github.com/spalladino/claude-skills @822344a. That repo has no LICENSE (GitHub API /license 404, no license in the sidebar), so there are no terms to satisfy and no grant either; SOURCE.md is the only attribution. Keep while any derived text remains.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Source of the skill is spalladino/claude-skills at 822344a | judgment | SOURCE.md:1; upstream page fetched, no license | keep |

## .claude/skills/writing-well/references/book-summary.md

88936 bytes, 134 claims (1 restates, 13 enforceable, 0 already enforced, 120 judgment). Verdict: **delete**. No consumer: grep finds no reference outside writing-well, and SKILL.md:9-10 says to read it only if the user asks about the book. Every applicable rule is already distilled into SKILL.md; the 13 machine-checkable lists duplicate SKILL.md's. Also holds long verbatim quotes from a copyrighted book. Chapter 'Applicability' notes merged into claim 2; examples and quotes grouped into the rule they illustrate.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Not loaded by default; source material for SKILL.md | restates | book-summary.md:3; SKILL.md:8-10 says the same | delete, SKILL.md says it |
| 2 | Chapters applied vs dropped (ch.2-10,13,15,16,18,20,22,23 applied) plus per-chapter applicability notes | judgment | book-summary.md:5-6, every 'Applicability'/'AI-relevance' line | delete with file |
| 3 | Anyone who thinks clearly can write clearly; writing is thinking on paper | judgment | book-summary.md:15,54,486,544; dup SKILL.md:16 | delete with file |
| 4 | Ease of production is not quality | judgment | book-summary.md:16 | delete with file |
| 5 | Rewriting is the essence of writing; expect hard work; master and apply fundamentals every time | judgment | book-summary.md:17,30,56,358,761; dup SKILL.md:156-171 | delete with file |
| 6 | No single right method | judgment | book-summary.md:29 | delete with file |
| 7 | Keep a schedule; don't wait for inspiration | judgment | book-summary.md:31 (human-specific) | delete with file |
| 8 | Find the real person behind the stiff persona; be yourself; warmth | judgment | book-summary.md:32-33,120,549,643 | delete with file |
| 9 | Strip every sentence: cut useless words, long words, verb-duplicating adverbs, agency-hiding passives | judgment | book-summary.md:51-52; dup SKILL.md:14, rules 1,2,4 | delete with file |
| 10 | Clutter grows with education and rank | judgment | book-summary.md:53 | delete with file |
| 11 | Ask 'what am I trying to say? have I said it? clear to a newcomer?' | judgment | book-summary.md:55; dup SKILL.md:16-17 | delete with file |
| 12 | Examine every word; bracket technique; re-examine each sentence for economy and pomposity | judgment | book-summary.md:77,84,86,102; dup SKILL.md:22-24 | delete with file |
| 13 | Cut prepositions bolted onto verbs (head up, face up to, free up, order up) | enforceable (not enforced) | not enforced: pr-policy.mjs:69-84 bodyRule checks only headings, image, word count, 'Required before merging', tool footer; pr-create-check applies the same; no prose-style check anywhere (grep .github/scripts, lint-config); dup SKILL.md:36 | delete with file |
| 14 | Replace inflated phrases and long words with the short word (due to the fact that, assistance, facilitate ...) | enforceable (not enforced) | not enforced; dup SKILL.md:26-35 | delete with file |
| 15 | Avoid pompous euphemism (personal, corporate, political) | judgment | book-summary.md:80,94-97 | delete with file |
| 16 | Avoid jargon and fad words (paradigm, prioritize, interface/dialogue as verbs, input/feedback) | enforceable (not enforced) | not enforced; dup SKILL.md:105-109; book-summary.md:81,99,201-215 | delete with file |
| 17 | Cut throat-clearing clusters (I might add, It should be pointed out ...) | enforceable (not enforced) | not enforced; dup SKILL.md:40-42 | delete with file |
| 18 | First drafts can lose 50% of their words | judgment | book-summary.md:85; dup SKILL.md:18 | delete with file |
| 19 | Learn plain craft before ornament; don't garnish | judgment | book-summary.md:118-119 | delete with file |
| 20 | The first paragraphs of a draft are stiff; often cut the opening | judgment | book-summary.md:121 | delete with file |
| 21 | Write in first person; think 'I' even where it is disallowed; find the missing I | judgment | book-summary.md:122-123,547; dup SKILL.md:114 | delete with file |
| 22 | Avoid impersonal 'one' and 'it is to be hoped that' | enforceable (not enforced) | not enforced; dup SKILL.md:113 | delete with file |
| 23 | Commit to opinions; no vague non-committal statements ('it remains to be seen') | judgment | book-summary.md:125-126,614; dup SKILL.md rule 6 | delete with file |
| 24 | Write for yourself, not an imagined mass audience | judgment | book-summary.md:149-151 (notes say inverted for an assistant) | delete with file |
| 25 | Craft is non-negotiable; attitude need not please everyone | judgment | book-summary.md:150 | delete with file |
| 26 | Never write what you wouldn't say in conversation (indeed, moreover, individual) | judgment | book-summary.md:152; dup SKILL.md:112-113 | delete with file |
| 27 | Style develops over time | judgment | book-summary.md:153 | delete with file |
| 28 | Fight journalese: nouns as verbs, stock words (famed, notables, upcoming) | judgment | book-summary.md:171 | delete with file |
| 29 | Care about words: read widely, use dictionary and thesaurus, know near-synonyms | judgment | book-summary.md:172-176 | delete with file |
| 30 | Attend to sound and rhythm; read aloud | judgment | book-summary.md:177,647; dup SKILL.md:167 | delete with file |
| 31 | Vary sentence length; a short sentence punches | judgment | book-summary.md:178 | delete with file |
| 32 | Admit new words that fill a real need; know the quick from the dead | judgment | book-summary.md:201-206 | delete with file |
| 33 | Preserve classic distinctions (fewer/less, infer/imply, comprise, disinterested) | judgment | book-summary.md:203; a usage linter could flag a few | delete with file |
| 34 | Prefer the grammatical form unless affected; 'me' not 'myself' | judgment | book-summary.md:207,211 | delete with file |
| 35 | Unity of pronoun, tense and tone; same persona opens and closes | judgment | book-summary.md:231-233,735; dup SKILL.md:121 | delete with file |
| 36 | Before writing, decide capacity, pronoun, tense, attitude, scope, one point | judgment | book-summary.md:234 | delete with file |
| 37 | Think small; leave one point; reduce before writing | judgment | book-summary.md:235-236,243; dup SKILL.md:142-145 | delete with file |
| 38 | Follow the material if it turns, then rewrite earlier parts to match | judgment | book-summary.md:237 | delete with file |
| 39 | The lead must capture at once; the first sentence matters most | judgment | book-summary.md:255,276,722; dup SKILL.md:133-134 | delete with file |
| 40 | Lead with hard detail on why it matters, without over-explaining | judgment | book-summary.md:256 | delete with file |
| 41 | A paragraph's last sentence springboards to the next | judgment | book-summary.md:257; dup SKILL.md:135-136 | delete with file |
| 42 | Avoid stock leads (future archaeologist, visitor from Mars) | judgment | book-summary.md:258 | delete with file |
| 43 | Gather more material than you use, from everywhere; push past the first answer; give just enough | judgment | book-summary.md:259-260,499,683 | delete with file |
| 44 | Narrative lead; start mid-action, not breakfast-to-bed | judgment | book-summary.md:261 | delete with file |
| 45 | Know when to stop; let the material say where; endings surprise slightly; last sentence gets thought | judgment | book-summary.md:262-264,734 | delete with file |
| 46 | Don't recap ('In sum, it can be noted that') | enforceable (not enforced) | not enforced; dup SKILL.md:136-137 | delete with file |
| 47 | Active, precise verbs; avoid passives (stepped down vs fired) | judgment | book-summary.md:289-290; dup SKILL.md rule 4 | delete with file |
| 48 | Cut adverbs that duplicate the verb; distrust decidedly/arguably | judgment | book-summary.md:293-294; dup SKILL.md:44 | delete with file |
| 49 | Cut adjectives the noun implies; keep judging ones | judgment | book-summary.md:297-298; dup SKILL.md rule 7 | delete with file |
| 50 | Prune little qualifiers (a bit, sort of, rather, quite, very, pretty much) | enforceable (not enforced) | not enforced; dup SKILL.md:83-84 | delete with file |
| 51 | End sentences sooner; split long ones; one thought per sentence; linear sequence | judgment | book-summary.md:305,491,723; dup SKILL.md rule 3 | delete with file |
| 52 | Avoid exclamation points | enforceable (not enforced) | not enforced; dup SKILL.md:102,150 | delete with file |
| 53 | Use semicolons sparingly | enforceable (not enforced) | not enforced; dup SKILL.md:150 | delete with file |
| 54 | Dash: amplify or set off an aside | judgment | book-summary.md:308; conflicts with Content System 'No em dashes' (user copy) | delete with file |
| 55 | Colon before a list | judgment | book-summary.md:309 | delete with file |
| 56 | Signal turns early; start with 'But'; 'however' never first or last | enforceable (not enforced) | regex part not enforced; dup SKILL.md:148-149 | delete with file |
| 57 | Standard contractions only; avoid I'd/he'd; no could've | enforceable (not enforced) | regex-checkable; not enforced; partly dup SKILL.md:114 | delete with file |
| 58 | Default to 'that'; 'which' after a comma | judgment | book-summary.md:319; dup SKILL.md:151 | delete with file |
| 59 | Concept nouns to people doing things | judgment | book-summary.md:323; dup SKILL.md rule 5 | delete with file |
| 60 | No creeping nounism | judgment | book-summary.md:327; dup SKILL.md rule 5 | delete with file |
| 61 | Don't overstate; one caught exaggeration ruins credibility | judgment | book-summary.md:331,335; dup SKILL.md:102-103 | delete with file |
| 62 | Edit dictated text | judgment | book-summary.md:338 (human-specific) | delete with file |
| 63 | Writing is not a contest | judgment | book-summary.md:341 (human-specific) | delete with file |
| 64 | Trust the subconscious | judgment | book-summary.md:344 (human-specific) | delete with file |
| 65 | Quickest fix: 'Do I need it at all?' | judgment | book-summary.md:347; dup SKILL.md:169 | delete with file |
| 66 | Short paragraphs, but not a stutter of tiny ones | judgment | book-summary.md:350; dup SKILL.md:153 | delete with file |
| 67 | Avoid sexist/patronizing words; no 'he/she' slash; prefer plural or 'you' | enforceable (not enforced) | word list + regex; not enforced; not in SKILL.md | delete with file |
| 68 | Rewrite by reshaping and reordering; read aloud tracking what the reader knows; diagnostic list | judgment | book-summary.md:358; dup SKILL.md:158-161 | delete with file |
| 69 | Put the most important word at the end | judgment | book-summary.md:358; dup SKILL.md:152 | delete with file |
| 70 | Watch dangling references (Othello/Iago) | judgment | book-summary.md:359; dup SKILL.md:154 | delete with file |
| 71 | Word processors ease revision (dated) | judgment | book-summary.md:363 | delete with file |
| 72 | Trust your material: present the colorful fact, avoid fragmented feature style | judgment | book-summary.md:366,731,742 | delete with file |
| 73 | Don't pre-judge facts (surprisingly, predictably, of course, amazingly) | enforceable (not enforced) | not enforced; dup SKILL.md:100 | delete with file |
| 74 | Write about what interests you | judgment | book-summary.md:371 | delete with file |
| 75 | Only good vs bad writing matters; nonfiction is literature | judgment | book-summary.md:387-388 | delete with file |
| 76 | Write in the form where you do your best work | judgment | book-summary.md:389 | delete with file |
| 77 | People's own words beat paraphrase; use others' quotes to characterize | judgment | book-summary.md:404,727 | delete with file |
| 78 | Do homework before interviewing | judgment | book-summary.md:405 | delete with file |
| 79 | Pencil over tape recorder, except for exact idiom | judgment | book-summary.md:406 | delete with file |
| 80 | Represent the interviewee fairly, then compress | judgment | book-summary.md:407 | delete with file |
| 81 | Clean up ragged speech but never publish what you don't understand | judgment | book-summary.md:408 | delete with file |
| 82 | Open with the quotation; break quotes at natural pauses | judgment | book-summary.md:409-410 | delete with file |
| 83 | Use 'said', never 'smiled' or 'grinned' | judgment | book-summary.md:411 | delete with file |
| 84 | Beware travelese (nestled, quaint, charming) | judgment | book-summary.md:436 | delete with file |
| 85 | Be selective; don't state known attributes | judgment | book-summary.md:437; dup SKILL.md rule 7 | delete with file |
| 86 | Find a place's central idea; people bring it alive | judgment | book-summary.md:438-439 | delete with file |
| 87 | No place is used up | judgment | book-summary.md:440 | delete with file |
| 88 | Interview custodians, not tourists | judgment | book-summary.md:441 | delete with file |
| 89 | Choose words with unusual care; suspect easy phrases | judgment | book-summary.md:452; dup SKILL.md:96-97 | delete with file |
| 90 | Memoir: every component works; one bounded slice; impose shape | judgment | book-summary.md:463-465 | delete with file |
| 91 | Sensory detail as an entry point | judgment | book-summary.md:466 | delete with file |
| 92 | Ego healthy, egotism a drag | judgment | book-summary.md:467 | delete with file |
| 93 | Writers and scientists can both learn the other's craft | judgment | book-summary.md:489 | delete with file |
| 94 | The reader knows nothing | judgment | book-summary.md:490; dup SKILL.md:123 | delete with file |
| 95 | Exercise: describe how something works | judgment | book-summary.md:492 | delete with file |
| 96 | Upside-down pyramid | judgment | book-summary.md:493; dup SKILL.md:124-125 | delete with file |
| 97 | After every sentence, answer the reader's next question | judgment | book-summary.md:494,724; dup SKILL.md:126 | delete with file |
| 98 | Find the human element; people doing science; detective structure | judgment | book-summary.md:495-497,503; dup SKILL.md:128 | delete with file |
| 99 | Relate unfamiliar facts to familiar images | judgment | book-summary.md:498; dup SKILL.md:127 | delete with file |
| 100 | Write like a person; imitate good writers and read them aloud | judgment | book-summary.md:500-501,652 | delete with file |
| 101 | Define technical terms fast rather than avoiding them | judgment | book-summary.md:502; dup SKILL.md:127 | delete with file |
| 102 | Clear expert writing lets citizens choose | judgment | book-summary.md:504 | delete with file |
| 103 | Don't write like an institution; readers identify with people, not abstractions | judgment | book-summary.md:541-542; dup SKILL.md rule 5 | delete with file |
| 104 | Diagnose institutional prose by looking and listening | judgment | book-summary.md:543 | delete with file |
| 105 | Your writing is your only presentation to the reader | judgment | book-summary.md:545 | delete with file |
| 106 | Push jargon-heavy sources until they say it plainly | judgment | book-summary.md:546,579 | delete with file |
| 107 | Interview executives whose prose is ghost-written | judgment | book-summary.md:548 | delete with file |
| 108 | Repeat the plain word rather than a stale synonym | judgment | book-summary.md:597; dup SKILL.md:108-109 | delete with file |
| 109 | Don't bury the result under color | judgment | book-summary.md:598 | delete with file |
| 110 | You are not the story | judgment | book-summary.md:599 | delete with file |
| 111 | Specific detail, not superlatives (enthralling, luminous) | judgment | book-summary.md:612-613 | delete with file |
| 112 | Humor: no sermons, control, about something | judgment | book-summary.md:627-630 | delete with file |
| 113 | One voice whatever the subject | judgment | book-summary.md:643; dup SKILL.md rule 10 | delete with file |
| 114 | The effortless style takes effort | judgment | book-summary.md:644 | delete with file |
| 115 | Avoid breeziness as much as pomposity | judgment | book-summary.md:645; dup SKILL.md:115-118 | delete with file |
| 116 | Never talk down | judgment | book-summary.md:646; dup SKILL.md:120 | delete with file |
| 117 | Taste is knowing what to leave out | judgment | book-summary.md:648 | delete with file |
| 118 | Clichés and slangy fillers are the kiss of death | judgment | book-summary.md:649-651 | delete with file |
| 119 | Draw on heritage and allusion; eloquence through simple concrete words | judgment | book-summary.md:653-655,733 | delete with file |
| 120 | No party line; sincerity is a credential; follow curiosity | judgment | book-summary.md:680,684 | delete with file |
| 121 | Nonfiction writers are accountable to facts | judgment | book-summary.md:681 | delete with file |
| 122 | Best material comes after the formal interview | judgment | book-summary.md:685 | delete with file |
| 123 | Organizing is the undertaught skill; settle compression, focus, voice and tense in advance | judgment | book-summary.md:702-703 | delete with file |
| 124 | Decide your intention consciously | judgment | book-summary.md:704 | delete with file |
| 125 | Writing has value without a final product | judgment | book-summary.md:705 | delete with file |
| 126 | Don't over-inform | judgment | book-summary.md:725 | delete with file |
| 127 | Establish the guide's personality early | judgment | book-summary.md:726 | delete with file |
| 128 | Hunt for the fresh word; no decision is too small | judgment | book-summary.md:728-729 | delete with file |
| 129 | Use section breaks as signposts | judgment | book-summary.md:730 | delete with file |
| 130 | Ask what the piece is really about; cut what isn't central | judgment | book-summary.md:732; dup SKILL.md:143-145 | delete with file |
| 131 | Get on the plane: pursue access | judgment | book-summary.md:736 | delete with file |
| 132 | Think of yourself as an entertainer | judgment | book-summary.md:762-763 | delete with file |
| 133 | Good vs bad editors; never let content change without consent | judgment | book-summary.md:764-768 | delete with file |
| 134 | Be reliable: on time and accurate | judgment | book-summary.md:767 | delete with file |

## .claude/skills/excalidraw-skill/SKILL.md

9802 bytes, 54 claims (18 restates, 13 enforceable, 6 already enforced, 23 judgment). Verdict: **trim**. Used by create-pr/SKILL.md:43 (code-change or Before/After diagram, rendered to PNG) and linear-issues/SKILL.md:21 (one diagram per issue). Only the code-change, comparison and parts layouts have a caller; decision-tree, state-machine, sequence and overview/deep-dive guidance has none (repo sequence diagrams are Mermaid, internal-docs/conventions/sequence-diagrams.md). Points to a slide-deck skill that does not exist. Says labels <=4 words; lint enforces 5. Title rule contradicts itself (subject and scope at :54, claim at :136). Draft 4723 B.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | A diagram earns its place when a cold reader sees a mechanism faster than prose; every step serves one claim | judgment | SKILL.md:8 | keep |
| 2 | Canvas mechanics live in references/mechanics.md; read it before the first canvas command | restates | mechanics.md:1-3; its body equals the package's bundled skill | delete, point at `mcp-excalidraw-server help` (mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:45-61) |
| 3 | Use npx -y mcp-excalidraw-server@2.1.2 or later | enforceable (not enforced) | not enforced: the pin is repeated by hand at SKILL.md:10,87,114, place.py:14, lint_diagram.py:6 | wrapper .claude/skills/excalidraw-skill/scripts/canvas.sh holding pin, private PORT and `timeout 120` |
| 4 | Screenshots and render work headless, no browser tab | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:29-30 | delete, code says it |
| 5 | Pick the diagram type from the reader's question (8-row table) | judgment | SKILL.md:14-25 | trim to: code change, Before/After, parts (the three callers use) |
| 6 | One diagram by default, about 7 boxes; dense only when asked | judgment | SKILL.md:29 | keep |
| 7 | Overview then deep dive for big subjects, sharing names, colors and positions | judgment | SKILL.md:30; no caller draws two | trim to: drop |
| 8 | Write a sentence instead when the claim has no spatial relationship | judgment | SKILL.md:31 | keep |
| 9 | Write a four-line brief (Reader, Question, Claim, Type) and show it to the user | judgment | SKILL.md:37-48; create-pr runs it unattended | trim to: three lines, not shown |
| 10 | Read the code first; use its names; draw only parts that exist | judgment | SKILL.md:46 | keep |
| 11 | Title at top left, fontSize 28 | restates | place.py:51-53 (Diagram(title) writes it at fontSize 28) | delete, code says it |
| 12 | Color with meaning: by kind, layer or outcome; claim's subject in the accent | judgment | SKILL.md:55 | keep |
| 13 | A drawing in one gray says nothing with color | enforceable (already enforced) | already enforced: lint_diagram.py:161-163 (WARN when >=4 nodes are all gray) | none needed |
| 14 | place.py takes families gray, blue, green, orange, purple, red, teal | restates | place.py:22-31 (FAM, plus ink) | delete, code says it |
| 15 | Domain textures from references/style-system.md in the slide-deck skill; apply with update --set fillStyle | restates | dead: no slide-deck skill in .claude/skills (ls) | delete, dead reference |
| 16 | Box labels at most 4 words plus an optional second line | enforceable (already enforced) | already enforced at 5 words/line: lint_diagram.py:111,149-154 (prose says 4) | align prose and lint (--max-label-words 4 or say 5) |
| 17 | Label arrows with what moves; unlabeled only when it adds nothing | judgment | SKILL.md:57; lint caps words (lint_diagram.py:112) but not presence | keep |
| 18 | At most one rules panel | enforceable (not enforced) | not enforced: lint has no panel count | place.py panel(): raise on a second call |
| 19 | Use a panel only for detail that fits on no mark, a few short lines | judgment | SKILL.md:58 | keep |
| 20 | Dotted groups for real boundaries (process, package, trust zone) | judgment | SKILL.md:59; place.py:248-254 draws them | keep |
| 21 | Lint fails a drawing wider than 3:1 (aim 4:3 to 16:9) | enforceable (already enforced) | already enforced: lint_diagram.py:113,142-147 | none needed |
| 22 | Wrap a long flow into two rows or run it top-down | restates | lint_diagram.py:147 FAIL message says it | delete, code says it |
| 23 | At most 15 boxes in any diagram | enforceable (already enforced) | already enforced: lint_diagram.py:110,138-139 | none needed |
| 24 | place.py sizes boxes, routes arrows between facing sides, spreads shared sides, places labels; header shows the API (example) | restates | place.py:2-18,71-88,121-177,232-246 | trim to: one sentence plus a code-change example |
| 25 | Pipe the script into `timeout 120 npx ... add` | restates | place.py:14 (timeout is extra) | fold into canvas.sh |
| 26 | Main path or hub in the middle row; start at left or top | judgment | SKILL.md:92 | keep |
| 27 | 80-120px between boxes; 130px+ for a 3-word arrow label | judgment | SKILL.md:93; lint checks the outcome (next row) | keep |
| 28 | An arrow too short for its label puts the label on a box; lint catches it | enforceable (already enforced) | already enforced: lint_diagram.py:217-223 | none needed |
| 29 | box(change=) takes the code-change palette; fam takes a color family | restates | place.py:58-62,71 | delete, code says it |
| 30 | zone() draws a dotted boundary; place it before its contents | restates | place.py:248-249 | delete, code says it |
| 31 | route='elbow' turns one corner; via adds bend points | restates | place.py:102-108 | trim to: one sentence (keep, it's the escape hatch) |
| 32 | place.py snaps aligned arrows exact and lines ends up with via; lint fails near-straight arrows | restates | place.py:190-207; lint_diagram.py:196-215 | delete, code says it |
| 33 | Decision-tree layout (diamonds, offset child rows, answers on arrows) | judgment | SKILL.md:102; no caller | trim to: drop |
| 34 | State-machine layout (start dot, left to right, dashed retry) | judgment | SKILL.md:103; no caller | trim to: drop |
| 35 | Sequence layout (lanes 220px, 60px per message) | judgment | SKILL.md:104; repo sequences are Mermaid | trim to: drop |
| 36 | Comparison: same positions, only differing edges in the accent | judgment | SKILL.md:23,105; create-pr:43 Before/After | keep |
| 37 | Export the scene, run lint_diagram.py, fix every FAIL, rerun | enforceable (not enforced) | not enforced: lint exits 1 (lint_diagram.py:231) but nothing requires it; pr-policy only checks an image exists (pr-policy.mjs:47-57,76) | scripts/render.sh: clear, add, export, lint, render; refuses to render on FAIL |
| 38 | For overview and deep dive, clear between them and export/lint/render each | judgment | SKILL.md:113 | trim to: drop |
| 39 | Render: `render scene.excalidraw --scale 2 --out view-N.png` | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:30, image-options.ts:19-20 | keep the one command in the draft |
| 40 | Use a new file name per render so you never view a stale image | enforceable (not enforced) | not enforced; the CLI already uniquifies when --out is omitted (mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/commands/render.ts: tmpdir/<stem>-<Date.now()>.png) | render.sh omits --out, or names view-<timestamp>.png |
| 41 | Critique in three lines (Squint, Remove, Claim); fix and repeat until it matches the brief | judgment | SKILL.md:115-123 | keep |
| 42 | Hygiene: no clipped/wrapped label, no overlap, no label on a line or arrowhead | enforceable (already enforced) | already enforced (partly): lint_diagram.py:155-159 label spill, 190-194 arrow through text, 217-223 text over box; wrapped labels and arrowheads unchecked | keep the unchecked part as a visual check |
| 43 | Draw the change inside its unchanged neighbors, in one layout | judgment | SKILL.md:127 | keep |
| 44 | Change palette: added green, changed amber, removed red dashed, context gray | restates | place.py:32-37 | keep the table (the agent picks values from it) |
| 45 | File path in sub on changed nodes, or in the zone title | judgment | SKILL.md:136 | keep |
| 46 | Put the one-sentence claim in the title | judgment | SKILL.md:136 (contradicts :54 'subject and scope') | keep; drop :54's wording |
| 47 | Line-level detail stays in the diff | judgment | SKILL.md:136 | keep |
| 48 | Private canvas: set PORT and EXPRESS_SERVER_URL on every command; 3000 may be the user's | enforceable (not enforced) | not enforced; env names restate mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/server.ts:1382, src/core/config.ts:7 | canvas.sh exports both |
| 49 | Hand font lacks ->, <=, section sign, bullet, subscripts; write ASCII | enforceable (not enforced) | not enforced: lint has no glyph check; renderer warns only for non-Latin scripts (mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/render/fonts.ts:156-165) | lint_diagram.py: FAIL on text with chars outside the hand font |
| 50 | Free text loses leading spaces; one line per rule | enforceable (not enforced) | not enforced by lint; place.py:257-258 panel() avoids indents | lint_diagram.py: FAIL on a text line starting with whitespace |
| 51 | Lint treats <id>-label as the label of <id>; name titles <id>-title | restates | lint_diagram.py:9-11,129; place.py:254,265 | keep one line (hand-made titles) |
| 52 | A bound arrow ignores points; use an unbound arrow for a routed path | restates | tool behavior; place.py:16 emits unbound arrows, so moot | delete, code says it |
| 53 | apply runs deletes after creates; don't delete and recreate one id | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/commands/elements.ts apply: create, update, then delete; the flow never uses apply | delete, code says it |
| 54 | Deleting a shape leaves its bound arrows | restates | external tool docs; place.py arrows are unbound | delete, code says it |

## .claude/skills/excalidraw-skill/SKILL.md#description

536 bytes, 4 claims (2 restates, 0 enforceable, 0 already enforced, 2 judgment). Verdict: **trim**. Always in context. Lists CLI features (Mermaid, snapshots, CRUD, locking) no repo caller uses. Proposed (216 B): Draw a diagram of a code change or a design in Excalidraw and render it to PNG, laid out by place.py and checked by lint_diagram.py. Use when create-pr or linear-issues needs a diagram, or when the user asks for one.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Diagrams that explain code, code changes, designs and concepts on a live canvas | judgment | SKILL.md:3 | trim to: code change or design, rendered to PNG |
| 2 | Use to draw/lay out, or refine by rendering and critiquing | judgment | SKILL.md:3 | keep |
| 3 | Use to export/import .excalidraw/PNG/SVG, snapshots, Mermaid, element CRUD, alignment, grouping, locking | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:19-38 (command list) | delete, the CLI says it |
| 4 | Drives the mcp-excalidraw-server CLI, which auto-starts the server; MCP tools and REST are alternatives | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/config.ts:11; bundled skill description | delete, the CLI says it |

## .claude/skills/excalidraw-skill/LICENSE

1109 bytes, 0 claims (0 restates, 0 enforceable, 0 already enforced, 0 judgment). Verdict: **keep**. asset. MIT: Copyright (c) 2024 MCP Excalidraw Server, (c) 2026 David Banks (matches the package's LICENSE plus the dbanks12/agent-config author). MIT requires the notice in all copies or substantial portions, so keep it while SKILL.md and the scripts derive from it.

Script or asset: no claims.

## .claude/skills/excalidraw-skill/references/mechanics.md

18139 bytes, 43 claims (25 restates, 9 enforceable, 6 already enforced, 9 judgment). Verdict: **delete**. reference. Body below the header is byte-identical to the package's bundled SKILL.md (`install-skill --print-source` emits it). Conflicts with the repo SKILL.md: says bind arrows and label sparingly at <=12 chars, where SKILL.md draws unbound labeled arrows. Covers MCP, REST, Mermaid, Obsidian, snapshots; no caller uses them. Advises committing .excalidraw files; the repo has none (git ls-files). Design advice duplicates the tool's read_diagram_guide (src/core/design-guide.ts).

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Upstream text kept verbatim; refresh from a newer package rather than editing | enforceable (not enforced) | not enforced; verified identical by diff against mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) | delete the file; no copy, no drift to test |
| 2 | The repo SKILL.md wins where the two differ | judgment | mechanics.md:3 | delete with file |
| 3 | Pick an interface: MCP tools if present, else CLI, REST as last resort | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 4 | CLI auto-starts the server on 127.0.0.1:3000; global alias excalidraw-canvas | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/config.ts:7,11; package.json bin | delete, code says it |
| 5 | REST needs a running server; payloads in the cheatsheet | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 6 | Screenshots/exports are headless; only mermaid and browser renderer need a tab (exit 4) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:29-33,57 | delete, code says it |
| 7 | Tell the user the canvas URL so they can watch | judgment | mechanics.md:17; irrelevant to an unattended PR flow | delete with file |
| 8 | Output on stdout as JSON except describe/raw; diagnostics on stderr; exit codes 0-4 | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:55-57 | delete, code says it |
| 9 | CLI command table (start ... install-skill) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:19-38 | delete, code says it |
| 10 | Agent element format: text becomes a bound label, start/endElementId bind, fontFamily string, points forms, apply update forms | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:22, src/core/normalize.ts | delete, code says it |
| 11 | Raw REST is stricter (label.text, start/end ids) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 12 | Coordinate system: origin, x right, y down; plan the grid first | restates | Excalidraw scene format; mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 13 | Spacing: tiers 80-120px, siblings 40-60px, width max(160, chars*12), zone padding 50px | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/design-guide.ts:33-43; place.py:76-77 sizes boxes itself | delete, code says it |
| 14 | Styling: fillStyle solid, pastel fill with darker stroke, dashed zones and async arrows | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) design-guide.ts:34,51; place.py:22-31,80 | delete, code says it |
| 15 | Never label a zone rectangle; use a free-standing text title | restates | place.py:248-254 zone() writes a separate title text | delete, code says it |
| 16 | Avoid arrows that cross other zones; route along the perimeter | enforceable (already enforced) | already enforced (partly): lint_diagram.py:182-189 fails an arrow through a labeled box | none needed |
| 17 | Use arrow labels sparingly, at most 12 characters | judgment | mechanics.md:101-107; conflicts with SKILL.md:57 and lint's 5-word cap | delete with file |
| 18 | Screenshot after every batch and check before adding more | judgment | mechanics.md:113-117; superseded by SKILL.md section 5 | delete with file |
| 19 | Checklist: no truncated text | enforceable (already enforced) | already enforced: lint_diagram.py:155-159 | none needed |
| 20 | Checklist: no overlapping shapes; zones contain children with padding | enforceable (not enforced) | not enforced: lint checks text over boxes (217-223) but not box over box or zone containment | lint_diagram.py: pairwise node-bbox overlap FAIL |
| 21 | Checklist: arrows don't cut through unrelated elements | enforceable (already enforced) | already enforced: lint_diagram.py:169-189 | none needed |
| 22 | Checklist: arrow labels don't overlap shapes | enforceable (already enforced) | already enforced: lint_diagram.py:217-223 | none needed |
| 23 | Checklist: at least 40px between elements | enforceable (not enforced) | not enforced: no min-gap check | lint_diagram.py: min gap between node bboxes (only if wanted) |
| 24 | Checklist: font >=16 body, >=20 titles | enforceable (already enforced) | already enforced by construction: place.py defaults 18 box, 16 labels, 20 panel title, 28 title (place.py:53,71,232,265) | none needed |
| 25 | On any issue: stop, fix, re-screenshot; say 'I see [issue], fixing it' | judgment | mechanics.md:127 | delete with file |
| 26 | Mermaid for existing Mermaid or standard flowcharts; direct creation for precise layout | judgment | mechanics.md:133-137; no caller uses Mermaid conversion | delete with file |
| 27 | Drawing steps: plan grid, optional clear, one add call with custom ids, widths, screenshot | restates | place.py builds ids (place.py:55-56) and sizes; mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 28 | Curved arrows (roundness type 2 + waypoint) and elbowed arrows (elbowed:true) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/.../cheatsheet.md:138; place.py route/via supersedes | delete, code says it |
| 29 | Curved for fan-out, elbowed for cross-lane, offset curves for long horizontals | judgment | mechanics.md:187-190 | delete with file |
| 30 | Add a waypoint when an arrow would pass through an unrelated shape | enforceable (already enforced) | already enforced: lint_diagram.py:182-189 detects it; place.py via fixes it | none needed |
| 31 | describe vs screenshot semantics; screenshot flags --scale, --ids, --frame, --dark | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:28-29, image-options.ts:19-20 | delete, code says it |
| 32 | Feedback loop: add, screenshot, update, repeat | judgment | mechanics.md:203-210; superseded by SKILL.md section 5 | delete with file |
| 33 | Refine an existing diagram: describe, address by id, update/delete/apply, bound arrows reroute, get/unlock on failure | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 34 | Mermaid conversion needs a browser tab | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:33 | delete, code says it |
| 35 | File I/O: export, import --replace, screenshot, offline render, share | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:29-32,36 | delete, code says it |
| 36 | Commit the .excalidraw file and re-import it to edit | judgment | mechanics.md:237; repo has no .excalidraw files (git ls-files); create-pr puts PNGs on an assets branch | delete with file |
| 37 | Obsidian vaults: export .excalidraw.md | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:31 | delete, code says it |
| 38 | Obsidian round-trips keep block references | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 39 | Snapshots: save before risky changes, restore, list | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:34 | delete, code says it |
| 40 | arrange duplicate with default offset 20,20 | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:35 | delete, code says it |
| 41 | Recovery for exit 3 (no autostart / non-loopback URL) and exit 4 (open a tab) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:57; config.ts:11 | delete, code says it |
| 42 | Recovery for off-screen elements, unbound arrows, bad state, locked elements, duplicated bound texts | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) skills/excalidraw-skill/SKILL.md (body identical, diff empty) | delete, code says it |
| 43 | references/cheatsheet.md holds the full CLI, MCP and REST reference | restates | file pointer; cheatsheet.md:1 | delete, code says it |

## .claude/skills/excalidraw-skill/references/cheatsheet.md

10631 bytes, 26 claims (26 restates, 0 enforceable, 0 already enforced, 0 judgment). Verdict: **delete**. reference. Byte-identical to the package's bundled cheatsheet. Every claim restates the CLI help, MCP tool schemas, server routes or design guide of mcp-excalidraw-server@2.1.2. The draft SKILL.md points to `help <command>` instead. Its palette differs from place.py's FAM, which the drawings actually use.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Defaults: EXPRESS_SERVER_URL or --url, /health or status, autostart and EXCALIDRAW_NO_AUTOSTART | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/bin.ts:25-30, src/core/config.ts:7,11 | delete, code says it |
| 2 | Invocation, global alias, output conventions, exit codes; explicit start overrides no-autostart | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:45-61 | delete, code says it |
| 3 | Server commands start/stop/status | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:19-21 | delete, code says it |
| 4 | Element commands add/apply/get/query/update/delete with flags | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:22-27 | delete, code says it |
| 5 | Scene commands describe/screenshot/render/export/import/mermaid/share/clear/snapshot with flags | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:28-37, image-options.ts:19-20 | delete, code says it |
| 6 | Arrange commands align/distribute/group/lock/duplicate | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:35 | delete, code says it |
| 7 | Meta: install-skill, help, --version | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/cli/run.ts:38,61 | delete, code says it |
| 8 | MCP element CRUD tools (7) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts (26 tools counted) | delete, code says it |
| 9 | MCP layout tools (6) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 10 | MCP scene-awareness tools (3) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 11 | MCP file I/O tools (4) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 12 | MCP state tools (3) | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 13 | MCP viewport tool | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 14 | MCP design-guide tool | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 15 | MCP Mermaid tool | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |
| 16 | Format notes: text to label.text, element-id binding, apply.update forms, REST differs, fontFamily string, points, curves | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/normalize.ts, mcp-dispatch.ts:83 | delete, code says it |
| 17 | REST element endpoints | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/server.ts routes (grep app.get/post/put/delete) | delete, code says it |
| 18 | REST export endpoints | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/server.ts | delete, code says it |
| 19 | REST viewport endpoints | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/server.ts | delete, code says it |
| 20 | REST snapshot endpoints | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/server.ts | delete, code says it |
| 21 | REST /health and /api/sync/status | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/server.ts | delete, code says it |
| 22 | Stroke/fill palette pairs | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/design-guide.ts:5-30 (place.py:22-31 uses its own) | delete, code says it |
| 23 | Styling: solid fill, dashed zones and async arrows | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) design-guide.ts:34,51 | delete, code says it |
| 24 | Sizing: >=120x60, width >= chars*12, fonts >=16/20, gaps 40-80 (120+ labeled), 20px grid | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) design-guide.ts:33-43 | delete, code says it |
| 25 | Order of work: zones, shapes, arrows, annotations, refine; shapes before arrows | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) design-guide.ts:87-90 | delete, code says it |
| 26 | MCP mode has the full guide behind read_diagram_guide | restates | mcp-excalidraw-server@2.1.2 (npm pack, read, not installed) src/core/mcp-tools.ts | delete, code says it |

## .claude/skills/excalidraw-skill/scripts/lint_diagram.py

10223 bytes, 0 claims (0 restates, 0 enforceable, 0 already enforced, 0 judgment). Verdict: **keep**. script. The draft still runs it; it is the check that already enforces 6 of SKILL.md's rules (nodes<=15, label words, aspect, colors, crossings, label overlap/spill, crooked arrows). Candidate additions: hand-font glyph check, leading-space check, box-over-box overlap.

Script or asset: no claims.

## .claude/skills/excalidraw-skill/scripts/place.py

13779 bytes, 0 claims (0 restates, 0 enforceable, 0 already enforced, 0 judgment). Verdict: **keep**. script. The draft still uses it as the layout builder (Diagram.box/arrow/zone/panel/emit). Candidate addition: raise on a second panel().

Script or asset: no claims.

