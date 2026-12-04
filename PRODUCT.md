# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Casey, alone. He opens it on his PC and on his phone, over the tailnet, to put a question to the council and to read what it concluded. He usually arrives wanting the answer, not the transcript.

## Product Purpose

Four AI models (Gemini, Claude, Grok, GPT) debate one question: each answers alone, they critique each other anonymously, and one of them, who sat out the debate, writes the synthesis. The web app starts a debate and shows finished ones. Success is that Casey can read the recommendation, how confident the council is, and where it disagreed, without digging through the rounds.

## Positioning

The value is the disagreement between different vendors' models and an honest account of it. The synthesis is allowed to say the council did not resolve the question.

## Operating Context

- A debate takes about five minutes. Casey also starts debates from the `/council` command and lands on the transcript by link.
- Finished debates are also posted to a Discord channel.
- The page has no sign-in and is reachable only on Casey's tailnet.

## Capabilities and Constraints

- Static HTML, CSS and JavaScript in `web/`, served by the Express service. No build step, no framework.
- Data comes from `GET /council` (list) and `GET /council/:id` (session with rounds). Each round row carries member, round number, role, response text (markdown), model id, duration, token counts and a 0-10 confidence on rounds 1 and 2.
- Round 0 is a private premortem; round 1 answers; round 2 anonymized critiques ("Response A/B"); round 3 the chairman's synthesis in five numbered sections (agreement, clashes, weakly evidenced claims, recommendation, confidence).
- The chairman is recused from the debate when three or more members take part.
- Debates before 2026-05-26 have no premortem, no confidence and an unstructured synthesis; the pages must still show them.
- Casey's scope for the 2026-12-02 redesign (confirmed): put the answer first on each debate (recommendation, confidence, where they disagreed), and make the debate read like a debate and a conversation, with animation. Not in scope: a live "who is answering now" view, history search, follow-up questions.

## Evidence on Hand

About 44 real debates in the production history, including failed ones. No testimonials, pricing or public claims exist and none are to be invented.

## Product Principles

- The answer comes before the argument.
- Disagreement is shown, not smoothed over.
- Each member is recognisably itself wherever it appears.
- A stated confidence is a claim by a model, not a measurement.
