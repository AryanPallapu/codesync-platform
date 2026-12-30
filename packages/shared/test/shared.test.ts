import { describe, expect, it } from 'vitest';
import {
  hasRole,
  pathSchema,
  pathsConflict,
  PRESENCE_COLORS,
  presenceColor,
  registerSchema,
  runnableLanguage,
} from '../src/index.ts';

describe('pathSchema', () => {
  it.each(['main.py', 'src/app/Main.java', '.github/ci.yml', 'my notes.txt', 'a..b'])(
    'accepts %s',
    (path) => expect(pathSchema.parse(path)).toBe(path),
  );

  it.each([
    '',
    '/etc/passwd',
    '../up.py',
    'a/../b',
    'a//b',
    'a/',
    './a',
    'a\\b',
    'a\nb',
    'a/ b',
    '$(id)',
    '.git/config',
    'x'.repeat(201),
  ])('rejects %j', (path) => expect(pathSchema.safeParse(path).success).toBe(false));
});

it('detects paths that cannot coexist', () => {
  expect(pathsConflict('a', 'a')).toBe(true);
  expect(pathsConflict('a', 'a/b.py')).toBe(true);
  expect(pathsConflict('a/b.py', 'a')).toBe(true);
  expect(pathsConflict('a', 'ab')).toBe(false);
});

it('orders roles', () => {
  expect(hasRole('owner', 'editor')).toBe(true);
  expect(hasRole('editor', 'editor')).toBe(true);
  expect(hasRole('viewer', 'editor')).toBe(false);
});

it('recognises runnable files', () => {
  expect(runnableLanguage('src/Main.java')).toBe('java');
  expect(runnableLanguage('A.PY')).toBe('python');
  expect(runnableLanguage('README')).toBeNull();
  expect(runnableLanguage('notes.md')).toBeNull();
});

it('gives each person a stable colour', () => {
  expect(presenceColor('abc')).toBe(presenceColor('abc'));
  expect(PRESENCE_COLORS).toContain(presenceColor(''));
});

it('normalises email and requires a long password', () => {
  const input = { name: 'A', email: 'ME@Example.com', password: '1234567890' };
  expect(registerSchema.parse(input).email).toBe('me@example.com');
  expect(registerSchema.safeParse({ ...input, password: 'short' }).success).toBe(false);
});
