import { expect, test } from '@playwright/test';
import { createFile, createProject, editor, expectText, inviteLink, signUp, type } from './helpers';

test('two people write and run a program together', async ({ browser }) => {
  const ada = await signUp(browser, 'Ada');
  await createProject(ada, 'Pair session');
  await createFile(ada, 'main.py');

  // The invitation survives creating an account on the way in.
  const lin = await signUp(browser, 'Lin', await inviteLink(ada, 'can edit'));
  await lin.getByRole('button', { name: 'Join project' }).click();
  await expect(lin.getByTestId('open-file')).toHaveText('main.py');
  const here = ada.getByRole('list', { name: 'People here now' });
  await expect(here.getByRole('listitem')).toHaveCount(2);

  await type(ada, 'print("one")\n');
  await expectText(lin, 'print("one")\n');
  await type(lin, 'print("two")\n');
  await expectText(ada, 'print("one")\nprint("two")\n');

  // Lin's cursor is drawn in Ada's editor.
  await expect(editor(ada).locator('.remote-cursor')).toHaveCount(1);

  // Undo takes back only your own typing.
  await editor(ada).click();
  await ada.keyboard.press('ControlOrMeta+z');
  await expectText(lin, 'print("two")\n');

  await ada.getByRole('button', { name: 'Run' }).click();
  for (const page of [ada, lin]) {
    await expect(page.getByTestId('run-status')).toHaveText('Finished');
    await expect(page.getByTestId('run-output')).toHaveText('two');
  }

  await lin.context().close();
  await expect(here.getByRole('listitem')).toHaveCount(1);

  // Everything is still there after a reload.
  await ada.reload();
  await expectText(ada, 'print("two")\n');
});

test('viewers can watch but not change anything', async ({ browser }) => {
  const owner = await signUp(browser, 'Owner');
  await createProject(owner, 'Read only');
  await createFile(owner, 'main.js');
  await type(owner, 'console.log(1)');

  const viewer = await signUp(browser, 'Viewer', await inviteLink(owner, 'can view'));
  await viewer.getByRole('button', { name: 'Join project' }).click();
  await expectText(viewer, 'console.log(1)');
  await expect(viewer.getByText('View only')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Run' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'New file' })).toHaveCount(0);
  await editor(viewer).click();
  await viewer.keyboard.type('nope');
  await expectText(viewer, 'console.log(1)');

  // A promotion takes effect without reloading.
  await owner.getByRole('button', { name: 'Share' }).click();
  await owner.getByLabel('Access for Viewer').selectOption('editor');
  await owner.getByRole('button', { name: 'Close' }).click();
  await expect(viewer.getByRole('button', { name: 'Run' })).toBeVisible();
  await type(viewer, ' // hi');
  await expectText(owner, 'console.log(1) // hi');
});

test('typing continues while offline and is sent afterwards', async ({ browser }) => {
  const page = await signUp(browser, 'Solo');
  await createProject(page, 'Train ride');
  await createFile(page, 'notes.md');
  await type(page, 'before');
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expectText(other, 'before');

  // Chrome keeps open sockets when a page goes offline, so drop them as a tunnel would.
  await page.routeWebSocket(/\/ws\//, (socket) => socket.close({ code: 3000 }));
  await page.reload();
  await expect(page.getByText('Reconnecting.')).toBeVisible();
  await type(page, 'offline ');
  await page.unrouteAll();
  await page.routeWebSocket(/\/ws\//, (socket) => void socket.connectToServer());
  await expect.poll(() => other.locator('.view-line').first().textContent()).toContain('offline');
});
