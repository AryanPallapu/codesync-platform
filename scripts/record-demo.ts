/** Record docs/images/demo.gif from a freshly seeded stack. Needs ffmpeg. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { editor } from '../e2e/helpers';

const BASE = process.env.BASE_URL ?? 'http://localhost:8080';
const PASSWORD = process.env.SEED_PASSWORD;
if (!PASSWORD) throw new Error('SEED_PASSWORD is not set');
const FPS = 8;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });

async function open(email: string, colorScheme: 'light' | 'dark'): Promise<Page> {
  const viewport = { width: 760, height: 560 };
  const page = await (await browser.newContext({ viewport, colorScheme })).newPage();
  await page.goto(BASE);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: /Stock checker/ }).click();
  // At this width the file list is behind a button.
  await page.getByRole('button', { name: 'Show files' }).click();
  await page.getByTitle('main.py', { exact: true }).click();
  await editor(page).locator('.view-line').first().waitFor();
  return page;
}

const [ada, lin] = await Promise.all([
  open('ada@example.com', 'light'),
  open('lin@example.com', 'dark'),
]);
await ada.waitForTimeout(1500);

const folder = mkdtempSync(join(tmpdir(), 'codesync-'));
let recording = true;
const frames = (async () => {
  for (let i = 0; recording; i += 1) {
    const due = Date.now() + 1000 / FPS;
    const shots = await Promise.all([ada, lin].map((page) => page.screenshot()));
    shots.forEach((shot, side) =>
      writeFileSync(join(folder, `${side}-${String(i).padStart(4, '0')}.png`), shot),
    );
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now())));
  }
})();

const pause = (ms: number) => ada.waitForTimeout(ms);
const keys = async (page: Page, ...names: string[]) => {
  for (const name of names) await page.keyboard.press(name);
};
await editor(ada).click();
await keys(ada, 'ControlOrMeta+End');
await editor(lin).click();
await keys(lin, 'ControlOrMeta+Home', 'ArrowDown', 'ArrowDown', 'End');
await pause(900);
// Both at once: Lin adds an item to the list while Ada adds a line at the end.
await Promise.all([
  lin.keyboard.type('\nkiwis,2', { delay: 170 }),
  ada.keyboard.type('print(len(items), "items checked")', { delay: 60 }),
]);
await pause(900);
await ada.getByRole('button', { name: 'Run', exact: true }).click();
await lin.getByTestId('run-output').getByText('4 items checked').waitFor();
await pause(3500);
recording = false;
await frames;
await browser.close();

const input = (side: number) => ['-framerate', String(FPS), '-i', join(folder, `${side}-%04d.png`)];
execFileSync('ffmpeg', [
  '-y',
  '-loglevel',
  'error',
  ...input(0),
  ...input(1),
  '-filter_complex',
  '[0]pad=iw+8:ih:0:0:white[a];[a][1]hstack,split[x][y];[x]palettegen=max_colors=96[p];[y][p]paletteuse=dither=none',
  'docs/images/demo.gif',
]);
rmSync(folder, { recursive: true });
