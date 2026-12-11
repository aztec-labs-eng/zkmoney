---
name: writing-well
description: Tighten prose the Zinsser way (cut clutter, one thought per sentence, active verbs, the point first). Use for the writing-well pass that create-pr and linear-issues run, or when the user asks to tighten a title, PR body, issue, doc or reply.
---

# writing-well

A pass over prose a person reads: a PR title and body, a Linear issue, a doc, a reply. It keeps the meaning and cuts the rest. The Style section of AGENTS.md still applies.

## Rules

1. **Cut clutter.** Bracket each word that does no work and read the sentence without it. If the sentence still works, the word goes. Write *to*, not *in order to*; *because*, not *due to the fact that*; *now*, not *at this point in time* or *currently*; *use*, *help*, *many*, *enough*, *try*, *do*, not *utilize*, *assistance*, *numerous*, *sufficient*, *attempt*, *implement*. Delete throat-clearing such as *It should be noted that*, *Note that*, *It's worth mentioning* and *Basically*. Delete a modifier its word already carries: *end result*, *completely finished*, *fully verified*.
2. **One thought per sentence.** A tangled sentence usually holds two thoughts, so split it. Prefer the short word.
3. **Active verbs and named actors.** Write "The syncer throws when it cannot find the block", not "An error is thrown when the block is not found". Pick the precise verb: *retries*, *drops* or *logs*, not *handles*.
4. **People doing things, not concept nouns.** Write "Know the facts before you decide", not "Capacity planning adds objectivity to the decision-making process". Turn a stack of nouns into a verb.
5. **Commit.** Cut hedges: *a bit*, *sort of*, *kind of*, *rather*, *quite*, *very*, *fairly*, *arguably*, *generally*, *potentially*, *it seems*, *I think*, *probably*. When you are unsure, say what you know and what you don't, one plain sentence each.
6. **No hype and no pre-reaction.** Cut *robust*, *powerful*, *seamless*, *elegant*, *comprehensive* and *simple*, and *surprisingly*, *interestingly*, *importantly*, *of course*, *notably* and *crucially*. Let a fact land bare, with no exclamation point. Never overstate: one caught exaggeration taints the rest.
7. **Plain words in one voice.** Write *use*, not *leverage*, and drop *paradigm*, *synergy*, *streamline*, *empower*, *ecosystem*, *deep dive*, *under the hood* and *moving forward*, and *indeed*, *moreover*, *thus*, *hence* and *furthermore*. Repeat the plain word rather than hunt for a synonym. Write as you would say it to a colleague, neither stiff nor chummy, and keep person, tense and tone the same throughout.
8. **Explain from the bottom up.** Start with the one fact the reader needs before anything else. After each sentence, ask what the reader wants to know next, and answer that. Define a term the first time you use it, in a few words.
9. **Lead with the point and stop when done.** The first sentence carries the problem, the result or the fact, never a restatement of the task. End without *In summary*, a recap or a closing pleasantry.
10. **Make one point.** Decide what the piece is really about and cut the rest, however fond of it you are.
11. **Titles state the outcome, verb first:** "keep the balance during a resync", not "Balance resync improvements".
12. **Mechanics.** Start a sentence with *But* when you need to; put *however* mid-sentence. Default to *that*, and use *which* only after a comma. Prefer the period to the semicolon. End a sentence on the word that matters. Make each pronoun and modifier point at the noun you mean.

## The rewrite pass

Read the draft as its reader would, tracking what they know at each point:

1. Does the first sentence carry the point? If not, delete everything above the sentence that does.
2. Does each sentence hold one thought, with an active verb and a named actor?
3. Is any word clutter, a hedge, hype, a pre-reaction or throat-clearing? Cut it.
4. Would a newcomer know each term? Define it in place or replace it.
5. Does the ending stop, or does it summarize? Cut the summary.
6. When a sentence keeps fighting you, ask whether you need it at all. Deletion is the quickest fix.

The pass is done when another pass changes nothing.

Distilled from William Zinsser, *On Writing Well* (6th ed.), through the skill that `SOURCE.md` names.
