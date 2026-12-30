import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';

/** A new account in its own browser profile. */
export async function signUp(browser: Browser, name: string, path = '/'): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(path);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(`${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  return page;
}

export async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

export async function createFile(page: Page, path: string): Promise<void> {
  await page.getByRole('button', { name: 'New file' }).click();
  await page.getByLabel('Path').fill(path);
  await page.getByRole('button', { name: 'Create file' }).click();
  await expect(page.getByTestId('open-file')).toHaveText(path);
}

export async function inviteLink(page: Page, access: 'can edit' | 'can view'): Promise<string> {
  await page.getByRole('button', { name: 'Share' }).click();
  await page.getByLabel('Anyone with the link').selectOption(access);
  await page.getByRole('button', { name: 'Create link' }).click();
  const link = await page.getByLabel('Invitation link').inputValue();
  await page.getByRole('button', { name: 'Close' }).click();
  return link;
}

/** Type at the end of the open file, as a person would. */
export async function type(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 5 });
}

export const editor = (page: Page) => page.locator('.monaco-editor').first();

/** Lines are positioned absolutely, so read them in order of position. */
export const editorText = (page: Page): Promise<string> =>
  editor(page)
    .locator('.view-line')
    .evaluateAll((lines) =>
      (lines as HTMLElement[])
        .sort((a, b) => parseInt(a.style.top) - parseInt(b.style.top))
        .map((line) => (line.textContent ?? '').replaceAll('\u00a0', ' '))
        .join('\n'),
    );

export const expectText = (page: Page, text: string) =>
  expect.poll(() => editorText(page), { timeout: 15_000 }).toBe(text);
