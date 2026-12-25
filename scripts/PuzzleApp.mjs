/**
 * PuzzleApp.mjs — puzzle system for lockpick-minigame.
 * Puzzles: Sudoku, Sliding tiles, Cipher, Rune sequence (Simon).
 *
 * Every puzzle the GM opens is a *session* (random id) in one of two modes:
 *   • individual — every recipient solves their own copy of the same puzzle;
 *   • shared     — one puzzle for the whole party: a move made by anyone is
 *                  applied on every client, and one solve ends it for all.
 * The GM gets a read-only spectator window with a roster of the recipients.
 * In individual mode clicking a name shows that player's board. "Join in" /
 * "Solve a copy" lets the GM play as well.
 *
 * Sync traffic is {action:'puzzleSync', session, puzzle, from, name, event, …}
 * on the module socket. One socket listener fans messages out to the open
 * windows of the matching session. Messages are also delivered locally,
 * because socket.emit never echoes back to the sender's own client.
 */

import { oocChatData } from './compat.mjs';
import { GameWindow } from './app-window.mjs';
import { resultCard } from './cards.mjs';
import { Sfx } from './Sfx.mjs';

const MODULE_ID = 'lockpick-minigame';
const CHANNEL   = `module.${MODULE_ID}`;

/** Width / height of styles/stone.jpg — the sliding tiles cut a square from it. */
const STONE_ASPECT = 679 / 452;

export const PUZZLE_TYPES = [
  { id: 'sudoku',  label: 'Sudoku',                   icon: 'fas fa-th' },
  { id: 'sliding', label: 'Sliding tiles',            icon: 'fas fa-border-all' },
  { id: 'cipher',  label: 'Cipher (decode the word)', icon: 'fas fa-font' },
  { id: 'simon',   label: 'Rune sequence (memory)',   icon: 'fas fa-circle' },
];

export const DIFFICULTIES = [
  { id: 'easy',   label: 'Easy'   },
  { id: 'medium', label: 'Medium' },
  { id: 'hard',   label: 'Hard'   },
];

// ─── Dispatcher ──────────────────────────────────────────────────────────────

export function openPuzzle(type, difficulty, opts = {}) {
  let Cls;
  switch (type) {
    case 'sudoku':  Cls = SudokuPuzzle;  break;
    case 'sliding': Cls = SlidingPuzzle; break;
    case 'cipher':  Cls = CipherPuzzle;  break;
    case 'simon':   Cls = SimonPuzzle;   break;
    default: ui.notifications.warn(`Unknown puzzle type: ${type}`); return null;
  }
  _bindSocket();
  const app = new Cls(difficulty, opts);
  app.render(true);
  return app;
}

/**
 * Pre-generate everything random on the GM side, so every client (players and
 * the GM's spectator) gets the exact same puzzle. The cipher used to roll its
 * word and shift on each client, so the GM's "answer" was not the player's.
 */
export function generatePuzzleOpts(type, difficulty, userOpts = {}) {
  const opts = {
    ...userOpts,
    session: userOpts.session ?? foundry.utils.randomID(),
    shared : !!userOpts.shared,
  };
  switch (type) {
    case 'sudoku':  return { ...opts, ..._makeSudokuPuzzle(difficulty) };
    case 'sliding': {
      const size = _slidingSize(difficulty);
      return { ...opts, size, tiles: _slidingGenerateTiles(size, difficulty) };
    }
    case 'cipher':  return { ...opts, ..._makeCipher(difficulty, userOpts) };
    case 'simon':   return { ...opts, sequence: _simonSequence(difficulty) };
    default:        return opts;
  }
}

// ─── Session transport ───────────────────────────────────────────────────────

/** Open puzzle windows on this client. */
const OPEN = new Set();
let _listening = false;

function _bindSocket() {
  if (_listening || !game.socket) return;
  _listening = true;
  game.socket.on(CHANNEL, data => {
    if (data?.action !== 'puzzleSync') return;
    for (const app of [...OPEN]) app._receive(data);
  });
}

function _broadcast(sender, data) {
  game.socket.emit(CHANNEL, data);
  // Other windows of the same client (e.g. the GM's spectator view while the GM
  // also plays) never get this from the socket, so hand it over directly.
  for (const app of [...OPEN]) if (app !== sender) app._receive(data);
}

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = {
  waiting: { icon: 'fa-regular fa-circle',           label: 'has not started yet' },
  solving: { icon: 'fa-solid fa-pen',                label: 'is solving' },
  solved:  { icon: 'fa-solid fa-check',              label: 'solved it' },
  failed:  { icon: 'fa-solid fa-xmark',              label: 'failed' },
  left:    { icon: 'fa-solid fa-right-from-bracket', label: 'closed the puzzle' },
};

// ═════════════════════════════════════════════════════════════════════════════
// BASE
// ═════════════════════════════════════════════════════════════════════════════

class PuzzleBase extends GameWindow {
  /** Key used in sync messages and window ids. */
  static KEY  = 'puzzle';
  /** Human name for chat messages. */
  static NAME = 'Puzzle';
  /** Font Awesome icon of the result medal and chat card. */
  static ICON = 'fa-puzzle-piece';
  /** Window title and width. */
  static TITLE = 'Puzzle';
  static WIDTH = 420;

  static DEFAULT_OPTIONS = { classes: ['lpm-puzzle'] };

  constructor(difficulty, opts = {}) {
    const session   = opts.session ?? foundry.utils.randomID();
    const spectator = !!opts.spectator;
    const shared    = !!opts.shared;
    const title     = new.target.TITLE + (spectator ? ` — ${shared ? 'Party view' : 'Spectating'}` : shared ? ' — Together' : '');
    // One id per session and role: a second window of the same type with a
    // fixed id ('lpm-sudoku') used to land inside the first one, e.g. a
    // playable puzzle inside the GM's read-only spectator frame.
    super({
      id      : `lpm-${new.target.KEY}-${session}${spectator ? '-watch' : ''}`,
      window  : { title },
      position: { width: new.target.WIDTH },
    });

    this.difficulty = difficulty;
    this.session    = session;
    this.shared     = shared;
    this._opts      = opts;
    this._spectator = spectator;
    /** GM solving alone ("Only me", or nobody connected). */
    this._solo      = !spectator && !opts.recipients?.length;
    this._peers     = new Map();   // userId → { name, status, state }
    this._watch     = null;        // spectator, individual mode: whose board is shown
    this._ended     = false;
    this._joined    = false;
    this._timers    = [];

    for (const r of opts.recipients ?? []) {
      this._peers.set(r.id, { name: r.name, status: 'waiting', state: null });
    }
  }

  // ── Rendering helpers ────────────────────────────────────────────────────

  /** Spectator banner + roster, placed at the top of every puzzle. */
  _headerHTML() {
    let out = '';
    if (this._spectator) {
      const n   = this._peers.size;
      const who = n === 0 ? 'Nobody received this puzzle'
        : this.shared ? `Party of ${n}` : `Watching ${n} player${n === 1 ? '' : 's'}`;
      const join = this._canJoin()
        ? `<a class="lpm-join" role="button">▶ ${this.shared ? 'Join in' : 'Solve a copy'}</a>` : '';
      out += `<div class="lpm-spectator-banner"><span><i class="fa-solid fa-eye"></i> ${who}</span>${join}</div>`;
    }
    if (this._spectator || this.shared) out += `<div class="lpm-roster"></div>`;
    return out;
  }

  _canJoin() { return this._spectator && !this._joined && game.user.isGM; }

  _renderRoster(pulseId = null) {
    const el = this.root?.querySelector('.lpm-roster');
    if (!el) return;
    const pickable = this._spectator && !this.shared;
    const chips = [...this._peers].map(([id, p]) => {
      const st  = STATUS[p.status] ?? STATUS.waiting;
      const me  = !this._spectator && id === game.user.id ? ' <em>(you)</em>' : '';
      const cls = ['lpm-chip', `is-${p.status}`];
      if (pickable) cls.push('pickable');
      if (pickable && id === this._watch) cls.push('watched');
      if (id === pulseId) cls.push('pulse');
      return `<span class="${cls.join(' ')}" data-user="${id}" title="${_esc(p.name)} ${st.label}">`
           + `<i class="${st.icon}"></i>${_esc(p.name)}${me}</span>`;
    });
    el.innerHTML = chips.join('') || '<span class="lpm-roster-empty">No players yet</span>';
    this._fit();
  }

  /** Grow the window when its content grew (the height is 'auto', set once in px). */
  _fit() {
    const c = this.root;
    if (c && c.scrollHeight > c.clientHeight + 1) this.setPosition({ height: 'auto' });
  }

  onReady(root) {
    OPEN.add(this);
    root.querySelector('.lpm-join')?.addEventListener('click', ev => { ev.preventDefault(); this._joinAsPlayer(); });
    root.querySelector('.lpm-roster')?.addEventListener('click', ev => {
      const chip = ev.target.closest('.lpm-chip.pickable');
      if (!chip) return;
      this._watch = chip.dataset.user;
      this._renderRoster();
      this._showPeer(this._peers.get(this._watch), null);
    });
    this._renderRoster();
    this._afterRender(root);
  }

  /** Subclass hook: wire the puzzle's own DOM. */
  _afterRender(root) {}

  // ── Sync ─────────────────────────────────────────────────────────────────

  _peer(id, name) {
    let p = this._peers.get(id);
    if (!p) {
      p = { name: name ?? game.users.get(id)?.name ?? 'Unknown', status: 'waiting', state: null };
      this._peers.set(id, p);
    }
    return p;
  }

  /** Update the roster entry of whoever produced `data`. */
  _track(data) {
    const peer = this._peer(data.from, data.name);
    if (data.state !== undefined) peer.state = data.state;
    const ev = data.event;
    if (ev === 'win' || ev === 'fail' || ev === 'leave') {
      peer.status = ev === 'win' ? 'solved' : ev === 'fail' ? 'failed' : 'left';
      // One puzzle, one outcome: the whole party shares it.
      if (this.shared && ev !== 'leave') for (const p of this._peers.values()) p.status = peer.status;
    } else if (peer.status === 'waiting') {
      peer.status = 'solving';
    }
    return peer;
  }

  _emit(event, extra = {}) {
    if (this._spectator) return;
    const data = {
      action: 'puzzleSync', session: this.session, puzzle: this.constructor.KEY,
      from: game.user.id, name: game.user.name, event, ...extra,
    };
    if (event === 'win' || event === 'fail') this._settled = true;
    this._track(data);
    this._renderRoster();
    _broadcast(this, data);
  }

  _receive(data) {
    if (data.session !== this.session || data.puzzle !== this.constructor.KEY) return;
    if (!this._spectator && data.from === game.user.id) return;    // my own echo
    // Individual mode: players never see each other's boards.
    if (!this._spectator && !this.shared) return;
    const peer = this._track(data);
    if (!this.root || this._ended) return;
    this._onPeerUpdate(peer, data);
    if (this._spectator && !this.shared) {
      this._watch ??= data.from;                  // follow the first player who acts
      if (data.from === this._watch) this._showPeer(peer, data);
    } else {
      this._applyRemote(data, peer);
    }
    this._renderRoster(data.from);
  }

  /** Any message from any peer (all modes) — for per-player lists. */
  _onPeerUpdate(peer, data) {}
  /** Shared mode: apply a teammate's move (players and the GM's party view). */
  _applyRemote(data, peer) {}
  /** Individual-mode spectator: show `peer`'s board; `data` is null on a switch. */
  _showPeer(peer, data) {}
  /** Current shared state, handed to the GM when they join a running puzzle. */
  _snapshot() { return undefined; }

  _joinAsPlayer() {
    this._joined = true;
    this.root?.querySelector('.lpm-join')?.remove();
    openPuzzle(this.constructor.KEY, this.difficulty, {
      ...this._opts,
      spectator   : false,
      initialState: this.shared ? this._snapshot() : undefined,
    });
  }

  // ── Endings ──────────────────────────────────────────────────────────────

  /**
   * Replace the window body (never the header) with the outcome, then close.
   * `title` is plain text; `sub` may contain already-escaped HTML.
   */
  _finish(ok, title, sub = '', { post = false } = {}) {
    if (this._ended) return;
    this._ended = true;
    if (post) this._postSuccess();
    const content = this.root;
    if (content) {
      const scene = this._resultScene(ok);
      content.innerHTML = `<div class="lpm-result lpm-result--${ok ? 'win' : 'fail'}">`
        + (scene ? `<div class="lpm-result__scene">${scene}</div>` : '')
        + `<div class="lpm-result__kicker">${ok ? 'Success' : 'Failure'}</div>`
        + `<div class="lpm-result__title">${_esc(title)}</div>`
        + `<div class="lpm-result__rule"><span></span></div>`
        + (sub ? `<div class="lpm-result__sub">${sub}</div>` : '')
        + `</div>`;
      this._afterResult(content);
    }
    this._later(() => this.close(), 2600);
  }

  /** The end picture: a small view of what was done (HTML), or '' for none. */
  _resultScene(ok) { return ''; }
  /** Draws whatever the picture needs once it is in the page (canvases). */
  _afterResult(root) {}

  _postSuccess() {
    const what = `the “${this.constructor.NAME}” puzzle`;
    const me   = _esc(game.user.name);
    const body = this.shared ? `The party solved ${what}. <strong>${me}</strong> made the final move — the way is open.`
               : this._solo  ? 'The way is open.'
               :               `<strong>${me}</strong> solved ${what}.`;
    ChatMessage.create(oocChatData({
      content: resultCard({
        tone: 'success', icon: this.constructor.ICON, title: `${this.constructor.NAME} Solved`,
        subtitle: this.shared ? 'Solved together' : 'Puzzle', body,
      }),
    }));
  }

  _later(fn, ms) {
    const id = setTimeout(() => {
      this._timers = this._timers.filter(t => t !== id);
      fn();
    }, ms);
    this._timers.push(id);
    return id;
  }

  /** Subclass hook: remove document-level listeners. */
  _teardown() {}

  async close(options = {}) {
    // A player who walks away mid-puzzle shows up as such in the GM's roster
    // (not one who has just won or lost and closes before the result screen).
    if (!this._spectator && !this._ended && this.root) {
      this._ended = true;
      if (!this._settled) this._emit('leave');
    }
    OPEN.delete(this);
    this._timers.forEach(clearTimeout);
    this._timers = [];
    this._teardown();
    return super.close(options);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// SUDOKU
// ═════════════════════════════════════════════════════════════════════════════

// ─── Sudoku Generator ─────────────────────────────────────────────────────────

function _sudokuRandPerm(n) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function _generateSudokuGrid() {
  // Base valid grid via modular arithmetic (each row is a left-rotation of the previous)
  const base = [];
  for (let r = 0; r < 9; r++)
    for (let c = 0; c < 9; c++)
      base.push((r * 3 + Math.floor(r / 3) + c) % 9 + 1);

  // Valid transformations that preserve correctness:
  //   shuffle bands (rows of 3), shuffle rows within each band,
  //   shuffle stacks (cols of 3), shuffle cols within each stack,
  //   relabel digits.
  const bandOrder  = _sudokuRandPerm(3);
  const stackOrder = _sudokuRandPerm(3);
  const rowInBand  = [_sudokuRandPerm(3), _sudokuRandPerm(3), _sudokuRandPerm(3)];
  const colInStack = [_sudokuRandPerm(3), _sudokuRandPerm(3), _sudokuRandPerm(3)];
  const digitMap   = _sudokuRandPerm(9);

  const rowMap = [];
  for (let b = 0; b < 3; b++)
    for (let i = 0; i < 3; i++)
      rowMap.push(bandOrder[b] * 3 + rowInBand[bandOrder[b]][i]);

  const colMap = [];
  for (let b = 0; b < 3; b++)
    for (let i = 0; i < 3; i++)
      colMap.push(stackOrder[b] * 3 + colInStack[stackOrder[b]][i]);

  const grid = new Array(81);
  for (let r = 0; r < 9; r++)
    for (let c = 0; c < 9; c++)
      grid[r * 9 + c] = digitMap[base[rowMap[r] * 9 + colMap[c]] - 1] + 1;

  return grid;
}

const _popcount = m => { let n = 0; while (m) { m &= m - 1; n++; } return n; };

/**
 * How many solutions exist (stops at `limit`). Bitmask candidates per row /
 * column / box, always branching on the cell with the fewest candidates.
 * The old first-empty-cell backtracker took up to ~1 s on a hard grid —
 * and it runs when the GM clicks Open, freezing their tab.
 */
function _sudokuCountSolutions(board, limit = 2) {
  const rows = new Uint16Array(9), cols = new Uint16Array(9), boxes = new Uint16Array(9);
  const empty = [];
  for (let i = 0; i < 81; i++) {
    const v = board[i];
    if (!v) { empty.push(i); continue; }
    const r = (i / 9) | 0, c = i % 9, bit = 1 << v;
    rows[r] |= bit; cols[c] |= bit; boxes[((r / 3) | 0) * 3 + ((c / 3) | 0)] |= bit;
  }
  let count = 0;
  const solve = n => {
    if (n === empty.length) { count++; return; }
    let best = n, bestMask = 0, bestCnt = 10;
    for (let k = n; k < empty.length; k++) {
      const i = empty[k], r = (i / 9) | 0, c = i % 9;
      const mask = ~(rows[r] | cols[c] | boxes[((r / 3) | 0) * 3 + ((c / 3) | 0)]) & 0x3FE;
      const cnt = _popcount(mask);
      if (cnt < bestCnt) { bestCnt = cnt; best = k; bestMask = mask; if (cnt <= 1) break; }
    }
    if (!bestCnt) return;                                  // dead end
    [empty[n], empty[best]] = [empty[best], empty[n]];
    const i = empty[n], r = (i / 9) | 0, c = i % 9, b = ((r / 3) | 0) * 3 + ((c / 3) | 0);
    for (let m = bestMask; m && count < limit; ) {
      const bit = m & -m;
      m ^= bit;
      rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
      solve(n + 1);
      rows[r] ^= bit; cols[c] ^= bit; boxes[b] ^= bit;
    }
    [empty[n], empty[best]] = [empty[best], empty[n]];
  };
  solve(0);
  return count;
}

function _makeSudokuPuzzle(difficulty) {
  const solution = _generateSudokuGrid();
  // easy: 46 clues — solvable in ~3-5 min with mostly naked singles
  // medium: 34 clues; hard: 26 clues
  const clues    = difficulty === 'easy' ? 46 : difficulty === 'medium' ? 34 : 26;
  const toRemove = 81 - clues;

  const given   = [...solution];
  const indices = _sudokuRandPerm(81);
  let removed   = 0;

  for (const idx of indices) {
    if (removed >= toRemove) break;
    const saved = given[idx];
    given[idx]  = 0;
    if (_sudokuCountSolutions([...given]) === 1) {
      removed++;
    } else {
      given[idx] = saved; // removing this cell creates ambiguity — keep it
    }
  }

  return { given, solution };
}

class SudokuPuzzle extends PuzzleBase {
  static KEY  = 'sudoku';
  static NAME = 'Sudoku';
  static ICON = 'fa-table-cells';

  constructor(difficulty, opts = {}) {
    super(difficulty, opts);
    const gen = (opts.given && opts.solution) ? opts : _makeSudokuPuzzle(difficulty);
    this.given    = [...gen.given];
    this.solution = [...gen.solution];
    this.board    = opts.initialState?.board ? [...opts.initialState.board] : [...this.given];
    this.selected = null;
    this._cells   = [];
  }

  static TITLE = 'Sudoku';

  contentHTML() {
    const pad = this._spectator ? '' : `
      <div class="lpm-sudoku-pad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button type="button" data-num="${n}">${n}</button>`).join('')}
        <button type="button" class="wide" data-num="0">Clear</button>
      </div>`;
    const hint = this._spectator
      ? (this.shared ? 'Read-only — the party’s board.' : 'Read-only — click a name to see their board.')
      : (this.shared ? 'One board for everyone — click a cell, then 1–9 or the pad.'
                     : 'Click a cell → type 1–9 or use the pad (Delete / 0 clears)');
    // The GM watching may turn the answers on: right digits gold, wrong red, missing ones faint silver.
    const answers = this._spectator && game.user.isGM
      ? `<label class="lpm-answers-toggle" title="Gold: right · red: wrong · faint silver: what belongs in an empty cell">
           <input type="checkbox" class="lpm-answers" ${this._answers ? 'checked' : ''}> Show the answers</label>` : '';
    return `<div class="lpm-sudoku-wrap">
      ${this._headerHTML()}
      <div class="lpm-sudoku-grid"></div>
      ${pad}
      ${answers}
      <div class="lpm-puzzle-hint">${hint}</div>
    </div>`;
  }

  /** The GM's choice to see the answers while watching, remembered on this client. */
  get _answers() {
    if (this._answersOn === undefined) {
      try { this._answersOn = !!game.settings.get(MODULE_ID, 'sudokuAnswers'); } catch (e) { this._answersOn = false; }
    }
    return this._answersOn && this._spectator && game.user.isGM;
  }

  _afterRender(root) {
    const grid = root.querySelector('.lpm-sudoku-grid');
    grid.innerHTML = Array.from({ length: 81 }, (_, i) => {
      return `<div class="lpm-sudoku-cell" data-idx="${i}"></div>`;
    }).join('');
    this._cells = [...grid.children];

    if (!this._spectator) {
      grid.addEventListener('click', ev => {
        const cell = ev.target.closest('.lpm-sudoku-cell');
        if (!cell || this._ended) return;
        Sfx.select();
        this.selected = Number(cell.dataset.idx);
        this._paint();
      });
      // Number pad — makes the puzzle fully playable with the mouse alone.
      root.querySelector('.lpm-sudoku-pad')?.addEventListener('click', ev => {
        const btn = ev.target.closest('button[data-num]');
        if (!btn) return;
        ev.preventDefault();
        this._setDigit(Number(btn.dataset.num));
      });
      // Keyboard: document CAPTURE phase. A listener on the app element never
      // fires reliably (focus sits on the window frame), and without capture +
      // stopPropagation the digits fall through to core and fire hotbar macros.
      this._keyHandler = this._onKey.bind(this);
      document.addEventListener('keydown', this._keyHandler, true);
    }
    root.querySelector('.lpm-answers')?.addEventListener('change', ev => {
      this._answersOn = ev.currentTarget.checked;
      game.settings.set(MODULE_ID, 'sudokuAnswers', this._answersOn).catch(() => {});
      this._paint();
    });
    this._paint();
  }

  _teardown() {
    if (this._keyHandler) document.removeEventListener('keydown', this._keyHandler, true);
    this._keyHandler = null;
  }

  _paint() {
    const reveal = this._answers;
    const sel    = this.selected;
    const selV   = sel !== null ? this.board[sel] : 0;
    const sr = sel !== null ? Math.floor(sel / 9) : -9, sc = sel !== null ? sel % 9 : -9;
    this._cells.forEach((cell, i) => {
      const v = this.board[i], given = !!this.given[i];
      const r = Math.floor(i / 9), c = i % 9;
      cell.textContent = v || '';
      cell.classList.toggle('given',    given);
      cell.classList.toggle('player',   !given && !!v);
      cell.classList.toggle('selected', i === sel);
      cell.classList.toggle('related',  sel !== null && i !== sel && (r === sr || c === sc
        || (Math.floor(r / 3) === Math.floor(sr / 3) && Math.floor(c / 3) === Math.floor(sc / 3))));
      cell.classList.toggle('same',     !!selV && i !== sel && v === selV);
      cell.classList.toggle('error',    reveal && !given && !!v && v !== this.solution[i]);
      cell.classList.toggle('correct',  reveal && !given && !!v && v === this.solution[i]);
      cell.classList.toggle('answer',   reveal && !v);
      cell.dataset.answer = reveal && !v ? this.solution[i] : '';
    });
  }

  /** Brief glow on a cell someone else just changed. */
  _flashCell(i) {
    const cell = this._cells[i];
    if (!cell) return;
    cell.classList.remove('remote');
    void cell.offsetWidth;
    cell.classList.add('remote');
  }

  /** True when this window should receive keyboard input. */
  _ownsKeyboard() {
    const el = this.element;
    if (!el || this._spectator || this._ended) return false;
    const ae = document.activeElement;
    if (ae && ae !== document.body && !el.contains(ae)
        && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return false;   // a text field elsewhere wins
    return this.selected !== null;
  }

  _onKey(e) {
    if (!this._ownsKeyboard()) return;
    const i = this.selected;
    const isDigit = e.key >= '1' && e.key <= '9';
    const isClear = e.key === 'Delete' || e.key === 'Backspace' || e.key === '0';
    const isMove  = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key);
    if (!isDigit && !isClear && !isMove) return;

    // Claim the key so core doesn't also fire a hotbar macro / pan the canvas.
    e.preventDefault();
    e.stopPropagation();

    if (isDigit || isClear) { this._setDigit(isClear ? 0 : Number(e.key)); return; }
    if      (e.key === 'ArrowRight') this.selected = Math.min(80, i + 1);
    else if (e.key === 'ArrowLeft')  this.selected = Math.max(0,  i - 1);
    else if (e.key === 'ArrowDown')  this.selected = Math.min(80, i + 9);
    else if (e.key === 'ArrowUp')    this.selected = Math.max(0,  i - 9);
    this._paint();
  }

  /** Write a digit (0 = clear) into the selected cell. Shared by keyboard and pad. */
  _setDigit(n) {
    const i = this.selected;
    if (this._ended || i === null || this.given[i] || this.board[i] === n) return;
    this.board[i] = n;
    // Deliberately the SAME cue for right and wrong digits: correctness is only
    // revealed to the GM, so the sound must not leak it to the player.
    n ? Sfx.place() : Sfx.select();
    this._paint();
    this._emit('state', { state: this._snapshot(), op: { i, v: n } });
    if (n && this._solved()) {
      this._emit('win');
      Sfx.solved();
      this._finish(true, 'Sudoku Solved', 'Every digit is in its place', { post: true });
    }
  }

  _solved() { return this.board.every((v, i) => v === this.solution[i]); }

  _snapshot() { return { board: [...this.board] }; }

  /** The end picture: the finished grid, the given digits pale and the ones filled in gold. */
  _resultScene() {
    return `<div class="lpm-scene-sudoku">${this.solution.map((d, i) => {
      const c = i % 9, r = Math.floor(i / 9);
      const cls = [this.given[i] ? 'g' : '', c % 3 === 2 && c < 8 ? 'r3' : '', r % 3 === 2 && r < 8 ? 'b3' : ''].filter(Boolean).join(' ');
      return `<span class="${cls}">${d}</span>`;
    }).join('')}</div>`;
  }

  _applyRemote(data, peer) {
    // Cell-level ops: two players filling different cells at once both land.
    if (data.op && !this.given[data.op.i]) {
      this.board[data.op.i] = data.op.v;
      this._paint();
      this._flashCell(data.op.i);
      if (!this._spectator) Sfx.place();
    }
    if (data.event === 'win') {
      Sfx.solved();
      this._finish(true, 'Sudoku Solved', `Final digit by ${_esc(peer.name)}`);
    }
  }

  _showPeer(peer, data) {
    this.board = peer?.state?.board ? [...peer.state.board] : [...this.given];
    this._paint();
    if (data?.op) this._flashCell(data.op.i);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// SLIDING TILES
// ═════════════════════════════════════════════════════════════════════════════

const _slidingSize = d => d === 'easy' ? 3 : d === 'medium' ? 4 : 5;

function _slidingValidMoves(blankIdx, size) {
  const r = Math.floor(blankIdx / size), c = blankIdx % size;
  const moves = [];
  if (r > 0)        moves.push(blankIdx - size);
  if (r < size - 1) moves.push(blankIdx + size);
  if (c > 0)        moves.push(blankIdx - 1);
  if (c < size - 1) moves.push(blankIdx + 1);
  return moves;
}

function _slidingGenerateTiles(size, difficulty) {
  const n = size * size;
  let tiles = Array.from({ length: n }, (_, i) => i);
  const shuffles = difficulty === 'easy' ? 40 : difficulty === 'medium' ? 80 : 150;
  let blankIdx = n - 1;
  for (let s = 0; s < shuffles; s++) {
    const moves = _slidingValidMoves(blankIdx, size);
    const next  = moves[Math.floor(Math.random() * moves.length)];
    [tiles[blankIdx], tiles[next]] = [tiles[next], tiles[blankIdx]];
    blankIdx = next;
  }
  return tiles;
}

class SlidingPuzzle extends PuzzleBase {
  static KEY  = 'sliding';
  static NAME = 'Sliding Tiles';
  static ICON = 'fa-puzzle-piece';

  constructor(difficulty, opts = {}) {
    super(difficulty, opts);
    this.size  = opts.size ?? _slidingSize(difficulty);
    this.start = opts.tiles ? [...opts.tiles] : _slidingGenerateTiles(this.size, difficulty);
    const init = opts.initialState;
    this.tiles = init?.tiles ? [...init.tiles] : [...this.start];
    this.moves = init?.moves ?? 0;
    // Version + author of the current layout. Shared moves are whole layouts;
    // on a tie the lower user id wins, so simultaneous moves still converge.
    this._v  = init?.v  ?? 0;
    this._by = init?.by ?? '';
  }

  static TITLE = 'Sliding Tiles';
  static WIDTH = 440;

  contentHTML() {
    const hint = this._spectator
      ? (this.shared ? 'Read-only — the party’s board' : 'Read-only — click a name to see their board')
      : (this.shared ? 'One board for everyone — click a tile next to the gap'
                     : 'Click a tile next to the gap to slide it. Restore the picture 1 → ' + (this.size * this.size - 1));
    return `<div class="lpm-sliding-wrap">
      ${this._headerHTML()}
      <div class="lpm-sliding-moves">Moves: <span class="lpm-moves">0</span></div>
      <div class="lpm-sliding-grid" style="--sz:${this.size}"></div>
      <div class="lpm-puzzle-hint">${hint}</div>
    </div>`;
  }

  _afterRender(root) {
    this._grid = root.querySelector('.lpm-sliding-grid');
    if (!this._spectator) {
      this._grid.addEventListener('click', ev => {
        const tile = ev.target.closest('.lpm-tile[data-idx]');
        if (tile) this._move(Number(tile.dataset.idx));
      });
    }
    this._paint();
  }

  _validMoves(blankIdx) { return _slidingValidMoves(blankIdx, this.size); }

  _paint(movedTo = -1) {
    if (!this._grid) return;
    const n      = this.size;
    const blank  = this.tiles.indexOf(0);
    const canMove = !this._spectator && !this._ended ? this._validMoves(blank) : [];
    this._grid.innerHTML = this.tiles.map((val, idx) => {
      if (!val) return `<div class="lpm-tile empty" data-idx="${idx}"></div>`;
      // Slice of the stone picture that belongs to this tile's HOME square.
      const home = val - 1, gr = Math.floor(home / n), gc = home % n;
      const px = n * STONE_ASPECT > 1 ? gc / (n * STONE_ASPECT - 1) * 100 : 0;
      const py = n > 1 ? gr / (n - 1) * 100 : 0;
      const cls = ['lpm-tile'];
      if (idx === home)             cls.push('placed');
      if (canMove.includes(idx))    cls.push('movable');
      if (idx === movedTo)          cls.push('just-moved');
      return `<div class="${cls.join(' ')}" data-idx="${idx}" style="`
           + `background-size:100% 100%,auto ${n * 100}%;`
           + `background-position:0 0,${px.toFixed(2)}% ${py.toFixed(2)}%">`
           + `<span class="lpm-tile-num">${val}</span></div>`;
    }).join('');
    const m = this.root?.querySelector('.lpm-moves');
    if (m) m.textContent = this.moves;
  }

  _move(idx) {
    if (this._ended) return;
    const blank = this.tiles.indexOf(0);
    if (!this._validMoves(blank).includes(idx)) { Sfx.select(); return; }   // not next to the gap
    [this.tiles[blank], this.tiles[idx]] = [this.tiles[idx], this.tiles[blank]];
    this.moves++;
    this._v++;
    this._by = game.user.id;
    Sfx.slide();
    this._paint(blank);
    this._emit('state', { state: this._snapshot() });
    if (this._solved()) {
      this._emit('win');
      Sfx.solved();
      this._finish(true, 'Tiles Restored', `Solved in ${this.moves} moves`, { post: true });
    }
  }

  _solved() { return this.tiles.every((v, i) => v === (i === this.tiles.length - 1 ? 0 : i + 1)); }

  _snapshot() { return { tiles: [...this.tiles], moves: this.moves, v: this._v, by: this._by }; }

  /** The end picture: the stone picture whole again, the missing square back in its place. */
  _resultScene() {
    const n = this.size;
    let cells = '';
    for (let home = 0; home < n * n; home++) {
      const gr = Math.floor(home / n), gc = home % n;
      const px = n * STONE_ASPECT > 1 ? gc / (n * STONE_ASPECT - 1) * 100 : 0, py = n > 1 ? gr / (n - 1) * 100 : 0;
      cells += `<i class="lpm-scene-tile" style="background-size:100% 100%,auto ${n * 100}%;background-position:0 0,${px.toFixed(2)}% ${py.toFixed(2)}%"></i>`;
    }
    return `<div class="lpm-scene-sliding" style="--sz:${n}">${cells}</div>`;
  }

  _adopt(s) {
    const blankBefore = this.tiles.indexOf(0);
    this.tiles = [...s.tiles];
    this.moves = s.moves ?? this.moves;
    this._v    = s.v ?? this._v;
    this._by   = s.by ?? this._by;
    this._paint(this.tiles[blankBefore] ? blankBefore : -1);
  }

  _applyRemote(data, peer) {
    const s = data.state;
    if (s?.tiles && (s.v > this._v || (s.v === this._v && s.by < this._by))) {
      this._adopt(s);
      if (!this._spectator) Sfx.slide();
    }
    if (data.event === 'win') {
      Sfx.solved();
      this._finish(true, 'Tiles Restored', `${this.moves} moves · last tile by ${_esc(peer.name)}`);
    }
  }

  _showPeer(peer) {
    const s = peer?.state;
    if (s?.tiles) this._adopt(s);
    else { this.tiles = [...this.start]; this.moves = 0; this._paint(); }
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// CIPHER
// ═════════════════════════════════════════════════════════════════════════════
//
// An inscription in a fantasy script, one big glyph per letter with a slot
// under it, and the codex that says which glyph is which letter. Type a letter
// under a glyph and it goes under every copy of that glyph. Easy: a word and
// the whole alphabet. Medium: a short phrase, a codex of 14 letters lacking two
// of its glyphs (they glow silver), and a Caesar wheel the scribe turned to a
// number the inscription gives. Hard: a longer phrase, a codex of 12 lacking
// three or four glyphs (not marked), a wheel setting nobody knows, three checks.
// Any difficulty can be a riddle: once read, its answer is the key.

// Fantasy alphabets: glyph → English letter
const FANTASY_ALPHABETS = {
  infernal: {
    name: 'Infernal',
    map: {
      '𐌰':'A','𐌱':'B','𐌲':'C','𐌳':'D','𐌴':'E','𐌵':'F','𐌶':'G','𐌷':'H',
      '𐌸':'I','𐌹':'J','Ϭ':'K','Ϫ':'L','𐌼':'M','𐌽':'N','𐌾':'O','𐍊':'P',
      '𐍀':'Q','𐍁':'R','𐍂':'S','𐍃':'T','𐍄':'U','𐍅':'V','𐍆':'W','𐍇':'X',
      '𐍈':'Y','𐍉':'Z'
    }
  },
  abyssal: {
    name: 'Abyssal',
    map: {
      'ᚨ':'A','ᛒ':'B','ᚳ':'C','ᛰ':'D','ᛖ':'E','ᚠ':'F','ᚷ':'G','ᚺ':'H',
      'ᛁ':'I','ᛃ':'J','ᚲ':'K','ᛚ':'L','ᛗ':'M','ᚾ':'N','ᛟ':'O','ᛈ':'P',
      'ᛢ':'Q','ᚱ':'R','ᛊ':'S','ᛏ':'T','ᚢ':'U','ᛡ':'V','ᚹ':'W','ᛪ':'X',
      'ᛯ':'Y','ᛉ':'Z'
    }
  },
  elvish: {
    name: 'Elvish',
    map: {
      'α':'A','β':'B','γ':'C','δ':'D','ε':'E','ζ':'F','η':'G','θ':'H',
      'ι':'I','κ':'J','λ':'K','μ':'L','ν':'M','ξ':'N','ο':'O','π':'P',
      'ρ':'Q','σ':'R','τ':'S','ϡ':'T','φ':'U','χ':'V','ψ':'W','ω':'X',
      'ϑ':'Y','ϟ':'Z'
    }
  }
};

const CIPHER_WORDS = {
  easy:   ['DOOR', 'LOCK', 'GOLD', 'FIRE', 'WOLF', 'MOON', 'STAR', 'KING', 'DARK', 'IRON'],
  medium: ['OPEN THE GATE', 'SEEK THE TOWER', 'FIRE AND IRON', 'THE KING SLEEPS', 'BEWARE THE DARK',
           'GOLD LIES BELOW', 'BLOOD OPENS DOORS', 'ASH AND BONE'],
  hard:   ['THE DEAD KEEP THEIR WORD', 'ONLY THE WORTHY MAY PASS', 'BENEATH THE SECOND STAIR',
           'THE DRAGON NEVER SLEEPS', 'TRUST NOT THE SILVER DOOR', 'THE KEY LIES WITH THE KING'],
};

/** Old riddles: the inscription asks, the answer opens the way. */
const CIPHER_RIDDLES = [
  { text: 'I SPEAK WITHOUT A MOUTH AND HEAR WITHOUT EARS', answers: ['ECHO'] },
  { text: 'THE MORE YOU TAKE THE MORE YOU LEAVE BEHIND', answers: ['FOOTSTEPS', 'STEPS', 'FOOTPRINTS'] },
  { text: 'I HAVE CITIES BUT NO HOUSES AND RIVERS BUT NO WATER', answers: ['MAP'] },
  { text: 'FEED ME AND I LIVE GIVE ME DRINK AND I DIE', answers: ['FIRE', 'FLAME'] },
  { text: 'WHAT HAS ONE EYE BUT CANNOT SEE', answers: ['NEEDLE'] },
  { text: 'WHAT CAN FILL A ROOM BUT TAKES NO SPACE', answers: ['LIGHT'] },
  { text: 'THE MORE OF ME THERE IS THE LESS YOU SEE', answers: ['DARKNESS', 'DARK'] },
  { text: 'WHAT BREAKS WHEN YOU SAY ITS NAME', answers: ['SILENCE'] },
];

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** A letter moved n places along the alphabet (wrapping). */
const shiftLetter = (ch, n) => ABC[(((ABC.indexOf(ch) + n) % 26) + 26) % 26];
/** A riddle as a sentence: "What has one eye but cannot see?" / "I speak without a mouth…. What am I?" */
const riddleLine = text => {
  const s = text.charAt(0) + text.slice(1).toLowerCase().replace(/\bi\b/g, 'I');
  return /^(WHAT|WHO|WHERE|WHEN)\b/.test(text) ? `${s}?` : `${s}. What am I?`;
};
/** What the scripts can write: capitals A–Z, words parted by single spaces ("don't" is one word, "half-elf" two). */
const plainText = s => String(s ?? '').normalize('NFD').replace(/\p{M}|['’‘`]/gu, '').toUpperCase().replace(/[^A-Z]+/g, ' ').trim();
/** An answer as typed: the same, with no "a" / "the" in front. */
const normAnswer = s => plainText(s).replace(/^(A|AN|THE) /, '');

/**
 * Per difficulty: how many of the text's letters the codex leaves out, how many
 * letters it lists (null: all 26), whether the missing glyphs glow, whether the
 * wheel was turned (and whether the inscription says how far), how many checks.
 */
const CIPHER_RULES = {
  easy:   { hide: () => 0, codex: null, mark: true, wheel: null, checks: Infinity },
  medium: { hide: () => 2, codex: 14, mark: true, wheel: 'told', checks: Infinity },
  hard:   { hide: n => Math.min(4, Math.ceil(n / 4) + 1), codex: 12, mark: false, wheel: 'lost', checks: 3 },
};

function _makeCipher(difficulty, { lang, customWord, riddle = false, riddleAnswer } = {}) {
  const rules = CIPHER_RULES[difficulty] ?? CIPHER_RULES.easy;
  const pick  = list => list.splice(Math.floor(Math.random() * list.length), 1)[0];
  const clean = plainText(customWord);
  let answer, answers = null;
  if (riddle) {
    const own = String(riddleAnswer ?? '').split(/[\/,;|]/).map(normAnswer).filter(Boolean);
    const r = clean && own.length ? { text: clean, answers: own } : CIPHER_RIDDLES[Math.floor(Math.random() * CIPHER_RIDDLES.length)];
    answer = r.text; answers = r.answers;
  } else {
    const pool = CIPHER_WORDS[difficulty] ?? CIPHER_WORDS.easy;
    answer = clean || pool[Math.floor(Math.random() * pool.length)];
  }
  const known  = [...new Set(answer.replace(/ /g, ''))];
  const hidden = [];
  for (let n = Math.min(rules.hide(known.length), known.length - 2); n > 0; n--) hidden.push(pick(known));
  // A partial codex: the text's other letters, padded with letters it does not use.
  let codex = null;
  if (rules.codex) {
    const others = [...ABC].filter(l => !answer.includes(l));
    while (known.length < rules.codex && others.length) known.push(pick(others));
    codex = known.sort();
  }
  return {
    lang: FANTASY_ALPHABETS[lang] ? lang : Object.keys(FANTASY_ALPHABETS)[0],
    answer, hidden, codex, riddle: answers,
    shift: rules.wheel ? 3 + Math.floor(Math.random() * 20) : 0,
  };
}

class CipherPuzzle extends PuzzleBase {
  static KEY  = 'cipher';
  static NAME = 'Cipher';
  static ICON = 'fa-scroll';
  static TITLE = 'Cipher';
  static WIDTH = 580;

  constructor(difficulty, opts = {}) {
    super(difficulty, opts);
    const c = opts.answer ? opts : _makeCipher(difficulty, opts);
    this.rules    = CIPHER_RULES[difficulty] ?? CIPHER_RULES.easy;
    this.answer   = c.answer;
    this.shift    = Number(c.shift) || 0;                    // how far the scribe turned the wheel
    this.hidden   = new Set(c.hidden ?? []);
    this.codex    = c.codex ? new Set(c.codex) : null;      // the plain letters the codex lists (null: all)
    this.riddle   = c.riddle ?? null;                       // accepted answers, when the text is a riddle
    this.langData = FANTASY_ALPHABETS[c.lang] ?? Object.values(FANTASY_ALPHABETS)[0];
    this.engToFan = {};
    for (const [fan, eng] of Object.entries(this.langData.map)) this.engToFan[eng] ??= fan;
    this.wheel    = 0;                                      // where the reader's wheel stands
    this.checksLeft = this.rules.checks;
    this.stage    = 'decode';                               // decode → riddle (when there is one)
    this._guesses = new Map();                              // userId → { typing, last }
    // Joining a shared cipher already under way: the checks spent so far, and the riddle if it is read.
    const st = opts.initialState;
    if (Number.isFinite(st?.checksLeft)) this.checksLeft = st.checksLeft;
    this._readOnJoin = st?.stage === 'riddle' && !!this.riddle;
  }

  _snapshot() { return { checksLeft: Number.isFinite(this.checksLeft) ? this.checksLeft : null, stage: this.stage }; }

  /** The end picture: the inscription with what it says under every glyph (gone silver when it held). */
  _resultScene() {
    return `<div class="lpm-scene-cipher">${this.answer.split(' ').map(w => `<span class="w">${[...w].map(ch =>
      `<span class="c"><i>${_esc(this._glyph(ch))}</i><b>${ch}</b></span>`).join('')}</span>`).join('')}</div>`;
  }

  /** The glyph a plain letter is written with: moved along by the wheel, then put in the script. */
  _glyph(ch) { return this.engToFan[shiftLetter(ch, this.shift)] ?? ch; }

  /** The inscription: words of glyph tiles, each with a slot (filled in for the GM watching). */
  _inscriptionHTML({ slots = true, reveal = false } = {}) {
    let i = 0;
    const letters = this.answer.replace(/ /g, '').length;
    const words = this.answer.split(' ').map(word => `<span class="lpm-ins-word">${[...word].map(ch => {
      const g = this._glyph(ch), at = i++;
      const unknown = this.hidden.has(ch) && (this.rules.mark || reveal) ? ' is-unknown' : '';
      const slot = !slots ? ''
        : reveal ? `<span class="lpm-ins-slot is-answer">${ch}</span>`
        : `<input class="lpm-ins-slot" data-i="${at}" data-g="${g}" maxlength="2" autocomplete="off" spellcheck="false" aria-label="Letter ${at + 1}">`;
      return `<span class="lpm-ins-tile${unknown}" data-g="${g}"><span class="lpm-ins-glyph">${g}</span>${slot}</span>`;
    }).join('')}</span>`);
    return `<div class="lpm-inscription${letters > 16 ? ' is-long' : ''}">${words.join('')}</div>`;
  }

  /** The codex: its glyphs over the letters they stand for, read through a wheel set to `wheel`. */
  _codexHTML(wheel = this.wheel) {
    const entries = Object.entries(this.langData.map).filter(([, c]) => {
      const plain = shiftLetter(c, -this.shift);
      return !this.hidden.has(plain) && (!this.codex || this.codex.has(plain));
    });
    return `<div class="lpm-codex">${entries.map(([g, c]) => `<div class="lpm-codex-entry" data-g="${g}" data-c="${c}">`
      + `<span class="lpm-codex-glyph">${g}</span><span class="lpm-codex-letter">${shiftLetter(c, -wheel)}</span></div>`).join('')}</div>`;
  }

  /** Watching: the setting is known to the GM, and to everyone where the inscription tells it. */
  _wheelKnown() { return game.user.isGM || this.rules.wheel === 'told'; }

  /** The wheel under the codex: turn it and every letter in the codex moves along. Watching, it only says how it stands. */
  _wheelHTML() {
    if (!this.rules.wheel) return '';
    if (this._spectator) return `<div class="lpm-wheel">
        <span class="lpm-wheel-label">Wheel</span>
        ${this._wheelKnown() ? `<span class="lpm-wheel-val">${this.shift}</span>` : ''}
        <span class="lpm-wheel-say">${this._wheelKnown() ? `The scribe turned the wheel to <b>${this.shift}</b>.`
          : 'Nobody knows where the scribe set the wheel, so these letters are off by some steps.'}</span>
      </div>`;
    const say = this.rules.wheel === 'told' ? `The scribe turned the wheel to <b>${this.shift}</b> — turn yours to match.`
      : 'Nobody knows where the scribe set the wheel. Turn it until the words make sense.';
    return `<div class="lpm-wheel">
        <span class="lpm-wheel-label">Wheel</span>
        <button type="button" class="lpm-wheel-btn" data-d="-1" aria-label="Turn back"><i class="fa-solid fa-rotate-left"></i></button>
        <span class="lpm-wheel-val">${this.wheel}</span>
        <button type="button" class="lpm-wheel-btn" data-d="1" aria-label="Turn on"><i class="fa-solid fa-rotate-right"></i></button>
        <span class="lpm-wheel-say">${say}</span>
      </div>`;
  }

  /** Checks left, as pins (hard only). */
  _checksHTML() {
    if (!Number.isFinite(this.rules.checks)) return '';
    return `<span class="lpm-cipher-checks" title="Wrong checks before the cipher holds"><span>Checks</span>${
      Array.from({ length: this.rules.checks }, (_, i) => `<i class="lpm-pip${i < this.checksLeft ? '' : ' used'}"></i>`).join('')}</span>`;
  }

  contentHTML() {
    const lang = _esc(this.langData.name);
    const missing = this.hidden.size;
    const note = !missing ? ''
      : this.rules.mark
        ? `<p class="lpm-cipher-note"><i class="fa-solid fa-circle-question"></i> The codex lacks ${missing === 1 ? 'the glyph' : `the ${missing} glyphs`} shown in silver — work ${missing === 1 ? 'it' : 'them'} out from the words.</p>`
        : `<p class="lpm-cipher-note"><i class="fa-solid fa-circle-question"></i> Some glyphs are not in the codex — work them out from the words.</p>`;
    const codex = () => `<section class="lpm-cipher-panel">
        <div class="lpm-cipher-label">Codex <span>${lang} → English</span></div>
        ${this._codexHTML(this._spectator && this._wheelKnown() ? this.shift : this.wheel)}
        ${this._wheelHTML()}
        ${note}
      </section>`;
    const live = label => `<section class="lpm-cipher-panel">
        <div class="lpm-cipher-label">${label}</div>
        <div class="lpm-cipher-live"><div class="lpm-cipher-row lpm-dim">${this._spectator ? 'Waiting for the first letter…' : 'Nobody else is typing yet'}</div></div>
      </section>`;
    const riddleTag = this.riddle ? '<em class="lpm-cipher-tag"><i class="fa-solid fa-feather"></i> a riddle</em>' : '';

    if (this._spectator) {
      // Players may watch too ("Others can watch"): the answer stays with the GM.
      const gm = game.user.isGM;
      return `<div class="lpm-cipher">
        ${this._headerHTML()}
        <section class="lpm-cipher-panel">
          <div class="lpm-cipher-label">Inscription <span>${lang}</span>${riddleTag}${gm ? '<em><i class="fa-solid fa-eye"></i> answer shown to the GM only</em>' : ''}</div>
          ${this._inscriptionHTML({ slots: gm, reveal: true })}
          ${gm && this.riddle ? `<p class="lpm-cipher-note">The riddle's answer: <b>${_esc(this.riddle.join(' / '))}</b></p>` : ''}
        </section>
        ${codex()}
        ${live(this.shared ? 'The party is typing' : 'Players are typing')}
      </div>`;
    }

    return `<div class="lpm-cipher">
      ${this._headerHTML()}
      <section class="lpm-cipher-panel lpm-cipher-main">
        <div class="lpm-cipher-label">Inscription <span>${lang}</span>${riddleTag}</div>
        ${this._inscriptionHTML()}
        <div class="lpm-cipher-actions">
          <span class="lpm-cipher-feedback"></span>
          ${this._checksHTML()}
          <button type="button" class="lpm-cipher-check"><i class="fa-solid fa-check"></i> Check</button>
        </div>
      </section>
      ${codex()}
      ${this.shared ? live('Your party') : ''}
      <p class="lpm-puzzle-hint">Type a letter under each glyph — the same glyph is always the same letter. Click a codex entry to write its letter.${this.riddle ? ' Then answer the riddle.' : ''}</p>
    </div>`;
  }

  _afterRender(root) {
    // Pointing at a glyph lights its codex entry and its twins in the inscription, and the other way round.
    const light = g => root.querySelectorAll('[data-g]').forEach(el => el.classList.toggle('is-lit', g !== null && el.dataset.g === g));
    root.querySelectorAll('.lpm-ins-tile, .lpm-codex-entry').forEach(el => {
      el.addEventListener('pointerenter', () => light(el.dataset.g));
      el.addEventListener('pointerleave', () => light(null));
    });
    if (this._spectator) return;

    const slots = [...root.querySelectorAll('input.lpm-ins-slot')];
    this._slots = slots;
    let current = slots[0];
    const focus = s => { if (s) { current = s; s.focus(); s.select(); } };
    const next = from => slots.slice(slots.indexOf(from) + 1).find(s => !s.value) ?? slots.find(s => !s.value) ?? from;
    /** Write a letter under glyph g everywhere, then go on to the next empty slot. */
    const write = (from, letter) => {
      if (this.stage !== 'decode') return;
      for (const s of slots) if (s.dataset.g === from.dataset.g) { s.value = letter; s.classList.remove('is-wrong'); }
      if (letter) Sfx.key();
      this._emit('state', { state: { typing: this._guess() } });
      if (!letter) return;
      if (slots.every(s => s.value)) {
        // Where checks are counted, a full inscription waits for Check: fixing two letters must not cost two tries.
        if (Number.isFinite(this.checksLeft)) {
          const fb = root.querySelector('.lpm-cipher-feedback');
          if (fb) fb.textContent = 'Every glyph is filled — Check when you are sure.';
          return;
        }
        this._check();
        return;
      }
      focus(next(from));
    };

    for (const s of slots) {
      s.addEventListener('focus', () => { current = s; s.select(); });
      s.addEventListener('input', () => {
        const letter = (s.value.toUpperCase().match(/[A-Z]/g) ?? []).pop() ?? '';
        write(s, letter);
      });
    }
    // The codex as a keyboard: click an entry to write its letter (as the wheel reads it) where you are.
    root.querySelectorAll('.lpm-codex-entry').forEach(el => el.addEventListener('click', () => {
      if (current) write(current, shiftLetter(el.dataset.c, -this.wheel));
    }));
    // The wheel: every letter of the codex moves along with it.
    root.querySelectorAll('.lpm-wheel-btn').forEach(b => b.addEventListener('click', () => {
      this.wheel = (this.wheel + Number(b.dataset.d) + 26) % 26;
      root.querySelector('.lpm-wheel-val').textContent = this.wheel;
      root.querySelectorAll('.lpm-codex-entry').forEach(el => { el.querySelector('.lpm-codex-letter').textContent = shiftLetter(el.dataset.c, -this.wheel); });
      Sfx.key();
    }));
    root.querySelector('.lpm-cipher-check').addEventListener('click', () => this._check());

    // Keys typed in a slot must not reach core's hotkeys (WASD would pan the canvas); arrows,
    // Backspace and Enter are handled here, letters reach the slot as input.
    const capture = e => {
      const s = document.activeElement;
      const riddle = s?.classList?.contains('lpm-riddle-input');
      if (!slots.includes(s) && !riddle) return;
      e.stopImmediatePropagation();
      if (e.type !== 'keydown') return;
      if (riddle) { if (e.key === 'Enter') { e.preventDefault(); this._answer(); } return; }
      const i = slots.indexOf(s);
      if (e.key === 'Enter') { e.preventDefault(); this._check(); }
      else if (e.key === 'ArrowLeft')  { e.preventDefault(); focus(slots[Math.max(0, i - 1)]); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); focus(slots[Math.min(slots.length - 1, i + 1)]); }
      else if (e.key === 'Backspace' && !s.value) { e.preventDefault(); const p = slots[Math.max(0, i - 1)]; focus(p); write(p, ''); }
      else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); write(s, ''); }
    };
    for (const ev of ['keydown', 'keyup', 'keypress']) window.addEventListener(ev, capture, true);
    this._capture = capture;
    if (this._readOnJoin) { this._readOnJoin = false; this._toRiddle(); return; }
    this._later(() => focus(slots[0]), 200);
  }

  _teardown() {
    if (!this._capture) return;
    for (const ev of ['keydown', 'keyup', 'keypress']) window.removeEventListener(ev, this._capture, true);
    this._capture = null;
  }

  /** What is written so far: letters, '·' for an empty slot, spaces between words. */
  _guess() {
    let i = 0;
    return this.answer.split(' ').map(w => [...w].map(() => this._slots?.[i++]?.value || '·').join('')).join(' ');
  }

  _paintChecks() {
    const pins = this.root?.querySelectorAll('.lpm-cipher-checks .lpm-pip') ?? [];
    pins.forEach((p, i) => p.classList.toggle('used', i >= this.checksLeft));
  }

  /** A wrong check (or riddle answer) spends one where checks are counted; out of them, the cipher holds. */
  _spendCheck() {
    if (!Number.isFinite(this.checksLeft)) return false;
    this.checksLeft--;
    this._paintChecks();
    if (this.checksLeft > 0) return false;
    this._emit('fail');
    Sfx.fail();
    this._finish(false, 'The Cipher Holds', `It read <b>${_esc(this.answer)}</b>`);
    return true;
  }

  _check() {
    if (this._ended || !this._slots || this.stage !== 'decode') return;
    const guess = this._guess();
    const fb = this.root?.querySelector('.lpm-cipher-feedback');
    if (guess.includes('·')) { if (fb) fb.textContent = 'Fill in every glyph first.'; return; }
    if (guess === this.answer) {
      if (this.riddle) { this._emit('decoded', { state: { typing: guess } }); this._toRiddle(); return; }
      this._emit('win', { state: { typing: guess } });
      Sfx.solved();
      this._finish(true, 'Cipher Solved', `The words were <b>${_esc(this.answer)}</b>`, { post: true });
      return;
    }
    // Wrong: mark the letters that are not right, so the next try can build on the rest.
    const want = this.answer.replace(/ /g, '');
    let wrong = 0;
    this._slots.forEach((s, i) => { const bad = s.value !== want[i]; s.classList.toggle('is-wrong', bad); if (bad) wrong++; });
    this._emit('attempt', { guess });
    if (this._spendCheck()) return;
    Sfx.fail();
    if (fb) fb.textContent = `${wrong} ${wrong === 1 ? 'letter is' : 'letters are'} not right yet.`;
    const box = this.root?.querySelector('.lpm-inscription');
    if (box) { box.classList.remove('lpm-shake'); void box.offsetWidth; box.classList.add('lpm-shake'); }
  }

  /** The inscription is read: it turns out to be a riddle, and its answer is the key. */
  _toRiddle() {
    if (this.stage === 'riddle' || this._ended) return;
    this.stage = 'riddle';
    Sfx.solved();
    const main = this.root?.querySelector('.lpm-cipher-main');
    if (!main) return;
    main.querySelectorAll('input.lpm-ins-slot').forEach((s, i) => { s.value = this.answer.replace(/ /g, '')[i]; s.disabled = true; s.classList.add('is-read'); });
    main.querySelector('.lpm-cipher-actions')?.remove();
    main.insertAdjacentHTML('beforeend', `<div class="lpm-riddle">
        <div class="lpm-riddle-text">“${_esc(riddleLine(this.answer))}”</div>
        <div class="lpm-riddle-row">
          <input type="text" class="lpm-riddle-input" placeholder="The answer…" autocomplete="off" spellcheck="false">
          ${this._checksHTML()}
          <button type="button" class="lpm-cipher-check lpm-riddle-check"><i class="fa-solid fa-key"></i> Answer</button>
        </div>
        <div class="lpm-cipher-feedback lpm-riddle-feedback"></div>
      </div>`);
    const input = main.querySelector('.lpm-riddle-input');
    main.querySelector('.lpm-riddle-check').addEventListener('click', () => this._answer());
    input.addEventListener('input', () => this._emit('state', { state: { typing: `? ${normAnswer(input.value)}` } }));
    this._later(() => input.focus(), 100);
    this._fit();
  }

  _answer() {
    if (this._ended || this.stage !== 'riddle') return;
    const input = this.root?.querySelector('.lpm-riddle-input');
    const said = normAnswer(input?.value);
    if (!said) return;
    if (this.riddle.some(a => normAnswer(a) === said)) {
      this._emit('win', { state: { typing: `? ${said}` } });
      Sfx.solved();
      this._finish(true, 'Riddle Answered', `“${_esc(riddleLine(this.answer))}” — <b>${_esc(said)}</b>`, { post: true });
      return;
    }
    this._emit('attempt', { guess: `? ${said}` });
    if (this._spendCheck()) return;
    Sfx.fail();
    const fb = this.root?.querySelector('.lpm-riddle-feedback');
    if (fb) fb.textContent = `“${said.toLowerCase()}” is not the answer.`;
    input?.classList.remove('lpm-shake'); void input?.offsetWidth; input?.classList.add('lpm-shake');
  }

  _onPeerUpdate(peer, data) {
    const g = this._guesses.get(data.from) ?? { typing: '', last: '' };
    if (data.state?.typing !== undefined) g.typing = data.state.typing;
    if (data.event === 'attempt') g.last = data.guess;
    this._guesses.set(data.from, g);
    this._renderLive();
  }

  _renderLive() {
    const box = this.root?.querySelector('.lpm-cipher-live');
    if (!box) return;
    const rows = [...this._guesses].filter(([id]) => this._spectator || id !== game.user.id).map(([id, g]) => {
      const p = this._peers.get(id);
      const st = p?.status === 'solved' ? ' is-solved' : p?.status === 'left' ? ' is-left' : '';
      const last = g.last ? `<span class="lpm-cipher-last" title="Last wrong try"><i class="fa-solid fa-xmark"></i> ${_esc(g.last)}</span>` : '';
      return `<div class="lpm-cipher-row${st}"><span class="lpm-cipher-who">${_esc(p?.name ?? '?')}</span>`
           + `<span class="lpm-cipher-typing">${_esc(g.typing) || '…'}</span>${last}</div>`;
    });
    if (rows.length) box.innerHTML = rows.join('');
    this._fit();
  }

  _applyRemote(data, peer) {
    // One puzzle, one purse of checks: a teammate's wrong try spends one here too. The last one gone ends it
    // on every client by itself: with two wrong tries at once, neither player sees their own as the last.
    if (data.event === 'attempt' && Number.isFinite(this.checksLeft)) {
      this.checksLeft--;
      this._paintChecks();
      if (this.checksLeft <= 0) { Sfx.fail(); this._finish(false, 'The Cipher Holds', `It read <b>${_esc(this.answer)}</b>`); return; }
    }
    if (data.event === 'decoded') this._toRiddle();
    if (data.event === 'win') {
      Sfx.solved();
      this._finish(true, this.riddle ? 'Riddle Answered' : 'Cipher Solved', `<b>${_esc(this.answer)}</b> — cracked by ${_esc(peer.name)}`);
    }
    if (data.event === 'fail') this._finish(false, 'The Cipher Holds', `It read <b>${_esc(this.answer)}</b>`);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// RUNE SEQUENCE (Simon)
// ═════════════════════════════════════════════════════════════════════════════

const SIMON_COLORS = [
  // the module's two metals, crosswise: gold top-left and bottom-right, silver the other two
  { id: 0, hex: '#f0c75e', dark: '#140f05', border: '#6b5420', label: 'Algiz'  },  // gold
  { id: 1, hex: '#d5dbe4', dark: '#0e1013', border: '#50565f', label: 'Tiwaz'  },  // silver
  { id: 2, hex: '#d5dbe4', dark: '#0e1013', border: '#50565f', label: 'Ansuz'  },  // silver
  { id: 3, hex: '#f0c75e', dark: '#140f05', border: '#6b5420', label: 'Othala' },  // gold
];

// Elder Futhark rune paths — coords in 0-1 space (wide, bold shapes)
const RUNES = [
  // Algiz (ᛉ) — protection: a tall stave with two branches raised
  [ [0.50,0.08, 0.50,0.92],
    [0.50,0.54, 0.16,0.14],
    [0.50,0.54, 0.84,0.14] ],
  // Tiwaz (ᛏ) — victory: a spear, its point up
  [ [0.50,0.08, 0.50,0.92],
    [0.50,0.08, 0.18,0.42],
    [0.50,0.08, 0.82,0.42] ],
  // Ansuz (ᚨ) — the word: a stave with two arms falling to the right
  [ [0.50,0.08, 0.50,0.92],
    [0.50,0.26, 0.82,0.50],
    [0.50,0.50, 0.82,0.74] ],
  // Othala (ᛟ) — heritage: wide diamond + two splayed legs
  [ [0.50,0.10, 0.82,0.46],
    [0.82,0.46, 0.50,0.80],
    [0.50,0.80, 0.18,0.46],
    [0.18,0.46, 0.50,0.10],
    [0.18,0.46, 0.10,0.92],
    [0.82,0.46, 0.90,0.92] ],
];

const _simonLength   = d => d === 'easy' ? 4 : d === 'medium' ? 6 : 9;
const _simonSequence = d => Array.from({ length: _simonLength(d) }, () => Math.floor(Math.random() * 4));

class SimonPuzzle extends PuzzleBase {
  static KEY  = 'simon';
  static NAME = 'Rune Sequence';
  static ICON = 'fa-wand-sparkles';

  constructor(difficulty, opts = {}) {
    super(difficulty, opts);
    this.sequence = opts.sequence ? [...opts.sequence] : _simonSequence(difficulty);
    this.step     = 0;
    this.phase    = 'ready';     // ready → watch → input → done
    this._playback = [];
  }

  static TITLE = 'Rune Sequence';

  // Joining a shared ritual only makes sense before it starts.
  _canJoin() { return super._canJoin() && (!this.shared || this.phase === 'ready'); }

  contentHTML() {
    const grid = SIMON_COLORS.map(c => `
      <div class="lpm-simon-btn" data-id="${c.id}" style="background:${c.dark};border-color:${c.border}">
        <canvas class="lpm-rune-canvas" data-id="${c.id}" width="120" height="110"
                style="display:block;pointer-events:none;"></canvas>
        <span class="lpm-rune-label">${c.label}</span>
      </div>`).join('');

    const status = this._spectator ? '<i class="fa-solid fa-eye"></i> Waiting for the player…' : '<i class="fa-solid fa-wand-sparkles"></i> Ready to begin?';
    const hint = this._spectator
      ? (this.shared ? 'Read-only — the party’s runes in real time' : 'Read-only — click a name to follow that player')
      : (this.shared ? 'One ritual for the party — anyone may press the next rune'
                     : 'Memorize the sequence → repeat the runes in the same order');
    return `<div class="lpm-simon-wrap">
      ${this._headerHTML()}
      <div class="lpm-simon-status">${status}</div>
      <div class="lpm-simon-progress"></div>
      <div class="lpm-simon-grid${this._spectator ? ' is-readonly' : ''}">${grid}</div>
      ${this._spectator ? '' : `<button type="button" class="lpm-simon-ready-btn">ᚱ&nbsp;&nbsp;${this.shared ? 'Begin the ritual' : 'Ready — begin!'}&nbsp;&nbsp;ᚱ</button>`}
      <div class="lpm-puzzle-hint">${hint}</div>
    </div>`;
  }

  _afterRender(root) {
    requestAnimationFrame(() => this._drawAllRunes());
    this._updateProgress();
    if (this._spectator) return;

    root.querySelectorAll('.lpm-simon-btn').forEach(btn => btn.addEventListener('click', ev => {
      if (this.phase !== 'input' || this._ended) return;
      const id = Number(ev.currentTarget.dataset.id);
      this._flash(id, 220);
      this._press(id, true);
    }));
    root.querySelector('.lpm-simon-ready-btn')?.addEventListener('click', () => {
      Sfx.unlock();   // create the AudioContext inside a user gesture
      if (this.phase !== 'ready') return;
      this._emit('ready', { state: { step: 0, phase: 'watch' } });
      this._startSequence();
    });
  }

  _startSequence(by = null) {
    this.phase = 'watch';
    this.step  = 0;
    this.root?.querySelectorAll('.lpm-simon-ready-btn, .lpm-join').forEach(el => el.remove());
    this._setStatus(by ? `<i class="fa-solid fa-eye"></i> ${_esc(by)} began the ritual — memorize the sequence…` : '<i class="fa-solid fa-eye"></i> Memorize the sequence…');
    this._updateProgress();

    let delay = 500;
    this._playback = this.sequence.map(id => {
      const t = this._later(() => this._flash(id, 550, { emit: !this.shared }), delay);
      delay += 850;
      return t;
    });
    this._playback.push(this._later(() => this._toInput(), delay + 300));
  }

  _toInput() {
    if (this.phase !== 'watch') return;
    this.phase = 'input';
    this._setStatus(this._spectator ? '<i class="fa-solid fa-hand-pointer"></i> Repeating the runes…'
      : this.shared ? '<i class="fa-solid fa-hand-pointer"></i> Your party’s turn — repeat the runes!' : '<i class="fa-solid fa-hand-pointer"></i> Your turn — repeat the sequence.');
  }

  /** A rune pressed — locally (`local`) or by a teammate in shared mode. */
  _press(id, local, by = null) {
    if (this._ended || this.phase === 'done') return;
    if (local) {
      this._emit(this.shared ? 'press' : 'flash', { colorId: id, duration: 220, step: this.step });
    }

    if (id !== this.sequence[this.step]) {
      this.phase = 'done';
      Sfx.fail();
      if (local) this._emit('fail', { state: { step: this.step, phase: 'done' } });
      this._setStatus(local ? '<i class="fa-solid fa-xmark"></i> Wrong rune — the sequence is broken.' : `<i class="fa-solid fa-xmark"></i> ${_esc(by)} pressed the wrong rune.`);
      this._later(() => this._finish(false, 'Sequence Broken',
        local ? 'A wrong rune breaks the ritual' : `${_esc(by)} pressed the wrong rune`), 900);
      return;
    }

    this.step++;
    this._updateProgress();
    if (local && !this.shared) this._emit('progress', { state: { step: this.step, phase: 'input' } });

    if (this.step === this.sequence.length) {
      this.phase = 'done';
      this._later(() => Sfx.simonWin(), 260);   // let the last rune tone ring first
      this._setStatus('<i class="fa-solid fa-wand-sparkles"></i> The runes respond!');
      if (local) { this._emit('win', { state: { step: this.step, phase: 'done' } }); this._postSuccess(); }
      this._later(() => this._finish(true, 'Sequence Recreated', 'The runes answer'), 700);
    }
  }

  _applyRemote(data, peer) {
    switch (data.event) {
      case 'ready':
        if (this.phase === 'ready') this._startSequence(peer.name);
        break;
      case 'press':
        // Only a press made on the step we are on counts; a late duplicate from
        // a simultaneous press is dropped (a wrong one still fails via 'fail').
        if (data.step !== this.step || this.phase === 'done') break;
        if (this.phase === 'watch') {           // their playback ended a bit before ours
          this._playback.forEach(clearTimeout);
          this.phase = 'input';
        }
        this._flash(data.colorId, data.duration ?? 220, { emit: false, quiet: this._joined });
        this._press(data.colorId, false, peer.name);
        break;
      case 'fail':
        if (this._ended || this.phase === 'done') break;
        this.phase = 'done';
        Sfx.fail();
        this._finish(false, 'Sequence Broken', `${_esc(peer.name)} pressed the wrong rune`);
        break;
      case 'win':
        if (this._ended || this.phase === 'done') break;
        this.phase = 'done';
        Sfx.simonWin();
        this._finish(true, 'Sequence Recreated', 'The runes answer');
        break;
    }
  }

  _showPeer(peer, data) {
    const name = _esc(peer?.name ?? 'The player');
    if (!data) {                                 // switched to another player
      this.step = peer?.state?.step ?? 0;
      this._updateProgress();
      const st = peer?.status;
      this._setStatus(st === 'solved' ? `<i class="fa-solid fa-check"></i> ${name} recreated the sequence`
        : st === 'failed' ? `<i class="fa-solid fa-xmark"></i> ${name} broke the sequence`
        : st === 'waiting' ? `<i class="fa-solid fa-eye"></i> ${name} has not started yet` : `<i class="fa-solid fa-eye"></i> Following ${name}`);
      return;
    }
    switch (data.event) {
      case 'ready':    this.step = 0; this._updateProgress(); this._setStatus(`<i class="fa-solid fa-eye"></i> ${name} is memorizing the sequence…`); break;
      case 'flash':    this._flash(data.colorId, data.duration, { emit: false }); break;
      case 'progress': this.step = data.state?.step ?? this.step; this._updateProgress();
                       this._setStatus(`<i class="fa-solid fa-hand-pointer"></i> ${name}: ${this.step} / ${this.sequence.length}`); break;
      case 'fail':     this._setStatus(`<i class="fa-solid fa-xmark"></i> ${name} broke the sequence`); Sfx.fail(); break;
      case 'win':      this.step = this.sequence.length; this._updateProgress();
                       this._setStatus(`<i class="fa-solid fa-check"></i> ${name} recreated the sequence`); Sfx.simonWin(); break;
      case 'leave':    this._setStatus(`⏏ ${name} closed the puzzle`); break;
    }
  }

  _flash(colorId, duration, { emit = true, quiet = false } = {}) {
    const btn = this.root?.querySelector(`.lpm-simon-btn[data-id="${colorId}"]`);
    if (!btn) return;
    // Each rune has its own pitch — that is what makes the sequence memorable.
    if (!quiet) Sfx.simonRune(colorId, Math.min(0.5, (duration ?? 300) / 1000));
    const c = SIMON_COLORS[colorId];
    btn.classList.add('lit');
    btn.style.borderColor = c.hex;
    btn.style.boxShadow   = `0 0 32px 10px ${c.hex}77, inset 0 0 18px ${c.hex}33`;
    this._flashRune(colorId, true);
    this._later(() => {
      btn.classList.remove('lit');
      btn.style.borderColor = c.border;
      btn.style.boxShadow   = '';
      this._flashRune(colorId, false);
    }, duration);
    // Individual mode: mirror this player's flashes to the GM.
    if (emit && !this._spectator && this.phase === 'watch') {
      this._emit('flash', { colorId, duration });
    }
  }

  _flashRune(colorId, lit) {
    const c = this.root?.querySelector(`.lpm-rune-canvas[data-id="${colorId}"]`);
    if (c) this._drawRune(c, colorId, lit);
  }

  _drawAllRunes() {
    this.root?.querySelectorAll('.lpm-rune-canvas').forEach(c => this._drawRune(c, Number(c.dataset.id), false));
  }

  _drawRune(canvas, id, lit) {
    const w = canvas.offsetWidth  || 120;
    const h = canvas.offsetHeight || 110;
    canvas.width  = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    const segments = RUNES[id];
    const c        = SIMON_COLORS[id];

    ctx.save();
    ctx.lineCap  = 'round';
    ctx.lineJoin = 'round';

    const drawSegs = () => {
      for (const seg of segments) {
        ctx.beginPath();
        for (let j = 0; j < seg.length; j += 2)
          j === 0 ? ctx.moveTo(seg[j]*w, seg[j+1]*h) : ctx.lineTo(seg[j]*w, seg[j+1]*h);
        ctx.stroke();
      }
    };

    if (lit) {
      // Outer coloured glow pass
      ctx.shadowBlur  = 32;
      ctx.shadowColor = c.hex;
      ctx.lineWidth   = 9;
      ctx.strokeStyle = c.hex + '88';
      drawSegs();
      // Bright white core
      ctx.shadowBlur  = 20;
      ctx.shadowColor = c.hex;
      ctx.lineWidth   = 6;
      ctx.strokeStyle = '#ffffff';
      drawSegs();
      // Colour tint on top
      ctx.shadowBlur  = 0;
      ctx.lineWidth   = 3;
      ctx.strokeStyle = c.hex;
      drawSegs();
    } else {
      // Dim base — clearly visible but not lit
      ctx.shadowBlur  = 10;
      ctx.shadowColor = c.hex + '99';
      ctx.lineWidth   = 4.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      drawSegs();
      // Subtle colour tint
      ctx.shadowBlur  = 0;
      ctx.lineWidth   = 2;
      ctx.strokeStyle = c.hex + 'aa';
      drawSegs();
    }

    // Junction dots
    ctx.shadowBlur = lit ? 10 : 4;
    ctx.shadowColor = c.hex;
    ctx.fillStyle   = lit ? '#ffffff' : 'rgba(255,255,255,0.7)';
    for (const seg of segments) {
      ctx.beginPath();
      ctx.arc(seg[0]*w, seg[1]*h, lit ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /** The end picture: the sequence, the runes played lit; on a failure the one missed, ringed in silver. */
  _resultScene(ok) {
    const upto = ok ? this.sequence.length : this.step;
    return `<div class="lpm-scene-simon">${this.sequence.map((id, i) => {
      const k = i < upto ? 'lit' : i === upto && !ok ? 'missed' : 'dim';
      return `<canvas class="is-${k}" data-id="${id}" data-k="${k}" width="38" height="36"></canvas>`;
    }).join('')}</div>`;
  }

  _afterResult(root) {
    root.querySelectorAll('.lpm-scene-simon canvas').forEach(c => {
      const ctx = c.getContext('2d'), w = c.width, h = c.height, col = SIMON_COLORS[Number(c.dataset.id)];
      const lit = c.dataset.k !== 'dim';
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const segs = () => {
        for (const seg of RUNES[Number(c.dataset.id)]) {
          ctx.beginPath();
          for (let j = 0; j < seg.length; j += 2) {
            const x = 7 + seg[j] * (w - 14), y = 5 + seg[j + 1] * (h - 10);
            j ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
          }
          ctx.stroke();
        }
      };
      if (lit) { ctx.shadowColor = col.hex; ctx.shadowBlur = 6; ctx.strokeStyle = col.hex; ctx.lineWidth = 2.2; segs(); }
      else { ctx.strokeStyle = 'rgba(200,190,170,0.28)'; ctx.lineWidth = 1.6; segs(); }
    });
  }

  _setStatus(msg) {
    const el = this.root?.querySelector('.lpm-simon-status');
    if (el) el.innerHTML = msg;
  }

  _updateProgress() {
    const el = this.root?.querySelector('.lpm-simon-progress');
    if (!el) return;
    el.innerHTML = this.sequence.map((_, i) =>
      `<span class="lpm-simon-dot${i < this.step ? ' done' : ''}">${i < this.step ? '●' : '○'}</span>`).join('');
  }
}
