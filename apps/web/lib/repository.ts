/** Accepts "owner/name" and the address copied from the browser. */
export function parseRepository(value: string): { owner: string; repo: string } | null {
  const match =
    /^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      value.trim(),
    );
  return match ? { owner: match[1]!, repo: match[2]! } : null;
}
