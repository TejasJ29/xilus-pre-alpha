# Studio: the design

A page for the control room, beside Tessera (`index.html`) and the classic page. Both show the same work and
have a small link to each other in the top bar (`src/other-page.ts`). It keeps Tessera's
family likeness (black, violet, a pixel face, small pixel figures) and is written from scratch.

## Who it is for and what it has to do

One person who is learning to code. They are not watching a dashboard: they gave a job to a small crew and
want to know three things at any moment. **Who is here? What are they doing? Is it my turn?**
Every screen answers one of these, in that order.

## The idea: a crew made of tiles

A tessera is one tile of a mosaic. Everything alive in this app is laid from tiles.

- An agent is a figure of tiles, each with its own outline (a beret, a hard hat, one big eye).
- Figures **stand on something**: in the start window on a lit floor, on Home on the edge of the box you
  write in, in the work on the track of their own step. Where a figure stands is information.
- When the app looks for an AI tool, its tiles are scattered. Found: they fall into place. Not found: only
  the gaps between the tiles are there. This is the one big moment of motion.

Everything around the figures is quiet: no frames around frames, no badges, no counters in boxes.

## Colour: whose move is it

| Name  | Value     | Means                                                       |
| ----- | --------- | ----------------------------------------------------------- |
| Night | `#000000` | The ground. Real black, not a tinted one.                   |
| Ink   | `#17121f` | A surface you can work on. `#221a30` for one on top of it.  |
| Chalk | `#f2eefb` | Text. `#a99fc0` for less important text, nothing is dimmer. |
| Tile  | `#7a45f5` | The app and its agents. `#b79cff` for violet words.         |
| Lamp  | `#ffc94d` | **You.** Something waits for your decision. Nothing else.   |
| Coral | `#ff8573` | Something went wrong.                                       |

There is no green: finished work is simply a full row of violet tiles and the word "Done". So a lamp on the
screen always means the same thing, and it can be seen from across the room. All text pairs are above 5:1.

## Type

- **Silkscreen** (pixel) for one headline per screen, and for nothing small. Only at 16, 24, 32, 40 and 48 px:
  it is drawn on a grid of 8, other sizes blur.
- **Inter** for everything one reads: 15/23 text, 13/19 side notes, 18/27 the Lead and leading lines, 20/27
  titles. Weights 400 and 500, 600 for titles.
- **JetBrains Mono** only for what is really typed: commands, file names, code. Never for labels.

Sentence case everywhere. Lines stay under about 70 characters.

## Shape and space

- Surfaces and buttons have corners with one tile missing (`.cut`), drawn with backgrounds, not with
  `clip-path`, so the focus ring is never cut off. There is no border radius and no shadow.
- Space in steps of 8 (4 inside controls). Groups are made by distance first, by tone second, by a line last.
- Text and figures are left aligned. Nothing is centred except in an empty preview.

## Layout

```
Start window                                   Home
 WHO IS HERE?                                   WHAT SHOULD WE BUILD?        Your work
 one plain sentence                             website  data  phone app …   A website for my bakery
                                                  ▟▙  ▟▙  ▟▙  ▟▙              lamp: ready for you
  ▟▙      ▟▙      ░░      ░░                    ┌──────────────────────┐     A quiz game
 ═══lit floor════════════════                   │ say it in your words │      Done
 Claude   Open    Codex   Anti-                 │              [Send]  │
 Code     Code            gravity               └──────────────────────┘
 ready    later   install …                     try: … … …
 ───────────────────────────────
 [Go on] what is missing  [Check again]   <- this line stays in view

Work                                                              Review
 ┌ talk ───────┬ YOUR TURN ─────────────┬ preview ──────┐          Make a menu page
 │ Lead …      │ 1 Home page            │               │          What was made
 │ you …       │ ■■■■■■▟▙· · · building │   the result  │          Was it checked?
 │             │ 2 Menu page            │               │          If you say yes
 │ [write …]   │ ■■■■■■■■■■■■▟▙ you     │               │          [Send it back] [Yes, keep it]
 └─────────────┴────────────────────────┴───────────────┘
```

Settings are six pages in one row (AI tools, Agents at work, Approvals, Allowance, History, This page), with the
same row of tiles under the chosen one as the templates on Home.

The window "Connect your AI" lies over the start window. It opens by itself the first time, and later only when
the tool nothing works without is not ready; a button opens it again. It has two parts in the order one does them:
that tool with its steps open, then the others with their steps folded.

The start window only says who can work, and gives the steps for the one tool nothing works without. Switches,
models and how to add a tool are in one place, the page "AI tools": each tool on its own piece of floor, what the
app knows about it, its switches at the right. A tool that cannot be used yet comes after them, small. A lamp is
lit only for the tool that is needed; another one may be missing.

"Agents at work" has eight places: lit ones can be used, and who works stands on one. The top bar says the same as
"2/4 agents at work" and leads there.

The track has six places: Waiting, Building, Checks, Reviewer, Decision, Done. Who decides is a choice of two
words above the steps, Auto (the Lead) or Manual (you), with one sentence that says what it means. A lamp is
only lit at "Decision" when it is really your turn. While the Lead decides, it is violet.

Agents write to each other. A row says with whom ("Messages with step 2 and the Lead"), the newest words stand
under the steps, and a window has all of them. On a row a reason of the Lead is short, in the window it is whole.

Before Start, a row also says what its agent may do, and "Change this step" opens the window "Change the steps".
There each field is a question at the left and the answer at the right, as in the review. The line at the bottom
of the window is the only place for news about the whole plan (refused, changed elsewhere, replaced), because it
is always in sight, and beside it is always the one button that helps. What is typed stays until it is saved or
thrown away; until then there is no Start. A box to tick is a square; one of several has cut corners.

While a plan runs, "Give this step to another agent" is a quiet link on every step that nobody works on. It
becomes the main button of a step whose agent cannot be used, right under the reason. The window has the agents of
"Change the steps" and one sentence on what happens to work that exists; another company is lit, above the button.

What Start costs, and that code goes to another company, stands beside Start and never behind something to open;
the second is lit. In a review, what a change hides (cut off, no text, hidden characters) comes above the answers
in one lit block. Then "Was it checked?" says "Yes, but look closer" in place of the two violet tiles, and
"Technical details" open again, also if they were closed before there was a warning.

There is no side bar. The list of work is on Home and in the title of the work screen, so the work gets the
whole width.

## Motion

1. The start window: tiles fall into place, once per look.
2. Home: choosing another template swaps the crew, tile by tile.
3. The work: when a step moves on, its figure walks along its track. A figure that works takes a small step
   once a second (one CSS transform, nothing drawn again).

With reduced motion (system or settings) all three are simply in their end state.

## Checked against the brief before building

| First thought                             | Why it was wrong                                                                                        | Now                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Side bar, top bar, cards in the middle    | Every agent dashboard looks like this, and Tessera too                                                  | One line at the top, no side bar                                    |
| A canvas of nodes for the work            | At 4 steps Tessera already shrinks it to 47 %, and nobody can read it. It shows the plan, not the state | One row per step with a track; thin wires at the left say who waits |
| Status chips in green, amber, red, violet | Four colours that all shout                                                                             | Two colours with one meaning each, and words                        |
| Small pixel capitals above every group    | Decoration, and unreadable at 9 px                                                                      | Pixel type only as the headline                                     |
| Four equal cards for the AI tools         | The usual card kit; a missing tool looks as important as one that is ready                              | One floor for all; light only under the ones that can work          |
| Showing the raw difference in the review  | It answers a programmer's question                                                                      | Three plain questions; the difference opens on request              |
