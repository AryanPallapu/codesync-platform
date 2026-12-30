import type { VersionFile } from '@codesync/shared';

const BLOCK = 512;

/**
 * Build a minimal POSIX tar archive.
 *
 * Paths have already passed `pathSchema`: relative, ASCII, no "..", at most 200 characters.
 */
export function createTar(files: VersionFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const { path, content } of files) {
    const body = Buffer.from(content, 'utf8');
    parts.push(header(path, body.length), body);
    parts.push(Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

function header(path: string, size: number): Buffer {
  const { name, prefix } = splitPath(path);
  const block = Buffer.alloc(BLOCK);
  const octal = (value: number, width: number) => value.toString(8).padStart(width - 1, '0');
  block.write(name, 0);
  block.write(octal(0o644, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(0, 12), 136);
  block.write(' '.repeat(8), 148); // The checksum counts itself as spaces.
  block.write('0', 156);
  block.write('ustar\0' + '00', 257);
  block.write(prefix, 345);
  const checksum = block.reduce((sum, byte) => sum + byte, 0);
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** The format stores 100 characters of name, plus up to 155 of leading folders. */
function splitPath(path: string): { name: string; prefix: string } {
  if (path.length <= 100) return { name: path, prefix: '' };
  const slash = path.indexOf('/', path.length - 101);
  if (slash === -1 || slash > 155) throw new Error(`Path cannot be archived: ${path}`);
  return { name: path.slice(slash + 1), prefix: path.slice(0, slash) };
}
