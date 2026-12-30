import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createTar } from '../src/tar.ts';

describe('createTar', () => {
  it('is readable by the system tar, including long paths and UTF-8 text', () => {
    const long = `${'folder/'.repeat(20)}main.py`;
    const files = [
      { path: 'a.py', content: 'print("héllo")\n' },
      { path: 'empty.txt', content: '' },
      { path: long, content: 'x'.repeat(1500) },
    ];
    const archive = createTar(files);
    const names = execFileSync('tar', ['-t'], { input: archive }).toString().trim().split('\n');
    expect(names).toEqual(files.map((f) => f.path));
    for (const { path, content } of files) {
      const text = execFileSync('tar', ['-xO', path], { input: archive }).toString();
      expect(text).toBe(content);
    }
  });

  it('refuses a name the format cannot hold instead of truncating it', () => {
    expect(() => createTar([{ path: 'x'.repeat(150), content: '' }])).toThrow('cannot be archived');
  });
});
