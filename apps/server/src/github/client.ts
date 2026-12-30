import { MAX_FILE_CHARS, MAX_FILES, pathSchema, type VersionFile } from '@codesync/shared';
import { z } from 'zod';
import { badRequest, HttpError } from '../lib/errors.ts';

const treeSchema = z.object({
  truncated: z.boolean().optional(),
  tree: z.array(
    z.object({
      path: z.string(),
      type: z.string(),
      sha: z.string(),
      size: z.number().optional(),
    }),
  ),
});
const blobSchema = z.object({ content: z.string(), encoding: z.string() });
const shaSchema = z.object({ sha: z.string() });
const refSchema = z.object({ object: shaSchema });
const commitSchema = z.object({ sha: z.string(), tree: shaSchema });
const newCommitSchema = z.object({ sha: z.string(), html_url: z.string() });

export interface Imported {
  files: VersionFile[];
  /** Files left out because they are binary, too large, or have unsupported names. */
  skipped: number;
}

/**
 * Reads and writes one repository through GitHub's Git Data API.
 *
 * The token belongs to one request. It is never stored or logged.
 */
export class GitHubRepo {
  constructor(
    private readonly baseUrl: string,
    private readonly owner: string,
    private readonly repo: string,
    private readonly token?: string,
  ) {}

  async read(ref: string): Promise<Imported> {
    const tree = await this.call(
      'GET',
      `git/trees/${encodeURIComponent(ref)}?recursive=1`,
      treeSchema,
    );
    const blobs = tree.tree.filter((entry) => entry.type === 'blob');
    const usable = blobs.filter(
      ({ path, size }) => pathSchema.safeParse(path).success && (size ?? 0) <= MAX_FILE_CHARS,
    );
    if (tree.truncated || usable.length > MAX_FILES) {
      throw badRequest(`This repository has more than ${MAX_FILES} files`);
    }
    const files = await mapLimited(usable, 8, async ({ path, sha }) => {
      const blob = await this.call('GET', `git/blobs/${sha}`, blobSchema);
      const bytes = Buffer.from(blob.content, 'base64');
      // NUL never appears in source code and PostgreSQL text cannot hold it.
      return bytes.includes(0) ? null : { path, content: bytes.toString('utf8') };
    });
    const text = files.filter((file) => file !== null);
    return { files: text, skipped: blobs.length - text.length };
  }

  /** Add or update these files in one commit. Other files in the repository are left alone. */
  async commit(branch: string, message: string, files: VersionFile[]): Promise<string> {
    const ref = `heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
    const head = (await this.call('GET', `git/ref/${ref}`, refSchema)).object.sha;
    const base = await this.call('GET', `git/commits/${head}`, commitSchema);
    const tree = await this.call('POST', 'git/trees', shaSchema, {
      base_tree: base.tree.sha,
      tree: files.map(({ path, content }) => ({ path, content, mode: '100644', type: 'blob' })),
    });
    if (tree.sha === base.tree.sha) throw badRequest('That branch already has these files');
    const commit = await this.call('POST', 'git/commits', newCommitSchema, {
      message,
      tree: tree.sha,
      parents: [head],
    });
    // Not forced: if the branch moved meanwhile, GitHub refuses instead of losing commits.
    await this.call('PATCH', `git/refs/${ref}`, z.unknown(), { sha: commit.sha, force: false });
    return commit.html_url;
  }

  private async call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}/repos/${this.owner}/${this.repo}/${path}`;
    const response = await fetch(url, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'codesync-platform',
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new HttpError(502, 'GitHub could not be reached');
    });
    if (!response.ok) throw describe(response);
    return schema.parse(await response.json());
  }
}

function describe(response: Response): HttpError {
  if (response.headers.get('x-ratelimit-remaining') === '0') {
    return new HttpError(429, 'GitHub is rate limiting requests. Add a token or try again later');
  }
  switch (response.status) {
    case 401:
      return badRequest('GitHub did not accept that token');
    case 403:
      return badRequest('That token does not have access to this repository');
    case 404:
      return badRequest('Repository or branch not found. Private repositories need a token');
    case 409:
      return badRequest('That repository is empty. Add a first commit on GitHub');
    case 422:
      return badRequest('The branch changed or is protected. Try again or use another branch');
    default:
      return new HttpError(502, `GitHub returned an error (${response.status})`);
  }
}

async function mapLimited<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: limit }, lane));
  return results;
}
