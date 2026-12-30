/** Serve Monaco from our own origin instead of a CDN. */
import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const source = join(dirname(require.resolve('monaco-editor/package.json')), 'min', 'vs');
const target = join(import.meta.dirname, '..', 'public', 'monaco', 'vs');
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
