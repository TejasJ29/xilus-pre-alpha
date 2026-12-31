# How Tessera looks and moves

A tessera is one tile of a mosaic. That is the idea of the page: a wish is taken apart into pieces, each piece is
a tile, and the user watches the picture fill in. Everything else is quiet, so that the tiles can speak.

## Rules, most important first

1. **Every fact has one place on a screen.** If it is there already, leave the second one out.
2. **"Needs you" is the loudest thing.** Amber is used for nothing else.
3. **What is normal says nothing.** No badge for "connected", no counter that shows 0, no light on something idle.
4. **No box inside a box.** First try space, then a slightly lighter ground, and only then a line.
5. **One main button** in a card or window. The rest is beside it in grey, or one press away.
6. **Sentences like a person says them.** No capitals for labels, no code names, no "A · B · C".

Never hide a warning to make it look calm: code that goes to another company, changed checks, hidden characters
and a last OK are always said in words, where the user decides.

## Colours (`@theme` in tessera.css)

| Name | For |
| --- | --- |
| `ground` | the dark edge with the sidebar |
| `surface` | the page, and code inside a window |
| `raised` | open steps, windows, the message box |
| `lift`, `press` | buttons and menus on those; the same when pointed at |
| `line`, `edge`, `edge-lit` | a thin line, the frame of a control, the frame of one that is on |
| `bright`, `body`, `soft`, `faint` | text, from titles to side notes. All can be read on `raised` |
| `ghost` | signs and numbers that are only decoration, never text that matters |
| `iris` and its family | the one main button (`iris-fill`), what is chosen, focus, and work that is going on |
| `amber` | needs you. `rose`: stuck or wrong. `mint`: only for a good answer in a review |

The greys have a little violet in them. No gradients as decoration and no glow.

## Two looks (look.ts, light.css)

Dark is what everybody gets. Light, or like the computer, is a choice in the settings and in the search. It is one
design: in both looks what is nearer is lighter. No colour is written where it is used: it gets a name in
`tessera.css` and a light value in `light.css`. The painted office has its colours in `office-draw.js`, in both
`NIGHT` and `DAY`. `light.test.ts` guards this, and the contrast: text 4.5:1, controls 3:1.

## Type

Inter for all text: 12 (`text-xs`) for side notes, 13 (`text-ui`) for controls and lists, 14 (`text-sm`) for the names
of steps, 15 for what is read (the chat), 30 for the one question of the first page. Weights 400 and 500, 600 only
for the title of a window. JetBrains Mono only for real code, files and branches. Silkscreen (`font-pixel`) only for
the name "Tessera". Numbers that change use `tabular-nums`.

## Shapes

Controls 7 to 8 px, cards 10, the page 12, windows 16. What is inside is never rounder than what is around it.
Tiles have sharp corners. Shadows only under what floats.

## The canvas (canvas.js, canvas-layout.ts, canvas.css)

The same steps as in the list, as cards on a sheet that can be moved and made larger. A card says only what a step is,
who does it and how it is. The rest stands beside the sheet once the card is pressed, or below it when the window is
narrow. What is said about a step comes from `step-parts.js`, so that the list and the canvas never differ. No line
runs behind a card, and the plan can never be moved out of sight.

## The office (office.js, office-rules.ts, office-draw.js, office.css)

Everybody who works, from all plans that go on, in one painted room. Each figure is where its step is: at its desk, at
the checks, with the reviewer, with the Lead, or on the amber floor before the user. Who carries work has its tile above
the head. A finished step lays its tile on the wall. The floor is lit under who builds. The tiles on a desk say that work
goes on, never how much is left. At most 12 desks. Names are real text, so they can be read out and pressed.

It has to run on a weak computer: what stands still is painted once, no picture is painted when nothing moves, when
another page is open or when the window is hidden, and a slow computer gets a less sharp picture instead of a jerky one.

Above who works stands one short line of what it really did last. It stays at least 1.5 s and is never invented. In a
small room it is one word. The Lead, the checks and the reviewer are buttons over their desks. Their card stands on
the right; if it would cover who was pressed, the room moves aside, and in a narrow window it is at the lower edge.
Who waits for an answer is still, at a dark desk, with the talk sign.

## The decisions (decisions-view.js, decisions.ts, decisions.css)

One line is one decision: who (a figure in 9 x 8 pixels), what in one sentence, the time at the end, the reason below
in soft. Only the name of the step or plan is bright. The same thing several times in a row is one line. Days are
small headings that stay in sight. No boxes, no lines, no amber: nothing here needs the user. What is being read
never moves: news say "2 new" instead.

## What an agent did (step-log-view.js, step-log.ts, step-log.css)

Its own words are what one reads. Its tools are one quiet line each, and the same work in a row is one line. What became
of the work has the sign of that state. The time shows where the mouse is. New lines come in below, and the window
only follows them for who is at the end.

## How a job went (job-report-view.js, job-report.ts, job-report.css)

Facts first, in words. Then one line for each step and each worker, with a bar for its share of the written tokens.
Before Start one quiet line guesses what the job will take. Without an earlier job there is no guess.

## The list above the message box (box-list.js, box-rules.ts, box-commands.ts, box-files.ts, box-list.css)

`/` at the beginning of a message opens the commands, `@` the files of the project. The same rows as every menu, as
wide as the message box, no movement. Only what works on this screen is offered, and nothing works by command alone.
The cursor stays in the message box. The shadow only goes upwards, so that what is being typed stays bright.

## The first pages (welcome.js, welcome.css)

Three pages, once. A short picture of the sign while the app opens, once for each start. Settings, About shows them again.

## Building blocks (tessera.css, parts.css, and windows.css for what stands inside a window)

`btn`, `btn-main`, `btn-quiet`, `btn-sm`, `icon-btn`, `row` (one line of a list or menu), `seg` (one of two or three),
`switch`, `field`, `setting` (a line of the settings), `pick` (one choice of a list), `note` with `note-warn` or
`note-bad`, `rows` (a list with one thin line between two things), `code-box`, `window` with `window-head`, `window-body` and `window-foot`. Use these before writing a new one.

## The signs (tiles.js)

One picture of 5 by 5 tiles for each state, in the sidebar, beside the steps and in the search. A filled tile with
something cut out of it wants the user. At work the tiles glimmer; checks run through them line by line; a reviewer
reads from left to right. Done is a grey tick: it steps back.

## Movement

Movement shows what changed, or that work is going on. Nothing moves to look nice.

| What | How |
| --- | --- |
| Press | `scale: 0.97`, 120 ms |
| Pointed at | the colour comes at once and leaves in 160 ms |
| Something new in a list | fades in and rises 6 px, 240 ms, 35 ms apart, never when the page is drawn for the first time |
| A step that opens or closes | its height, 240 ms; the line beside it goes along |
| State of a step | the tiles of one sign turn into the next, 260 ms |
| Work is passed on | the line draws itself to the next step, 520 ms |
| Work goes on, on the canvas | a tile runs along the line to that step, 2.4 s |
| The canvas goes somewhere by itself | 300 ms; under the hand of the user it follows at once |
| Somebody walks in the office | 3.6 tiles a second, at most 3.6 s, begins and ends softly |
| Words above a head change | 220 ms, the box takes the new width |
| A plan comes into the project | a light over its tiles, 90 ms from one to the next, 480 ms each, once |
| A message in the office | a small tile flies over, 900 ms |
| A window | 240 ms from 97.5 %, only when it opens |
| A team card turns over | 480 ms with its own curve, because it also has to look right on the way back |
| A team card is pointed at | its picture goes on to a second one, tile by tile, about 350 ms (the letters in templates.js) |
| Something was finished | its tile jumps once, 460 ms; when the plan is in the project, the whole row does |
| The search, and all that the keyboard does | no movement |

The curve is `--ease-out`. Never `ease-in`, never `transition: all`, no bounce but for tiles that are laid or finished.
With "Less motion", or when the system asks for it, nothing slides or shimmers; colours still change.

The page is drawn anew when news comes from the server. Use `draw(mount, html)` from draw.js for that: it changes only
what is different, so nothing blinks or begins again. Give what can move or come and go a `data-key`; add
`data-enter` to let it come in, and `data-move` to let it slide to a new place.

## Calling the user

The computer calls only when the user looks elsewhere and something waits for them (news.ts): never for progress.
Several at once are one call. It is asked for once, when the agents begin, because then it makes sense; a "not now" is
kept. On the page it is one line at the bottom, never over a window. What was settled meanwhile takes its mark away.

## Where this comes from

Looked at in December 2026: Linear on its [redesign](https://linear.app/now/how-we-redesigned-the-linear-ui) and its
[calmer refresh](https://linear.app/now/behind-the-latest-design-refresh), the
[Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines) of Vercel,
[Rauno Freiberg's rules](https://github.com/raunofreiberg/interfaces), Emil Kowalski on
[movement](https://github.com/emilkowalski/skills/blob/main/skills/emil-design-eng/SKILL.md), Buildkite on
[lists instead of a canvas](https://buildkite.com/resources/changelog/356-a-simpler-build-page-layout-with-a-new-list-view/),
and the [agent view](https://code.claude.com/docs/en/agent-view) of Claude Code. Some of these could only be read
in extracts.
