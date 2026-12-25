# Lockpick Minigame — Foundry VTT v12–v14 · dnd5e & Level Up (a5e)

Mini-games the GM requests for a specific character, for **Foundry VTT** with
**dnd5e** and **Level Up Advanced 5e**: a pin-tumbler **lockpicking** game
(Sleight of Hand check, no tools needed) and four **Arcana** workings — unweave a ward, attune
to a resonance, sound a hidden weave, trace a sigil. The character's roll, made the system's own way,
decides how hard the game is. Plus a set of puzzles the GM can hand out.

---

## Installation

Drop the `lockpick-minigame/` folder into your `Data/modules/` directory,
then enable it in **Game Settings → Manage Modules**.

---

## Requesting a challenge (GM)

Nothing is tied to doors or tiles: the GM asks a specific character for a
challenge whenever the story needs it.

1. **VTools → Puzzles & Challenges** (the module's only button) — under
   **What**, pick a rolled challenge (the lock or one of the Arcana workings),
   then the character (the selected token's character is first in the list),
   the **DC** and, optionally, **what it is on** ("Iron-bound chest", "Sealed
   vault door"). Tick **Secret** to keep the DC from the players: it is left
   off the card, the roll and the game, and only the GM's copy of the card
   shows it. Tick **Others can watch** to give the other players a read-only
   window of the attempt, so they can follow every move live. (The same menu
   sends puzzles — see *Puzzles*.)
2. A **request card** appears in chat. Only that character's owner (and the GM)
   gets the button (**Roll & pick the lock**, **Roll Arcana & unweave**, …);
   everyone else sees "Waiting for …". If several players own the character,
   the first one to press it gets the attempt.
3. The card follows the attempt: *picking…* → *Picked by …* or *The pick snapped — the lock held*
   (*Unwoven by …* / *The ward held* and so on for Arcana). After a failure the
   GM can **Allow another try**.

Every game ends on the board itself, with a picture of what you actually did:
the pins you set and the pick (whole, or snapped in two), the sigil as you
traced it, the ward's rings as you left them and how far the light got, the
runes you woke, the knots you undid; for a puzzle, the finished grid, the stone
picture whole again, the inscription read, the runes played. A win lights it
in gold with soft rays; a loss leaves it as it ended, gone cold and silver. Under it, a
framed plate with the outcome (*Success* / *Failure*), its name in carved
capitals and a line of what happened.

The game windows are drawn in two metals on black, so a colour always means the
same thing: **gold** is yours (the light, what to aim for, progress, buttons,
success), **silver** is the working's own magic, what is still hidden and what
went out, and the text is parchment. Red is only a small mark during play for
a wrong move or something working against you.

The cards have no colours of their own: they sit on your chat's message card
and take its theme (core, the game system, Carolingian UI and its colour
scheme), with the outcome shown by the icon's colour.

Once the check is rolled, the attempt counts. Closing the game before the end is
giving up (*… gave up*), so a bad roll cannot be re-rolled by walking away; the
GM can still allow another try. If a player's game is cut off (reload, crash,
lost connection), the card says so on its own, and the GM also has a **Reset**
button on any card still in progress. The GM's client records the results, so a
GM has to be online for players to start a challenge.

From a macro:

```js
const api = game.modules.get('lockpick-minigame').api;
const actor = canvas.tokens.controlled[0]?.actor;
api.requestLockpick({ actor, dc: 17, label: 'Iron-bound chest' });
api.requestChallenge({ kind: 'ward', actor, dc: 16, label: 'Sealed vault door', hideDC: true, watch: true });
//                     kind: 'lock' | 'ward' | 'resonance' | 'echo' (Sound the Weave) | 'sigil'
api.openMenu('sigil');            // the menu, with a challenge or a puzzle ('sudoku', …) preselected
```

### The roll

The check is rolled the way the game system rolls it, so its roll dialog,
advantage and disadvantage, Reliable Talent, expertise dice and situational
bonuses all apply, and the roll card is the system's own:

| | dnd5e | Level Up (a5e) | any other system |
|---|---|---|---|
| Lockpicking | Sleight of Hand skill check | Sleight of Hand skill check | 1d20 + the Sleight of Hand bonus (Dex + proficiency) |
| Arcana | Arcana skill check | Arcana skill check | 1d20 + the Arcana bonus |

Closing the system's roll dialog cancels the attempt and leaves the card open.
With Dice So Nice the game opens once the die has landed.

---

## Lockpicking

### How it works

1. The player presses **Roll & pick the lock** on the request card.
2. The **check** is rolled (see *The roll* above) — it sets how hard the game
   will be. No tools are needed or looked for: it is Dexterity (Sleight of Hand).
3. The **mini-game opens** — a cutaway of the lock with the pick in the keyway.
4. **Hold** the mouse to slide the pick, **release on gold** under a pin to set
   it; releasing on red costs an attempt.
5. Set all pins → **Lock Picked**. Three misses → **the pick snaps** and the
   game closes: the lock stays shut. That is only what the result says; nothing
   leaves the inventory.

The GM watches the attempt live, and so do the other players when **Others can
watch** is ticked on the request (see *Module Settings*).

### Difficulty

The lock always has 7 pins. **The DC decides how many you must set** (the rest
start already set):

| DC      | Pins to set |
|---------|-------------|
| below 15 | 2 |
| 15–16   | 3 |
| 17–19   | 4 |
| 20–24   | 5 |
| 25–29   | 6 |
| 30+     | 7 |

**The roll decides how the pick handles.** The further the roll beats the DC,
the slower and steadier the pick moves; a roll under the DC makes it fast and
jerky (higher DCs add speed too). A natural 20 gives the calmest pick, a
natural 1 the wildest. The target zones never change size: a gold zone under
each pin, with a red band on both sides.

---

## Arcana challenges

Each one starts with an **Arcana check** (see *The roll* above). As with
locks, **the DC shapes the puzzle and the roll decides how much room the caster
gets**; a natural 20 and a natural 1 are the extremes. Every working is
generated from a seed, so spectators see exactly the same board.

### Unweave the Ward

The goal is written on the board: **set every gap on the line of light**. A line
is etched into the stone from the core at the centre to a crystal on the rim.
It is rarely straight: between two rings it may bend one step along the groove,
and it points a different way every time (one ward never starts the way the last
one did on that table). Between core and crystal sit stone rings, each a solid
wall with one **gap** in it. The light runs along the line and stops at the
first ring whose gap is off it; that gap pulses gold, and a dotted trace shows
the rest of the way. Turn the ring until its gap is on the line and the light
runs on to the next ring. When every gap is on the line, the crystal lights and
the ward comes apart.

**Drag** a ring to turn it (a click turns it one step clockwise, a right-click
one step back, the mouse wheel works too). Turning is free. Some rings are
**linked**: turning one turns another as well. Links are not drawn on the board;
**point at a ring** and every ring that turns with it is outlined, gold if it
turns the same way, red if it turns the other way. A ring a link has just
turned flashes in that colour. A link fires once (the ring it turns does not
pass the turn on), and a ring may turn two others. From DC 18 two rings may
turn each other, one the same way and one the other way, so they can no longer
be fixed one after the other.

**How you lose:** the ward knits itself back together. A silver seam stitches
its way round the rim from the top, clockwise; when it closes the circle, the
ward holds. The seconds count down in the corner of the board and in the footer
(*Rim closes in*). From DC 13 the ward also **fights back**: every few seconds it
turns its outermost open ring one step back (its links fire too). That ring
glows silver for a moment first, and the interval is written in the corner.

| DC | ≤ 12 | 13–17 | 18–21 | 22+ |
|----|------|-------|-------|-----|
| Rings | 4 | 5 | 5 | 5 |
| Links | 2 | 3 | 4 | 5 |
| Two rings may turn each other | no | no | yes | yes |
| Turns the start is from the solution, at least | 8 | 11 | 12 | 13 |
| The ward turns a ring back every | — | 10 s | 7 s | 6 s |
| Time before the rim closes | 40 s | 50 s | 55 s | 55 s |

**The roll** adds or takes 1.5 s per point above or below the DC (from 60 % to
150 % of the base time; ×1.6 on a natural 20, ×0.6 on a natural 1), and slows or
quickens the ward's turns back by 4 % per point (the interval between them is
80–140 % of the base, 75 % on a natural 1). On a natural 20 the ward does not
turn rings back at all.

### Attune the Resonance

The working's resonance is a **wandering light** in a dark scrying pool ringed
with nine runes. Your **focus** is a ring of light that chases the mouse. Keep
the light inside it: the ring turns gold, the runes around the pool wake one by
one and a clean fifth sounds over the hum. Outside the ring the attunement
fades. Wake all nine runes before your **Concentration** runs out.

Two things fight back. **The ring tightens** with every rune that wakes (a faint
circle shows where it began). And **the light surges**: a red ring closes on
it, it flares, then it darts away for 0.7 s. The wave round the water shows how
you are doing: wild while the light is outside, calm as it attunes.

| DC | ≤ 12 | 13–17 | 18+ |
|----|------|-------|-----|
| Time inside the focus to attune | 6 s | 8 s | 10 s |
| How restless the light is | quick | fast | very fast, with sudden swerves |
| A surge every | 7 s | 5.5 s | 4.5 s |
| The ring tightens by | 20 % | 30 % | 40 % |
| Attunement fades at, of the speed it grows | 60 % | 80 % | 100 % |

**The roll** decides how well your focus obeys you. The better it beats the DC,
the wider the ring, the sharper it answers the mouse and the faster it can move
at all; a low roll leaves it narrow and dragging behind your hand, and at a high
DC the light can outrun it for a moment, so you have to lead it. A natural 20 is
the widest and sharpest, a natural 1 the narrowest and slowest. Concentration:
40 s ± 2 s per point, between 30 and 65 s (75 s on a natural 20, 30 s on a
natural 1).

### Sound the Weave

A weave of light is hidden in a black mirror: threads that run out from one to
three **knots** to the edge. **Click** to call into the dark. A pale ring spreads
from the spot, and every thread it reaches glints and then stays faintly seen,
so the weave comes out of the dark call by call. Threads grow **thicker and
brighter towards their knot**, and motes of light run along them towards it, so
every glimpse tells you which way to go. A knot shows itself (three loops of
light) once a call comes close; click it to **undo** it: it flares gold and its
threads unravel. Undo every knot before your **calls** run out. Each call costs
one, and two clicks within a quarter second count as one. While you point at
the mirror, a dashed circle shows how far a call would reach.

**How you lose:** the calls left are written in the corner of the board and in
the footer; when none are left and a knot still holds, so does the weave. From
DC 13 the weave also **ties itself again**: round an undone knot a silver seam
closes, and when it meets, the knot is back (one more call to undo it). It is
usually best to find every knot first and strike them one after the other.

| DC | ≤ 12 | 13–17 | 18+ |
|----|------|-------|-----|
| Knots | 1 | 2 | 3 |
| Threads to each knot | 6 | 5 | 4 |
| Threads | straight | gently bent | bent |
| Calls (at the DC) | 4 | 6 | 8 |
| An undone knot ties again after | — | 12 s | 8 s |
| How close a click must land on a knot | 17 px | 15 px | 12 px |

**The roll** adds a call for every 3 points above the DC (up to 3) and takes one
for every 3 below (up to 2; +3 on a natural 20, −2 on a natural 1), carries the
call further (36 % of the mirror's radius, 1.2 % more or less a point, 28–48 %;
50 % on a natural 20, 26 % on a natural 1) and stretches the time before a knot
ties again by 4 % a point (80–140 %; ×1.5 on a natural 20, ×0.75 on a natural 1).

### Trace the Sigil

A sigil flares across a field of stars and fades. Then draw it again from
memory, **star by star, in the same order** — click each star or drag through
them. A wrong star **cracks** the line; three cracks and the working fails.
**Mana** drains while you trace.

| DC | ≤ 12 | 13–17 | 18+ |
|----|------|-------|-----|
| Strokes | 4 | 6 | 8 |

**The roll** sets how long the sigil stays lit (2.6 s ± 0.15 s per point,
1.2–5 s; 6 s on a natural 20, 1 s on a natural 1) and the mana (22 s ± 1 s per
point, 10–35 s; 40 s on a natural 20, 10 s on a natural 1). A successful check
marks the first star. Beating the DC by 5 gives one **Recall** (the sigil plays
again for 4 s of mana; tracing waits until it is over); a natural 20 gives two.

---

## Puzzles (GM)

Open **VTools → Puzzles & Challenges** and pick a puzzle under **What**:
Sudoku, Sliding tiles, Cipher or Rune sequence, each in three difficulties.

**Cipher:** a word or a phrase is written in a fantasy script (Infernal, Abyssal
or Elvish), one big glyph per letter with a slot under it. Type a letter under a
glyph and it fills in under every copy of that glyph; click a codex entry to
write its letter. Pointing at a glyph lights its codex entry. After a check,
wrong letters turn red. The glyphs the codex lacks are worked out from the words
themselves.

| | Easy | Medium | Hard |
|---|---|---|---|
| Text | one word | a short phrase | a longer phrase |
| Codex | the whole alphabet | 14 letters, lacks 2 of the text's | 12 letters, lacks up to 4 of the text's |
| Glyphs the codex lacks | glow silver | glow silver | not marked |
| Caesar wheel | — | turned; the inscription says how far | turned; nobody knows how far |
| Checks | any, as soon as every slot is filled | any, as soon as every slot is filled | 3 (press **Check**); then the cipher holds |

**The wheel:** from Medium the scribe turned a Caesar wheel before writing, so
every glyph stands for a letter some places further along the alphabet. Turn
your wheel (under the codex) and the codex letters move with it; at the right
setting the codex reads true. On Medium the inscription tells you the setting;
on Hard, turn until the words make sense.

**Riddle** (checkbox in the menu, any difficulty): the inscription is a riddle.
Once it is read, the riddle is asked under it, and only its answer opens the
way (on Hard a wrong answer costs a check too). The GM can write their own
riddle under **Your riddle** with its **Answer** (several answers that also
count are separated by "/"); left empty, an old riddle is picked. The GM can
also set the word or phrase and the script. The scripts only have the letters
A–Z, so a phrase or an answer in another alphabet is marked in the menu and not
sent.

- **Send to** — all connected players, one player, or **Only me** (the GM solves
  it; also used automatically when no player is connected).
- **Solve together** (checkbox) — *checked*: one shared puzzle, every move by
  anyone appears for everyone and one solve ends it for all (a Hard cipher's
  three checks are the party's, and one reader opens the riddle for all);
  *unchecked*: each player gets their own copy of the same puzzle.
- **Others can watch** (checkbox) — when the puzzle goes to one player, or the GM
  solves it alone, everyone else online gets a read-only window and can follow it
  live. Only the GM sees a cipher's answer, and only the GM can join in.
- The GM gets a spectator window with a roster of the players and their status.
  With own copies, click a name to see that player's board; **Join in / Solve a
  copy** lets the GM play too.
- Watching a sudoku, the GM can tick **Show the answers**: the players' right
  digits turn gold, wrong ones red, and every empty cell shows its answer
  faintly. Only the GM's window shows it; the tick is remembered.

---

## Module Settings (GM)

| Setting | Default | Description |
|---------|---------|-------------|
| Default DC | 15 | Pre-filled in the Puzzles & Challenges menu |
| Keep the DC secret by default | Off | Pre-ticks **Secret** in the menu |
| Show challenges live to the GM | **On** | Spectator window for the GM while a player picks a lock or works an Arcana challenge |
| Others can watch by default | Off | Pre-ticks **Others can watch** in the menu |

---

## Compatibility

- Foundry VTT **v12 – v14** (verified on v14)
- dnd5e system **v3.0+**
- Level Up Advanced 5e (a5e) system
- No dependencies. VTools adds the toolbar button; without it use the macro API (`api.openMenu()`).

### Credits

The capitals on the boards and end screens are **Cormorant SC** (© 2015 the
Cormorant Project Authors), with the digits of its sister Cormorant Infant. Both
are shipped with the module under the SIL Open Font License 1.1 — see
[`styles/fonts/CormorantSC-OFL.txt`](styles/fonts/CormorantSC-OFL.txt).

### Foundry versions

Every window and dialog is an **ApplicationV2** / **DialogV2** (no jQuery), so
nothing depends on the V1 framework that core removes in v16. The game windows
share one base ([`scripts/app-window.mjs`](scripts/app-window.mjs)): always
dark, and never popped out into a separate browser window (the games listen
for the pointer and animation frames on the main one). The remaining
version-sensitive lookups live in [`scripts/compat.mjs`](scripts/compat.mjs):

| API | v12 | v13 / v14 |
|---|---|---|
| Chat card hook | `renderChatMessage` (jQuery) | `renderChatMessageHTML` (HTMLElement) |
| UUID lookup | `fromUuidSync` | `foundry.utils.fromUuidSync` |
| DialogV2 content | an HTML string | a `<div>` (a string would be sanitised) |
