/** Error whose message can be shown as it is. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = void>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError(0, 'You appear to be offline. Check your connection and try again');
  });
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const { message } = (data ?? {}) as { message?: string };
    throw new ApiError(response.status, message ?? 'The server did not respond. Try again');
  }
  return data as T;
}

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Try again';

/** Where to open a project's socket. In development it bypasses Next.js. */
export function roomUrl(projectId: string): string {
  const base = process.env.NEXT_PUBLIC_WS_URL ?? window.location.origin.replace(/^http/, 'ws');
  return `${base}/ws/projects/${projectId}`;
}
