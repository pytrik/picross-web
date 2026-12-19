import { contrast } from '../../src/lib/ui/format.ts';
import { PALETTES } from '../../src/lib/puzzle/palettes.ts';
import { boardValues, cell, cells, clickCell, currentPuzzle, expect, gotoPuzzle, openNewPuzzleDialog, solve, test } from './helpers.ts';

const X = 255;

// Row clues: [2], [0], [1], [0], [1, 1]. Column clues: [1, 1], [1], [1], [0], [1].
const SMALL = ['11...', '.....', '..1..', '.....', '1...1'];

/** n×n board of 5×5 blocks in a checkerboard: short clues (3 runs per line). */
const blocks = (n: number) =>
  Array.from({ length: n }, (_, r) => (Math.floor(r / 5) % 2 ? '.....11111' : '11111.....').repeat(n / 10));

const rowClue = (page: import('@playwright/test').Page, r: number) => page.locator('.row-clue').nth(r);

async function dragCells(page: import('@playwright/test').Page, from: number, to: number, hold?: () => Promise<void>) {
  const a = (await cell(page, from).boundingBox())!;
  const b = (await cell(page, to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await hold?.();
  await page.mouse.up();
}

async function setOption(page: import('@playwright/test').Page, name: string, on: boolean) {
  await page.getByRole('button', { name: 'Options…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Options' });
  await dialog.getByRole('checkbox', { name }).setChecked(on);
  await dialog.getByRole('button', { name: 'Done' }).click();
}

test('impossible lines are flagged, and the option turns it off (persisted)', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await clickCell(page, 2);
  await expect(page.locator('.row-clue.err')).toHaveCount(0);
  await clickCell(page, 0);
  await clickCell(page, 1);
  await expect(rowClue(page, 0)).toHaveClass(/err/);
  await expect(rowClue(page, 0)).toHaveAttribute('aria-label', 'Row 1 clue: 2, impossible');

  await setOption(page, 'Flag impossible lines', false);
  await expect(page.locator('.err')).toHaveCount(0);
  await page.reload();
  await expect(cells(page)).toHaveCount(25);
  await expect(rowClue(page, 0)).toHaveAttribute('aria-label', 'Row 1 clue: 2');
});

test('auto-X marks finished lines, and one undo reverts the stroke', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await clickCell(page, 0);
  await clickCell(page, 1);
  expect((await boardValues(page)).filter((v) => v === X)).toHaveLength(0);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  await setOption(page, 'Auto-X finished lines', true);
  await dragCells(page, 0, 1);
  const board = await boardValues(page);
  const xs = board.flatMap((v, i) => (v === X ? [i] : []));
  // Row 1 (clue 2) and column 2 (clue 1) are finished; column 1 (1, 1) isn't.
  expect(xs).toEqual([2, 3, 4, 6, 11, 16, 21]);

  await page.keyboard.press('Control+z');
  expect(await boardValues(page)).toEqual(new Array(25).fill(0));
});

test('a drag shows a run counter while it spans 2+ cells', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await dragCells(page, 5, 8, async () => {
    await expect(page.locator('.counter')).toHaveText('4');
  });
  await expect(page.locator('.counter')).toHaveCount(0);
});

test('recent puzzles list, reopen, Back, and delete', async ({ page }) => {
  const first = await gotoPuzzle(page, SMALL);
  await clickCell(page, 0);
  const second = await gotoPuzzle(page, ['1....', '.1...', '..1..', '...1.', '....1']);
  await clickCell(page, 0);

  await page.getByRole('button', { name: 'Recent…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Recent puzzles' });
  const items = dialog.getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Current');
  await expect(items.nth(0)).toContainText('5×5 · 1 color');
  // Every line is [1]: line logic can't solve it.
  await expect(items.nth(0)).toContainText('Unrated');
  await expect(items.nth(0)).toContainText('In progress');
  await expect(items.nth(0).getByRole('button', { name: /Delete/ })).toHaveCount(0);

  await items.nth(1).getByRole('button').first().click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`#${first.replace(/[.]/g, '\\.')}$`));
  await expect(cell(page, 0)).toHaveAttribute('data-v', '1');
  await expect(cell(page, 6)).toHaveAttribute('data-v', '0');

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#${second.replace(/[.]/g, '\\.')}$`));

  await page.getByRole('button', { name: 'Recent…' }).click();
  await items.nth(1).getByRole('button', { name: /Delete/ }).click();
  await expect(items).toHaveCount(1);
  await expect(items.nth(0)).toContainText('Current');
});

test('zoom buttons and keys enlarge cells; clues stay stuck while scrolling', async ({ page }) => {
  await gotoPuzzle(page, blocks(30));
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });
  const zoomOut = page.getByRole('button', { name: 'Zoom out' });
  await expect(zoomOut).toBeDisabled();
  const before = (await cell(page, 0).boundingBox())!.width;

  await zoomIn.click();
  await zoomIn.click();
  await page.keyboard.press('+');
  const after = (await cell(page, 0).boundingBox())!.width;
  expect(after).toBeGreaterThan(before * 1.5);
  await expect(zoomOut).toBeEnabled();
  // Up to the 64 px limit, where the board overflows both ways.
  while (await zoomIn.isEnabled()) await zoomIn.click();
  expect((await cell(page, 0).boundingBox())!.width).toBeGreaterThan(60);

  const wrap = page.locator('.wrap');
  expect(await wrap.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollWidth > el.clientWidth)).toBe(true);
  await wrap.evaluate((el) => el.scrollTo(el.scrollWidth, el.scrollHeight));
  const wrapBox = (await wrap.boundingBox())!;
  const colClues = (await page.locator('.col-clues').boundingBox())!;
  const rowClues = (await page.locator('.row-clues').boundingBox())!;
  expect(Math.abs(colClues.y - wrapBox.y)).toBeLessThan(1);
  expect(Math.abs(rowClues.x - wrapBox.x)).toBeLessThan(1);

  // Arrow keys keep the cursor cell in view.
  await page.locator('[role=grid]').focus();
  await page.keyboard.press('ArrowRight');
  const cursor = (await page.locator('.cell.cursor').boundingBox())!;
  expect(cursor.x).toBeGreaterThanOrEqual(rowClues.x + rowClues.width - 1);
  expect(cursor.y).toBeGreaterThanOrEqual(colClues.y + colClues.height - 1);

  for (let i = 0; i < 8; i++) await page.keyboard.press('-');
  await expect(zoomOut).toBeDisabled();
  await expect(zoomIn).toBeEnabled();
});

test('mobile: pinch zooms without drawing, one finger on clues pans @mobile', async ({ page }) => {
  await gotoPuzzle(page, blocks(20));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((p, id) => ({ x: Math.round(p.x), y: Math.round(p.y), id })),
    });

  const grid = (await page.locator('[role=grid]').boundingBox())!;
  const cx = grid.x + grid.width / 2;
  const cy = grid.y + grid.height / 2;
  const before = (await cell(page, 0).boundingBox())!.width;

  // First finger lands (would start drawing), second finger joins, spread.
  await touch('touchStart', [{ x: cx - 20, y: cy }]);
  await touch('touchStart', [{ x: cx - 20, y: cy }, { x: cx + 20, y: cy }]);
  for (let d = 30; d <= 120; d += 10) {
    await touch('touchMove', [{ x: cx - d, y: cy }, { x: cx + d, y: cy }]);
  }
  await touch('touchEnd', []);

  const after = (await cell(page, 0).boundingBox())!.width;
  expect(after).toBeGreaterThan(before * 2);
  expect(await boardValues(page)).toEqual(new Array(400).fill(0));

  // One finger on the column clues pans horizontally.
  const wrap = page.locator('.wrap');
  await wrap.evaluate((el) => (el.scrollLeft = 0));
  const startLeft = 0;
  const clues = (await page.locator('.col-clues').boundingBox())!;
  const y = clues.y + clues.height / 2;
  await touch('touchStart', [{ x: clues.x + 200, y }]);
  for (let x = 190; x >= 60; x -= 10) await touch('touchMove', [{ x: clues.x + x, y }]);
  await touch('touchEnd', []);
  expect(await wrap.evaluate((el) => el.scrollLeft)).toBeGreaterThan(startLeft + 50);
  expect(await boardValues(page)).toEqual(new Array(400).fill(0));
});

test('theme is chosen in Options and persists', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await gotoPuzzle(page, SMALL);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Options…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Options' });
  await expect(dialog.getByRole('radio', { name: 'Auto' })).toBeChecked();
  await dialog.getByRole('radio', { name: 'Dark' }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(cells(page)).toHaveCount(25);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('hint fills a forced cell, shows its line, and is one undo step', async ({ page }) => {
  // Row 1 [5 black] and rows 2, 4, 5 [0] force five cells each; the cursor
  // (top-left) breaks the tie in favour of row 1.
  await gotoPuzzle(page, ['11111', '.....', '..2..', '.....', '.....']);
  await page.getByRole('button', { name: 'Hint' }).click();
  await expect(cell(page, 0)).toHaveAttribute('data-v', '1');
  expect((await boardValues(page)).filter((v) => v !== 0)).toHaveLength(1);
  await expect(cell(page, 0)).toHaveClass(/hint-cell/);
  await expect(rowClue(page, 0)).toHaveClass(/hint/);
  await expect(page.getByRole('status')).toHaveText(/^Hint: row 1 forces row 1, column 1 to be filled \w+\.$/);

  await page.keyboard.press('Control+z');
  expect(await boardValues(page)).toEqual(new Array(25).fill(0));
  await page.keyboard.press('h');
  await expect(cell(page, 0)).toHaveAttribute('data-v', '1');
});

test('hint on a wrong board points out the mistake and changes nothing', async ({ page }) => {
  await gotoPuzzle(page, ['11111', '.....', '..2..', '.....', '.....']);
  await clickCell(page, 7);
  await page.getByRole('button', { name: 'Hint' }).click();
  await expect(page.getByRole('status')).toHaveText('Fix the highlighted mistake first.');
  await expect(page.locator('.cell.wrong')).toHaveCount(1);
  await expect(cell(page, 7)).toHaveClass(/wrong/);
  expect((await boardValues(page)).filter((v) => v !== 0)).toHaveLength(1);
});

test('hint says when line logic is stuck', async ({ page }) => {
  // Every line is [1]: any permutation fits, so nothing is forced.
  await gotoPuzzle(page, ['1....', '.1...', '..1..', '...1.', '....1']);
  await page.getByRole('button', { name: 'Hint' }).click();
  await expect(page.getByRole('status')).toHaveText('Line logic can’t determine any more cells.');
  expect(await boardValues(page)).toEqual(new Array(25).fill(0));
});

test('hints used survive a reload and show on win; Hint is disabled once solved', async ({ page }) => {
  await gotoPuzzle(page, ['11111', '.....', '..2..', '.....', '.....']);
  await page.keyboard.press('h');
  await page.keyboard.press('h');
  await expect(page.locator('.cell[data-v="0"]')).toHaveCount(23);
  await page.reload();
  await expect(page.locator('.cell[data-v="0"]')).toHaveCount(23);
  await solve(page);
  const dialog = page.getByRole('dialog', { name: 'Solved!' });
  await expect(dialog.locator('dt', { hasText: 'Hints used' }).locator('+ dd')).toHaveText('2');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Hint' })).toBeDisabled();
});

test('difficulty: gated by area, sets density, shown in toolbar and win dialog, persisted', async ({ page }) => {
  await gotoPuzzle(page, ['11111', '.....', '..2..', '.....', '.....']);
  await expect(page.locator('.toolbar .rating')).toHaveText('Easy');
  await expect(page.locator('.toolbar .rating')).toHaveAttribute('aria-label', 'Difficulty: Easy');

  await openNewPuzzleDialog(page);
  const dialog = page.locator('dialog.new-puzzle');
  const level = (name: string) => dialog.getByRole('radio', { name, exact: true });
  const density = dialog.getByRole('slider', { name: 'Density' });
  await dialog.getByRole('button', { name: '5×5', exact: true }).click();
  // Too small: the reason is part of the accessible name, not just the fading.
  const hardTooSmall = level('Hard, needs a board of at least 150 cells');
  await expect(hardTooSmall).toHaveAttribute('title', 'Needs a board of at least 150 cells');
  await expect(level('Medium, needs a board of at least 75 cells')).toBeVisible();
  await hardTooSmall.click();
  await expect(hardTooSmall).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.locator('.error')).toHaveText(/Hard needs a board of at least 150 cells; this one has 25\./);
  await expect(dialog.getByRole('button', { name: 'Generate' })).toBeDisabled();
  await expect(density).toBeDisabled();
  await expect(dialog.locator('legend', { hasText: 'Density' })).toContainText('40–48%, set by difficulty');

  await dialog.getByRole('button', { name: '15×15', exact: true }).click();
  await expect(dialog.locator('.error')).toHaveCount(0);
  const before = page.url();
  await dialog.getByRole('button', { name: 'Generate' }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page.locator('.toolbar .rating')).toHaveText('Hard');

  await solve(page);
  const win = page.getByRole('dialog', { name: 'Solved!' });
  await expect(win.locator('dt', { hasText: 'Difficulty' }).locator('+ dd')).toHaveText('Hard');
  await win.getByRole('button', { name: 'Close' }).click();

  await page.reload();
  await openNewPuzzleDialog(page);
  await expect(level('Hard')).toHaveAttribute('aria-checked', 'true');
  await level('Any').click();
  await expect(density).toBeEnabled();
});

test('style: Symmetric generates a mirror-symmetric puzzle and is remembered', async ({ page }) => {
  await gotoPuzzle(page, ['11111', '.....', '..2..', '.....', '.....']);
  await openNewPuzzleDialog(page);
  const dialog = page.locator('dialog.new-puzzle');
  await dialog.getByRole('button', { name: '10×10', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Symmetric' }).click();
  const before = page.url();
  await dialog.getByRole('button', { name: 'Generate' }).click();
  await expect(page).not.toHaveURL(before);

  const { width: w, height: h, cells: grid } = await currentPuzzle(page);
  const at = (x: number, y: number) => grid[y * w + x];
  let lr = true;
  let tb = true;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      lr &&= at(x, y) === at(w - 1 - x, y);
      tb &&= at(x, y) === at(x, h - 1 - y);
    }
  }
  expect(lr || tb).toBe(true);

  await openNewPuzzleDialog(page);
  await expect(dialog.getByRole('radio', { name: 'Symmetric' })).toHaveAttribute('aria-checked', 'true');
});

test('mistakes are counted and stay marked until the next move', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  const check = page.getByRole('button', { name: 'Check' });
  await clickCell(page, 0);
  await check.click();
  await expect(page.getByRole('status')).toHaveText('No mistakes so far.');
  await clickCell(page, 5);
  await check.click();
  await expect(page.getByRole('status')).toHaveText('Found 1 mistake.');
  await clickCell(page, 6);
  await clickCell(page, 1, 'right');
  await check.click();
  await expect(page.getByRole('status')).toHaveText('Found 3 mistakes.');
  await expect(cell(page, 5)).toHaveAttribute('aria-label', 'Row 2, column 1, filled, mistake');
  // The toast goes after 3 s; the marks outlive it.
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.locator('.cell.wrong')).toHaveCount(3);
  await clickCell(page, 24);
  await expect(page.locator('.cell.wrong')).toHaveCount(0);
});

test('Clear mistakes resets wrong cells only, undoably, and counts as a check', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await clickCell(page, 0);
  await clickCell(page, 5);
  await clickCell(page, 1, 'right');
  await page.getByRole('button', { name: 'Clear mistakes' }).click();
  await expect(page.getByRole('status')).toHaveText('Cleared 2 mistakes.');
  const left = new Array(25).fill(0);
  left[0] = 1;
  expect(await boardValues(page)).toEqual(left);
  await page.keyboard.press('Control+z');
  await expect(cell(page, 1)).toHaveAttribute('data-v', String(X));
  await expect(cell(page, 5)).toHaveAttribute('data-v', '1');
  await page.keyboard.press('Control+y');
  await page.getByRole('button', { name: 'Clear mistakes' }).click();
  await expect(page.getByRole('status')).toHaveText('No mistakes so far.');

  await solve(page);
  const win = page.getByRole('dialog', { name: 'Solved!' });
  await expect(win.locator('dt', { hasText: 'Checks used' }).locator('+ dd')).toHaveText('2');
});

test('cell rings reach 3:1 on every preset color', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  const rings = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return ['--ring-focus', '--ring-danger'].map((name) => style.getPropertyValue(name).trim());
  });
  for (const ring of ['#000000', ...rings]) {
    for (const color of PALETTES.flatMap((p) => p.colors)) {
      expect(Math.max(contrast(ring, color), contrast('#ffffff', color)), `${ring} on ${color}`).toBeGreaterThanOrEqual(3);
    }
  }
});

test('clue hover highlights its line; a click pins it until clicked again', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await clickCell(page, 0);
  const grid = page.locator('.cell.hl');
  await rowClue(page, 2).hover();
  await expect(grid).toHaveCount(5);
  await expect(cell(page, 10)).toHaveClass(/\bhl\b/);
  // Filled cells are part of the highlight too.
  await rowClue(page, 0).hover();
  await expect(cell(page, 0)).toHaveClass(/\bhl\b.*\bin-row\b/);

  const pinned = page.locator('.cell.pin');
  await rowClue(page, 2).click();
  await expect(pinned).toHaveCount(5);
  await expect(rowClue(page, 2)).toHaveClass(/pin/);
  // Stays while drawing, and moves to another clicked line.
  await clickCell(page, 24);
  await expect(pinned).toHaveCount(5);
  await page.locator('.col-clue').nth(3).click();
  await expect(pinned).toHaveCount(5);
  await expect(cell(page, 3)).toHaveClass(/pin/);
  await page.locator('.col-clue').nth(3).click();
  await expect(pinned).toHaveCount(0);

  await rowClue(page, 1).click();
  await expect(pinned).toHaveCount(5);
  await page.locator('[role=grid]').focus();
  await page.keyboard.press('Escape');
  await expect(pinned).toHaveCount(0);
});

test('mobile: tapping a clue pins its line, panning from it does not @mobile', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await cell(page, 0).tap();
  await rowClue(page, 2).tap();
  await expect(page.locator('.cell.pin')).toHaveCount(5);
  await expect(page.locator('.cell.hl')).toHaveCount(0);
  await rowClue(page, 2).tap();
  await expect(page.locator('.cell.pin')).toHaveCount(0);

  const cdp = await page.context().newCDPSession(page);
  const box = (await rowClue(page, 2).boundingBox())!;
  const at = (dy: number) => [{ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2 + dy), id: 0 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await rowClue(page, 4).tap();
  await expect(page.locator('.row-clue.pin')).toHaveCount(1);
  await expect(rowClue(page, 4)).toHaveClass(/pin/);
});

test('mobile: a pinch keeps mistakes marked @mobile', async ({ page }) => {
  await gotoPuzzle(page, SMALL);
  await cell(page, 5).tap();
  await page.getByRole('button', { name: 'Check' }).tap();
  await expect(page.locator('.cell.wrong')).toHaveCount(1);
  const cdp = await page.context().newCDPSession(page);
  const grid = (await page.locator('[role=grid]').boundingBox())!;
  const x = Math.round(grid.x + grid.width / 2);
  const y = Math.round(grid.y + grid.height / 2);
  const two = (d: number) => [{ x: x - d, y, id: 0 }, { x: x + d, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: two(20).slice(0, 1) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: two(20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: two(50) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('.cell.wrong')).toHaveCount(1);
});

test('line totals show sum or slack, count gaps per color, and persist', async ({ page }) => {
  // Row 1: 2 black, 1 black (gap needed). Row 2: 2 black, 1 red (none needed).
  await gotoPuzzle(page, ['11.1.', '11.2.', '.....', '.....', '.....']);
  await expect(page.locator('.total')).toHaveCount(0);
  const choose = async (name: string) => {
    await page.getByRole('button', { name: 'Options…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Options' });
    await dialog.getByRole('radio', { name, exact: true }).check();
    await dialog.getByRole('button', { name: 'Done' }).click();
  };
  const rows = page.locator('.row-clue .total');
  await choose('Sum');
  await expect(page.locator('.total')).toHaveCount(10);
  await expect(rows).toHaveText(['4', '3', '0', '0', '0']);
  await expect(rowClue(page, 1)).toHaveAttribute('aria-label', 'Row 2 clue: 2 black, 1 red, needs 3 of 5 cells');
  await choose('Slack');
  await expect(rows).toHaveText(['1', '2', '5', '5', '5']);
  await page.reload();
  await expect(rows).toHaveText(['1', '2', '5', '5', '5']);
  await expect(rowClue(page, 0)).toHaveAttribute('aria-label', 'Row 1 clue: 2 black, 1 black, slack 1');
});
