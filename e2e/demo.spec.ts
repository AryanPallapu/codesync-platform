/** The hosted demo: guests, and no code execution. Skipped on a stack without guests. */
import type { Features } from '@codesync/shared';
import { expect, test } from '@playwright/test';
import { editor, editorText, inviteLink, type } from './helpers';

test.beforeEach(async ({ request }) => {
  const { guests } = (await (await request.get('/api/features')).json()) as Features;
  test.skip(!guests, 'guest accounts are off');
});

test('two guests edit together without signing up', async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await host.goto('/');
  await host.getByRole('button', { name: 'Continue as a guest' }).click();
  await host.getByRole('link', { name: /Stock checker/ }).click();
  await host.getByTitle('main.py', { exact: true }).click();
  await expect.poll(() => editorText(host)).toContain('low_stock');
  await expect(host.getByRole('button', { name: 'Run' })).toBeDisabled();
  await expect(host.getByText('Running code is turned off in this demo')).toBeVisible();

  const link = await inviteLink(host, 'can edit');
  const friend = await (await browser.newContext()).newPage();
  await friend.goto(link);
  await friend.getByRole('button', { name: 'Continue as a guest' }).click();
  await friend.getByRole('button', { name: 'Join project' }).click();
  await friend.getByTitle('main.py', { exact: true }).click();
  await expect.poll(() => editorText(friend)).toContain('low_stock');

  await type(friend, '# hello from a friend');
  await expect.poll(() => editorText(host)).toContain('# hello from a friend');
  await expect(editor(host).locator('.remote-cursor')).toHaveCount(1);
});
