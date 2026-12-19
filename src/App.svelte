<script lang="ts">
  // Plain CSS imports are extracted to bundle.css and inlined into the single
  // file at build time. Component style blocks ride inside the JS bundle (never
  // write the literal tag in a script comment: svelte-check mis-parses it).
  import './styles/global.css';
  import { onMount } from 'svelte';
  import Board from './components/Board.svelte';
  import EditorView from './components/EditorView.svelte';
  import NewPuzzleDialog from './components/NewPuzzleDialog.svelte';
  import OptionsDialog from './components/OptionsDialog.svelte';
  import RecentDialog from './components/RecentDialog.svelte';
  import { encodePuzzle, parseHash } from './lib/puzzle/codec.ts';
  import type { LineRef } from './lib/puzzle/hint.ts';
  import { RATING_LABELS } from './lib/puzzle/rating.ts';
  import { STYLE_LABELS } from './lib/puzzle/styles.ts';
  import { MARK_X, type PuzzleDef } from './lib/puzzle/types.ts';
  import { fromDefinition, resolvePuzzle, type LoadedPuzzle } from './lib/source/index.ts';
  import { Editor } from './lib/state/editor.svelte.ts';
  import { Game } from './lib/state/game.svelte.ts';
  import { effectivePalette, loadSettings, saveSettings, type Settings } from './lib/state/settings.ts';
  import { defaultStorage } from './lib/state/storage.ts';
  import { formatTime, paletteNames } from './lib/ui/format.ts';
  import { ZOOM_STEP } from './lib/ui/zoom.ts';
  import { generateInWorker } from './lib/workers/generate.ts';
  import type { GenerateOptions } from './lib/puzzle/generator.ts';

  const storage = defaultStorage();
  let settings = $state<Settings>(loadSettings(storage));
  $effect(() => saveSettings(storage, $state.snapshot(settings)));

  let game = $state.raw<Game | null>(null);
  let activeColor = $state(1);
  let xMode = $state(false);
  /** Mistakes on show, and the board they were found on (SPEC §6.5). */
  let found = $state.raw<{ cells: Set<number>; board: Uint8Array } | null>(null);
  // Every move replaces the board array, which dismisses them.
  const wrong = $derived(found && found.board === game?.board ? found.cells : new Set<number>());
  let hint = $state.raw<{ line: LineRef; cell: number } | null>(null);
  let hintTimer: ReturnType<typeof setTimeout> | undefined;

  // Zoom (SPEC §6.7): reset for every puzzle, not persisted.
  let board = $state<ReturnType<typeof Board>>();
  let zoom = $state(1);
  let zoomLimit = $state(1);

  $effect(() => {
    if (game) game.autoX = settings.autoX;
  });

  // --- theme -----------------------------------------------------------------

  let systemDark = $state(window.matchMedia('(prefers-color-scheme: dark)').matches);
  const dark = $derived(settings.theme === 'dark' || (settings.theme === 'system' && systemDark));
  // Must match --bg in global.css; used for clue contrast.
  const bg = $derived(dark ? '#17191d' : '#faf9f6');
  $effect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  });

  // --- toast -----------------------------------------------------------------

  let toast = $state('');
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function showToast(message: string) {
    toast = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = ''), 3000);
  }

  // --- loading puzzles (SPEC §4.3) -------------------------------------------

  let generating = $state(false);
  let genError = $state('');
  let genAbort: AbortController | null = null;
  let winDialog: HTMLDialogElement;
  let newDialog: ReturnType<typeof NewPuzzleDialog>;

  function setGame(puzzle: LoadedPuzzle) {
    game?.pause();
    game?.flush();
    leaveEditor();
    const next = new Game(puzzle, storage, () => winDialog.showModal());
    next.autoX = settings.autoX;
    game = next;
    zoom = 1;
    activeColor = 1;
    xMode = false;
    found = null;
    hint = null;
    if (document.visibilityState === 'visible') next.resume();
  }

  const optionsFrom = (s: Settings): GenerateOptions => ({
    width: s.width,
    height: s.height,
    palette: effectivePalette(s),
    density: s.density,
    difficulty: s.difficulty,
    style: s.style,
  });

  /** Options of the last generation attempt, so Retry repeats it. */
  let lastOpts: GenerateOptions | null = null;

  async function newPuzzle(replace: boolean, opts: GenerateOptions = optionsFrom(settings)) {
    lastOpts = opts;
    genAbort?.abort();
    const ctrl = new AbortController();
    genAbort = ctrl;
    generating = true;
    genError = '';
    try {
      const { def, style } = await generateInWorker(opts, ctrl.signal);
      const puzzle = fromDefinition(def);
      // pushState/replaceState don't fire hashchange, so no double load.
      if (replace) history.replaceState(null, '', `#${puzzle.hash}`);
      else history.pushState(null, '', `#${puzzle.hash}`);
      setGame(puzzle);
      const wanted = opts.style ?? 'random';
      if (style !== wanted) {
        showToast(`Couldn’t keep the ${STYLE_LABELS[wanted]} style at this size and difficulty; this puzzle is ${STYLE_LABELS[style]}.`);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        genError = 'Could not generate a puzzle with these settings in time.';
      }
    } finally {
      if (genAbort === ctrl) {
        genAbort = null;
        generating = false;
      }
    }
  }

  async function loadFromHash() {
    const target = parseHash(location.hash);
    if (target.kind === 'none') return newPuzzle(true);
    if (target.kind === 'edit') return openEditor(false);
    if (target.kind === 'puzzle' && game && `p=${target.value}` === game.hash) {
      // Back from the editor to the puzzle it was opened from.
      leaveEditor();
      if (document.visibilityState === 'visible') game.resume();
      return;
    }
    // Navigating (Back/Forward, pasted link) wins over a generation in flight;
    // otherwise its result would replace the puzzle we're about to show.
    genAbort?.abort();
    try {
      setGame(await resolvePuzzle(target));
    } catch {
      showToast('This puzzle link is invalid or from a newer version.');
      await newPuzzle(true);
    }
  }

  function generate(next: Settings) {
    settings = next;
    newPuzzle(false, optionsFrom(next));
  }

  /**
   * Same size, colors and difficulty as the current puzzle (which may have
   * come from a shared link, so not necessarily the saved settings). An
   * unrated puzzle falls back to the saved density. Style isn't part of a
   * definition, so the saved style is used.
   */
  function playAnother() {
    if (!game) return;
    const { width, height, palette } = game.def;
    const difficulty = game.rating === 'unrated' ? 'any' : game.rating;
    newPuzzle(false, { width, height, palette, density: settings.density, difficulty, style: settings.style });
  }

  // --- editor (SPEC §6.10) ---------------------------------------------------

  let mode = $state<'play' | 'edit'>('play');
  let editor = $state.raw<Editor | null>(null);
  /** The editor was opened with Editor… over a puzzle, so Back returns to it. */
  let editorPushed = false;

  function openEditor(push: boolean) {
    // Like navigating away: a generation in flight must not replace the view.
    genAbort?.abort();
    game?.pause();
    game?.flush();
    editor ??= new Editor(storage, settings);
    if (push) history.pushState(null, '', '#edit');
    editorPushed = push && game !== null;
    mode = 'edit';
  }

  function leaveEditor() {
    editor?.flush();
    editorPushed = false;
    mode = 'play';
  }

  function closeEditor() {
    if (editorPushed) history.back();
    else if (game) {
      history.replaceState(null, '', `#${game.hash}`);
      leaveEditor();
      if (document.visibilityState === 'visible') game.resume();
    } else newPuzzle(true);
  }

  function playDrawn(def: PuzzleDef) {
    const puzzle = fromDefinition(def);
    history.pushState(null, '', `#${puzzle.hash}`);
    setGame(puzzle);
  }

  async function copyIntoEditor() {
    if (!game || !editor) return;
    const ok = await showConfirm('Copy the puzzle you were playing into the editor? This shows its solution and replaces your drawing.');
    if (ok) editor.copyFrom(game.def);
  }

  // --- actions ---------------------------------------------------------------

  const mistakes = (n: number) => `${n} ${n === 1 ? 'mistake' : 'mistakes'}`;

  function showWrong(cells: number[]) {
    found = game && cells.length > 0 ? { cells: new Set(cells), board: game.board } : null;
  }

  function check() {
    if (!game || game.solved) return;
    const cells = game.check();
    showWrong(cells);
    showToast(cells.length === 0 ? 'No mistakes so far.' : `Found ${mistakes(cells.length)}.`);
  }

  function clearMistakes() {
    if (!game || game.solved) return;
    const n = game.clearMistakes();
    showToast(n === 0 ? 'No mistakes so far.' : `Cleared ${mistakes(n)}.`);
  }

  /** SPEC §6.9. The toast says in words what the highlight shows. */
  function useHint() {
    if (!game || game.solved) return;
    const result = game.hint(board?.cursorIndex() ?? 0);
    if (!result) return;
    if (result.kind === 'wrong') {
      showWrong(result.cells);
      const n = result.cells.length;
      showToast(`Fix the ${n === 1 ? 'highlighted mistake' : `${n} highlighted mistakes`} first.`);
      return;
    }
    if (result.kind === 'stuck') {
      showToast('Line logic can’t determine any more cells.');
      return;
    }
    const { width } = game.def;
    const r = Math.floor(result.cell / width) + 1;
    const c = (result.cell % width) + 1;
    const what =
      result.value === MARK_X ? 'empty' : game.colors === 1 ? 'filled' : `filled ${paletteNames(game.def.palette)[result.value - 1]}`;
    const by = result.line.axis === 'row' ? `row ${r}` : `column ${c}`;
    showToast(`Hint: ${by} forces row ${r}, column ${c} to be ${what}.`);
    board?.moveCursor(result.cell);
    clearTimeout(hintTimer);
    hint = { line: result.line, cell: result.cell };
    hintTimer = setTimeout(() => (hint = null), 2000);
  }

  async function restart() {
    if (!game) return;
    if (!(await showConfirm('Clear the board and timer for this puzzle?'))) return;
    game.restart();
    found = null;
    hint = null;
  }

  let optionsDialog: ReturnType<typeof OptionsDialog>;
  let recentDialog: ReturnType<typeof RecentDialog>;

  function openRecent() {
    // Save the current board first so its entry is up to date.
    game?.flush();
    recentDialog.open();
  }

  let shareDialog: HTMLDialogElement;
  let shareUrl = $state('');
  async function share(url = location.href) {
    shareUrl = url;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Link copied to clipboard.');
    } catch {
      shareDialog.showModal();
    }
  }

  /** The editor shares the drawn puzzle's link, not `#edit`. */
  const shareDrawn = (def: PuzzleDef) => share(`${location.href.split('#')[0]}#${encodePuzzle(def)}`);

  function onGlobalKey(e: KeyboardEvent) {
    if (!game || mode !== 'play' || document.querySelector('dialog[open]')) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) game.redo();
      else game.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      game.redo();
    } else if (!mod && !e.altKey && /^[1-6]$/.test(e.key) && Number(e.key) <= game.colors) {
      activeColor = Number(e.key);
      xMode = false;
    } else if (!mod && !e.altKey && (e.key === 'h' || e.key === 'H')) {
      e.preventDefault();
      useHint();
    } else if (!mod && !e.altKey && (e.key === '+' || e.key === '=' || e.key === '-')) {
      e.preventDefault();
      board?.zoomBy(e.key === '-' ? 1 / ZOOM_STEP : ZOOM_STEP);
    }
  }

  onMount(() => {
    loadFromHash();
    const onHash = () => loadFromHash();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        game?.pause();
        game?.flush();
        editor?.flush();
      } else if (mode === 'play') {
        game?.resume();
      }
    };
    const onPageHide = () => {
      game?.flush();
      editor?.flush();
    };
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onMedia = () => (systemDark = media.matches);
    const tick = setInterval(() => game?.tick(), 500);

    window.addEventListener('hashchange', onHash);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    media.addEventListener('change', onMedia);
    return () => {
      window.removeEventListener('hashchange', onHash);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      media.removeEventListener('change', onMedia);
      clearInterval(tick);
    };
  });

  // --- custom dialogs (instead of native confirm()) ---------------------------

  let confirmDialog: HTMLDialogElement;
  let confirmMessage = $state('');
  let confirmResolve: ((value: boolean) => void) | null = null;

  function showConfirm(message: string): Promise<boolean> {
    confirmMessage = message;
    return new Promise((resolve) => {
      confirmResolve = resolve;
      confirmDialog.showModal();
    });
  }

  function resolveConfirm(value: boolean) {
    confirmDialog.close();
    confirmResolve?.(value);
    confirmResolve = null;
  }
</script>

<svelte:window onkeydown={onGlobalKey} />

<header>
  <h1>Picross <span class="version">v{__APP_VERSION__}</span></h1>
  <nav>
    <button onclick={() => newDialog.open()}>New puzzle…</button>
    <button class="secondary" onclick={openRecent}>Recent…</button>
    <button class="secondary" onclick={() => openEditor(true)} disabled={mode === 'edit'}>Editor…</button>
    <button class="secondary" onclick={() => share()} disabled={!game || mode === 'edit'}>Share</button>
    <button class="secondary" onclick={() => optionsDialog.open()}>Options…</button>
  </nav>
</header>

{#if mode === 'edit' && editor}
  <EditorView
    {editor}
    {bg}
    canCopy={game !== null}
    onPlay={playDrawn}
    onShare={shareDrawn}
    onCopy={copyIntoEditor}
    onClose={closeEditor}
    {showToast}
  />
{:else if game}
  <div class="toolbar" role="toolbar" aria-label="Tools">
    <div class="group swatches" role="radiogroup" aria-label="Fill color">
      {#each game.def.palette as color, i (i)}
        {const name = $derived(game.colors === 1 ? 'Fill' : `${paletteNames(game.def.palette)[i]}`)}
        <button
          class="swatch"
          role="radio"
          aria-checked={!xMode && activeColor === i + 1}
          aria-label={name}
          title="{name} ({i + 1})"
          style:background={color}
          disabled={game.solved}
          onclick={() => ((activeColor = i + 1), (xMode = false))}
        ></button>
      {/each}
      <button
        class="swatch x-tool"
        role="radio"
        aria-checked={xMode}
        aria-label="Mark empty"
        title="Mark empty (right click / X)"
        disabled={game.solved}
        onclick={() => (xMode = true)}
      ></button>
    </div>

    <div class="group">
      <button class="secondary" onclick={() => game?.undo()} disabled={!game.canUndo || game.solved} title="Undo (Ctrl+Z)">Undo</button>
      <button class="secondary" onclick={() => game?.redo()} disabled={!game.canRedo || game.solved} title="Redo (Ctrl+Y)">Redo</button>
      <button class="secondary" onclick={check} disabled={game.solved} title="Highlight mistakes">Check</button>
      <button class="secondary" onclick={clearMistakes} disabled={game.solved} title="Reset every wrong cell to unknown (undoable)"
        >Clear mistakes</button
      >
      <button class="secondary" onclick={useHint} disabled={game.solved} title="Fill one cell line logic forces (H)">Hint</button>
      <button class="secondary" onclick={restart} title="Clear the board">Restart</button>
    </div>

    <div class="group zoom" role="group" aria-label="Zoom">
      <button
        class="secondary"
        aria-label="Zoom out"
        title="Zoom out (-)"
        disabled={zoom <= 1}
        onclick={() => board?.zoomBy(1 / ZOOM_STEP)}>−</button
      >
      <button
        class="secondary"
        aria-label="Zoom in"
        title="Zoom in (+)"
        disabled={zoom >= zoomLimit - 0.001}
        onclick={() => board?.zoomBy(ZOOM_STEP)}>+</button
      >
    </div>

    <div class="group status">
      <span class="rating" title="Difficulty" aria-label="Difficulty: {RATING_LABELS[game.rating]}">{RATING_LABELS[game.rating]}</span>
      <span class="timer" aria-label="Elapsed time">{formatTime(game.elapsedMs)}</span>
      {#if game.solved}<span class="badge">Solved</span>{/if}
    </div>
  </div>

  {#key game}
    <Board
      bind:this={board}
      bind:zoom
      bind:zoomLimit
      {game}
      {activeColor}
      {xMode}
      {wrong}
      {hint}
      {bg}
      showErrors={settings.showErrors}
      lineTotals={settings.lineTotals}
    />
  {/key}
{:else if !generating}
  <div class="empty">
    {#if genError}<p>{genError}</p>{/if}
    <button onclick={() => newPuzzle(true)}>{genError ? 'Retry' : 'Generate a puzzle'}</button>
  </div>
{/if}

{#if generating}
  <div class="overlay" role="status">
    <div class="panel">
      <div class="spinner" aria-hidden="true"></div>
      <p>Generating puzzle…</p>
      <button class="secondary" onclick={() => genAbort?.abort()}>Cancel</button>
    </div>
  </div>
{:else if genError && game}
  <div class="overlay" role="alert">
    <div class="panel">
      <p>{genError}</p>
      <div class="actions">
        <button class="secondary" onclick={() => (genError = '')}>Close</button>
        <button onclick={() => newPuzzle(false, lastOpts ?? undefined)}>Retry</button>
      </div>
    </div>
  </div>
{/if}

{#if toast}<div class="toast" role="status">{toast}</div>{/if}

<NewPuzzleDialog bind:this={newDialog} {settings} onGenerate={generate} />
<OptionsDialog
  bind:this={optionsDialog}
  bind:theme={settings.theme}
  bind:showErrors={settings.showErrors}
  bind:autoX={settings.autoX}
  bind:lineTotals={settings.lineTotals}
/>
<RecentDialog
  bind:this={recentDialog}
  {storage}
  currentKey={game?.key ?? null}
  onOpen={(hash) => (location.hash = hash)}
/>

<dialog bind:this={winDialog} aria-labelledby="win-title">
  {#if game}
    <h2 id="win-title">Solved!</h2>
    <dl class="stats">
      <dt>Size</dt>
      <dd>{game.def.width}×{game.def.height}</dd>
      <dt>Colors</dt>
      <dd>{game.colors}</dd>
      <dt>Difficulty</dt>
      <dd>{RATING_LABELS[game.rating]}</dd>
      <dt>Time</dt>
      <dd>{formatTime(game.elapsedMs)}</dd>
      <dt>Checks used</dt>
      <dd>{game.checks}</dd>
      <dt>Hints used</dt>
      <dd>{game.hints}</dd>
    </dl>
    <div class="actions">
      <button class="secondary" onclick={() => winDialog.close()}>Close</button>
      <button
        class="secondary"
        onclick={() => {
          winDialog.close();
          newDialog.open();
        }}>New puzzle…</button
      >
      <button
        title="Same size, colors and difficulty"
        onclick={() => {
          winDialog.close();
          playAnother();
        }}>Play another</button
      >
    </div>
  {/if}
</dialog>

<dialog bind:this={shareDialog}>
  <p>Copy this link to share the puzzle:</p>
  <input class="share-url" readonly value={shareUrl} onfocus={(e) => e.currentTarget.select()} />
  <div class="actions"><button onclick={() => shareDialog.close()}>OK</button></div>
</dialog>

<dialog bind:this={confirmDialog}>
  <p>{confirmMessage}</p>
  <div class="actions">
    <button class="secondary" onclick={() => resolveConfirm(false)}>Cancel</button>
    <button onclick={() => resolveConfirm(true)}>OK</button>
  </div>
</dialog>

<style>
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    padding: 0.75rem 1rem 0.5rem;
  }

  h1 {
    margin: 0;
    font-size: 1.35rem;
  }

  .version {
    font-size: 0.75rem;
    font-weight: normal;
    color: var(--muted);
  }

  nav {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    align-items: center;
  }

  /* Keep the header buttons compact on phones. */
  @media (max-width: 480px) {
    nav {
      gap: 0.3rem;
    }

    nav button {
      padding: 0.3rem 0.45rem;
      font-size: 0.85rem;
    }
  }

  .rating {
    color: var(--muted);
    font-size: 0.9rem;
  }

  .timer {
    font-variant-numeric: tabular-nums;
    font-size: 1.1rem;
    min-width: 4.5ch;
  }

  .badge {
    background: var(--success);
    color: #fff;
    border-radius: 999px;
    padding: 0.1rem 0.6rem;
    font-size: 0.85rem;
    font-weight: 600;
  }

  .empty {
    text-align: center;
    padding: 3rem 1rem;
  }

  .overlay {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: rgba(0, 0, 0, 0.35);
    z-index: 10;
  }

  .panel {
    background: var(--surface);
    color: var(--fg);
    padding: 1.5rem;
    border-radius: 0.6rem;
    text-align: center;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.25);
    max-width: 90vw;
  }

  .spinner {
    width: 2rem;
    height: 2rem;
    margin: 0 auto;
    border: 3px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .toast {
    position: fixed;
    left: 50%;
    bottom: 1.5rem;
    transform: translateX(-50%);
    background: var(--fg);
    color: var(--bg);
    padding: 0.6rem 1rem;
    border-radius: 0.5rem;
    z-index: 20;
    max-width: calc(100vw - 2rem);
  }

  .stats {
    display: grid;
    grid-template-columns: auto auto;
    gap: 0.3rem 1.5rem;
    margin: 1rem 0;
  }

  .stats dt {
    color: var(--muted);
  }

  .stats dd {
    margin: 0;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  h2 {
    margin: 0;
  }

  .share-url {
    width: min(30rem, 80vw);
    margin-bottom: 1rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .panel .actions {
    justify-content: center;
  }
</style>
