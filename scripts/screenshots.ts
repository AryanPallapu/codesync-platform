/** Take the README screenshots from a freshly seeded stack: npx tsx scripts/screenshots.ts */
import { chromium, type Page } from '@playwright/test';
import { editor } from '../e2e/helpers';

const BASE = process.env.BASE_URL ?? 'http://localhost:8080';
const PASSWORD = process.env.SEED_PASSWORD;
if (!PASSWORD) throw new Error('SEED_PASSWORD is not set');

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });

async function signIn(email: string, colorScheme: 'light' | 'dark'): Promise<Page> {
  const viewport = { width: 1440, height: 860 };
  const page = await (await browser.newContext({ viewport, colorScheme })).newPage();
  await page.goto(BASE);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: /Stock checker/ }).click();
  await editor(page).waitFor();
  return page;
}
const open = (page: Page, path: string) =>
  page.getByRole('navigation', { name: 'Files' }).getByTitle(path, { exact: true }).click();
const shot = (page: Page, name: string) => page.screenshot({ path: `docs/images/${name}.png` });

const welcome = await (
  await browser.newContext({ viewport: { width: 1440, height: 860 } })
).newPage();
await welcome.goto(BASE);
await welcome.waitForTimeout(3500);
await shot(welcome, 'sign-in');

const ada = await signIn('ada@example.com', 'light');
const lin = await signIn('lin@example.com', 'dark');
const sam = await signIn('sam@example.com', 'light');
for (const page of [ada, lin]) await open(page, 'main.py');
await open(sam, 'inventory.py');

await editor(lin).click();
await lin.keyboard.press('ControlOrMeta+Home');
for (let i = 0; i < 4; i += 1) await lin.keyboard.press('ArrowDown');
await lin.keyboard.press('End');
await editor(ada).click();
await ada.keyboard.press('ControlOrMeta+End');
await ada.keyboard.press('ArrowUp');
await ada.keyboard.press('End');
await ada.getByRole('button', { name: 'Run' }).click();
await ada.getByTestId('run-output').getByText('Reorder pears').waitFor();
await ada.waitForTimeout(800);
await shot(ada, 'workspace-light');
await shot(lin, 'workspace-dark');

await editor(ada).click();
await ada.keyboard.press('ControlOrMeta+End');
await ada.keyboard.type('print("Checked", len(items), "items")', { delay: 5 });
await ada.getByRole('button', { name: 'History' }).click();
await ada.locator('.monaco-diff-editor .line-insert').first().waitFor();
await ada.waitForTimeout(800);
await shot(ada, 'history');
await ada.getByRole('button', { name: 'Restore this version' }).click();

await ada.setViewportSize({ width: 390, height: 800 });
await ada.waitForTimeout(800);
await shot(ada, 'phone');
await browser.close();
