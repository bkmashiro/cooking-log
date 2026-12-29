import type { Env, Locale } from './types';

export interface GitTreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
}

export interface FileCommitInput {
  path: string;
  content: string;
}

export interface CommitResult {
  sha: string;
  url: string;
  files: string[];
}

export class GitHubApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

export interface GitHubClient {
  listDishEntries(): Promise<Map<string, Set<string>>>;
  batchGetFiles(paths: string[]): Promise<Map<string, string>>;
  getFile(path: string): Promise<string | null>;
  commitFiles(files: FileCommitInput[], message: string): Promise<CommitResult>;
}

function decodeBase64Utf8(base64: string): string {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function createGitHubClient(env: Env): GitHubClient {
  const owner = env.GITHUB_OWNER || 'bkmashiro';
  const repo = env.GITHUB_REPO || 'cooking-log';
  const branch = env.GITHUB_BRANCH || 'main';
  const apiBase = `https://api.github.com/repos/${owner}/${repo}`;

  const headers = (extra?: Record<string, string>): Record<string, string> => ({
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'cooking-log-mcp-worker/1.0',
    ...extra,
  });

  async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, {
      ...init,
      headers: headers(init?.headers as Record<string, string> | undefined),
    });
    if (!res.ok) {
      // Drain body without returning raw upstream content to clients
      await res.text().catch(() => '');
      throw new GitHubApiError(res.status, `Upstream GitHub API request failed (HTTP ${res.status}).`);
    }
    return (await res.json()) as T;
  }

  return {
    async listDishEntries(): Promise<Map<string, Set<string>>> {
      const data = await apiJson<{ tree: GitTreeItem[] }>(
        `${apiBase}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      );
      const map = new Map<string, Set<string>>();
      for (const item of data.tree) {
        if (item.type !== 'blob' || !item.path.startsWith('dishes/')) continue;
        const parts = item.path.split('/');
        if (parts.length !== 3) continue;
        const [, slug, filename] = parts;
        let files = map.get(slug);
        if (!files) {
          files = new Set<string>();
          map.set(slug, files);
        }
        files.add(filename);
      }
      return map;
    },

    async batchGetFiles(paths: string[]): Promise<Map<string, string>> {
      const result = new Map<string, string>();
      if (paths.length === 0) return result;

      // Batch up to 80 files per GraphQL query to stay well under Cloudflare
      // Workers' 50-subrequest limit even with hundreds of dishes.
      const CHUNK_SIZE = 80;
      for (let offset = 0; offset < paths.length; offset += CHUNK_SIZE) {
        const chunk = paths.slice(offset, offset + CHUNK_SIZE);
        const fields = chunk
          .map((p, idx) => {
            const expr = JSON.stringify(`${branch}:${p}`);
            return `f${idx}: object(expression: ${expr}) { ... on Blob { text } }`;
          })
          .join('\n');

        const query = `query($owner: String!, $repo: String!) {
          repository(owner: $owner, name: $repo) {
            ${fields}
          }
        }`;

        const resp = await apiJson<{
          data?: { repository?: Record<string, { text?: string } | null> };
          errors?: Array<{ message: string }>;
        }>('https://api.github.com/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables: { owner, repo } }),
        });

        if (resp.errors && resp.errors.length > 0 && !resp.data?.repository) {
          throw new GitHubApiError(502, 'Upstream GitHub GraphQL request failed.');
        }

        const repoObj = resp.data?.repository ?? {};
        chunk.forEach((p, idx) => {
          const text = repoObj[`f${idx}`]?.text;
          if (typeof text === 'string') {
            result.set(p, text);
          }
        });
      }

      return result;
    },

    async getFile(path: string): Promise<string | null> {
      const encodedPath = path.split('/').map(encodeURIComponent).join('/');
      const res = await fetch(
        `${apiBase}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`,
        { headers: headers() },
      );
      if (res.status === 404) return null;
      if (!res.ok) {
        await res.text().catch(() => '');
        throw new GitHubApiError(res.status, `Upstream GitHub API request failed (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as { content?: string; encoding?: string };
      if (!data.content) return null;
      return decodeBase64Utf8(data.content);
    },

    async commitFiles(files: FileCommitInput[], message: string): Promise<CommitResult> {
      if (files.length === 0) {
        throw new Error('No files to commit.');
      }

      // 1. Resolve current branch HEAD
      const ref = await apiJson<{ object: { sha: string } }>(
        `${apiBase}/git/ref/heads/${encodeURIComponent(branch)}`,
      );
      const baseCommitSha = ref.object.sha;

      // 2. Get base tree SHA
      const baseCommit = await apiJson<{ tree: { sha: string } }>(
        `${apiBase}/git/commits/${baseCommitSha}`,
      );
      const baseTreeSha = baseCommit.tree.sha;

      // 3. Create blobs in parallel
      const treeEntries = await Promise.all(
        files.map(async (file) => {
          const blob = await apiJson<{ sha: string }>(`${apiBase}/git/blobs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: file.content, encoding: 'utf-8' }),
          });
          return {
            path: file.path,
            mode: '100644' as const,
            type: 'blob' as const,
            sha: blob.sha,
          };
        }),
      );

      // 4. Create new tree
      const newTree = await apiJson<{ sha: string }>(`${apiBase}/git/trees`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
      });

      // 5. Create commit
      const newCommit = await apiJson<{ sha: string; html_url: string }>(`${apiBase}/git/commits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          tree: newTree.sha,
          parents: [baseCommitSha],
        }),
      });

      // 6. Fast-forward branch ref
      await apiJson(`${apiBase}/git/refs/heads/${encodeURIComponent(branch)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: newCommit.sha, force: false }),
      });

      return {
        sha: newCommit.sha,
        url: newCommit.html_url ?? `https://github.com/${owner}/${repo}/commit/${newCommit.sha}`,
        files: files.map((f) => f.path),
      };
    },
  };
}

export function extractLocalesFromFiles(files: Set<string>): Locale[] {
  const locales: Locale[] = [];
  if (files.has('zh.md')) locales.push('zh');
  if (files.has('en.md')) locales.push('en');
  if (files.has('ja.md')) locales.push('ja');
  return locales;
}
