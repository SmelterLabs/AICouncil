# Design: "Debate Night"

The web app (`web/`) looks like a televised debate. Casey chose this direction on 2026-12-02 from two rounds of options. `PRODUCT.md` says who it is for and what is in scope.

## The idea

A debate is an event with named speakers. The answer comes first; the argument is below it for anyone who wants it.

## Palette

| Token | Value | Use |
|---|---|---|
| `--navy` / `--deep` | `#0b1533` / `#070e24` | The studio: page ground, one overhead light at the top |
| `--paper` | `#f4f6fb` | Anything being read: the topic bar, the result, what a member said |
| `--gold` | `#ffc53d` | The topic tag, section headings on navy, the one primary button |
| `--gemini` `--claude` `--gpt` `--grok` | `#6698ff` `#ff6f64` `#22b573` `#c9cfdd` | One colour per member, the same everywhere that member appears |
| `--alarm` | `#ff8a80` | A debate that did not finish, and form errors |

Member colours carry navy text when used as a fill and must stay readable as text on the podium navy (4.5:1).

## Type

- **Sofia Sans Condensed**, 800, uppercase: names, section headings, the wordmark, dates. Also the question in the topic bar (sentence case).
- **Sofia Sans**: everything that is read.
- Both are self-hosted in `web/fonts/`; the page makes no outside requests.

## Components

- **Topic bar**: gold tag joined to a white bar holding the question. On the home page the same bar is the question box.
- **Name strap**: a block in the member's colour (name, what kind of turn, confidence) joined to a white panel with what they said. Debaters alternate sides. Square corners. This is the unit of the conversation; do not put turns in cards.
- **Podium**: one per member, the chair's set apart. Height follows the member's stated confidence. On the home page the podiums are the member checkboxes.
- **Confidence bar**: ten segments. Used for the chair's confidence on the result and in the history list.
- **Fold**: a hairline row that opens. Used for each disagreement and the chair's other sections.

## Motion

One law: things arrive with an exponential ease-out (`--out`) and then stay still.

- First paint of a finished debate: the topic bar wipes in, the result rises, the confidence segments fill in order, the podiums rise.
- Scrolling the exchange: each name strap wipes out from its name block as it enters, and the chip and podium of whoever is at mid-screen light up.
- The only looping motion is the dot on a debate that is running now.
- `prefers-reduced-motion` turns all of it off.

## Rules

- The result, its confidence and the disagreements are visible before any transcript.
- Long turns fold at about 19rem with "Read all of it"; nothing is cut permanently.
- Critiques are shown addressed to the member they answered ("to GPT"), using the mapping the chair was given.
- Model text is escaped before any markup is added (`Council.md`).
- Old debates (no confidence, unstructured synthesis, chair also debating), failed debates and running debates must all render.
