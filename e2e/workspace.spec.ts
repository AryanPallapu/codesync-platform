import { expect, test } from '@playwright/test';
import { createFile, createProject, editor, expectText, signUp, type } from './helpers';

test('saves a version, shows what changed, and restores it', async ({ browser }) => {
  const page = await signUp(browser, 'Historian');
  await createProject(page, 'History');
  await createFile(page, 'main.py');
  await type(page, 'good = True');

  await page.getByRole('button', { name: 'History' }).click();
  await page.getByLabel('Save the project as it is now').fill('Works');
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('The project is identical to this version.')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  await type(page, '\nbroken = True');
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByLabel('Changed file')).toHaveValue('main.py');
  await expect(page.locator('.monaco-diff-editor .line-insert').first()).toBeVisible();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await expectText(page, 'good = True');
});

test('explains a program that runs too long', async ({ browser }) => {
  const page = await signUp(browser, 'Looper');
  await createProject(page, 'Loops');
  await createFile(page, 'loop.py');
  await type(page, 'while True: pass');
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByTestId('run-status')).toHaveText('Stopped after running too long', {
    timeout: 30_000,
  });
});

test('runs Java with input', async ({ browser }) => {
  const page = await signUp(browser, 'Barista');
  await createProject(page, 'Java');
  await createFile(page, 'Main.java');
  // Pasted, because the editor closes brackets by itself while typing.
  await editor(page).click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData(
      'text/plain',
      'class Main {\n  public static void main(String[] a) {\n    System.out.println("Hi " + new java.util.Scanner(System.in).nextLine());\n  }\n}',
    );
    document.activeElement?.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true }),
    );
  });
  await page.getByLabel('Input').fill('there');
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByTestId('run-output')).toHaveText('Hi there', { timeout: 30_000 });
});

test('works on a phone, and remembers the theme', async ({ browser }) => {
  const page = await signUp(browser, 'Mobile');
  await page.setViewportSize({ width: 390, height: 800 });
  await createProject(page, 'Pocket');
  await page.getByRole('button', { name: 'Show files' }).click();
  await createFile(page, 'main.py');
  await expect(editor(page)).toBeVisible();
  // Every control has to be reachable, also after going from a wide window to a narrow one.
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.setViewportSize({ width: 390, height: 800 });
  for (const name of ['Run', 'Share', 'Switch between light and dark']) {
    await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }

  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.getByRole('button', { name: 'Switch between light and dark' }).click();
  const after = await theme();
  expect(after).not.toBe(before);
  await page.reload();
  await expect.poll(theme).toBe(after);
});
