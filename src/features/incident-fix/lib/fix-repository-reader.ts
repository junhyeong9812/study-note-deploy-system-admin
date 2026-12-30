/** 대상 저장소 읽기(GitHub REST API · GET 만). 순수 — 토큰 · 네트워크 · 시계 신호는 부르는 쪽이 준다. App 의 토큰을 쓰지 않는다.
 * - 파일의 내용은 읽기 목록(readablePaths)의 것만 읽는다. 읽은 바이트의 git 해시가 트리의 해시와 같고 엄격한 UTF-8 일 때만 받는다
 *   — 느슨하게 읽으면 고치지 않은 바이트가 바뀌어 올라간다.
 * - 한 묶음 = 이 읽기 하나의 수명이다. 첫 호출부터 BATCH_TIMEOUT_MILLISECONDS 가 지나면 남은 호출도 끊는다(nginx 의 30초 안에 화면이 나가게). 요청마다 새로 만든다.
 * - 실패는 고정 낱말만 — GitHub 의 글과 예외의 글을 싣지 않는다. */
import { createHash } from "node:crypto";
import type { FetchLike, TimeoutSignalFactory } from "@/features/auth/lib/types";
import { GITHUB_ACCEPT, GITHUB_WEB_ORIGIN_PREFIX } from "@/features/deploy-detail/lib/github-client";
import type { GitHubRepository } from "@/features/deploy-detail/lib/github-repository";
import { readablePaths, type FixProfile, type TreeEntry } from "@/features/incident-fix/lib/fix-profile";
import { isRecord, upstreamUrl } from "@/shared/lib/upstream-fetch";

export type ReadFailureReason = "source_unavailable" | "rate_limited" | "source_unreadable";
export type Read<Value> = { ok: true; value: Value } | { ok: false; reason: ReadFailureReason };

export interface RepositorySnapshot {
  commit: string;
  tree: string;
  entries: TreeEntry[];
  /** 읽기 목록의 경로 → 내용(글자 차례) */
  files: ReadonlyMap<string, string>;
}

export interface PullRequestLink {
  number: number;
  url: string;
}

export interface PullRequestView extends PullRequestLink {
  state: "open" | "closed" | "merged";
  draft: boolean;
  headCommit: string;
  /** GitHub 이 아직 계산하지 못했으면 null */
  mergeable: boolean | null;
}

export type TestCheckState = "waiting" | "running" | "passed" | "failed" | "missing";

export interface FixRepositoryReader {
  mainCommit(): Promise<Read<string>>;
  /** 읽기 목록의 파일만 내용을 읽는다 */
  snapshot(commit: string): Promise<Read<RepositorySnapshot>>;
  /** 내용 없이 */
  entries(commit: string): Promise<Read<TreeEntry[]>>;
  openPullRequest(branchPrefix: string): Promise<Read<PullRequestLink | null>>;
  pullRequest(number: number): Promise<Read<PullRequestView>>;
  testCheck(commit: string): Promise<Read<TestCheckState>>;
}

/** 프로세스가 함께 쓰는 기억. 열쇠가 내용의 해시 · 커밋이라 낡지 않는다. */
export interface FixRepositoryCache {
  blobs: Map<string, string>;
  snapshots: Map<string, RepositorySnapshot>;
}

export function createFixRepositoryCache(): FixRepositoryCache {
  return { blobs: new Map(), snapshots: new Map() };
}

export interface FixRepositoryReaderOptions {
  /** 끝의 / 허용 */
  baseUrl: string;
  /** 읽기 전용 GITHUB_TOKEN. 빈 글이면 자격 없이 부른다 */
  token: string;
  repository: GitHubRepository;
  profile: FixProfile;
  fetch: FetchLike;
  timeoutSignal?: TimeoutSignalFactory;
  /** 없으면 이 읽기만의 기억 */
  cache?: FixRepositoryCache;
}

export const FIX_GITHUB_API_VERSION = "2026-03-10";
export const FIX_GITHUB_CALL_TIMEOUT_MILLISECONDS = 10_000;
export const FIX_GITHUB_BATCH_TIMEOUT_MILLISECONDS = 15_000;
const BLOB_CACHE_LIMIT = 100;
const SNAPSHOT_CACHE_LIMIT = 4;
const PARALLEL_BLOB_READS = 5;
const PULL_REQUEST_PAGE_SIZE = 100;
const TEST_CHECK_NAME = "test";
/** 검사를 낸 곳 — GitHub Actions. 다른 App 이 같은 이름으로 낸 검사는 세지 않는다. */
const GITHUB_ACTIONS_APP_ID = 15_368;
const OBJECT_SHA = /^[0-9a-f]{40}$/;

const UNAVAILABLE: { ok: false; reason: ReadFailureReason } = { ok: false, reason: "source_unavailable" };
const UNREADABLE: { ok: false; reason: ReadFailureReason } = { ok: false, reason: "source_unreadable" };

function remember<Value>(cache: Map<string, Value>, key: string, value: Value, limit: number): void {
  cache.delete(key);
  cache.set(key, value);
  for (const oldest of cache.keys()) {
    if (cache.size <= limit) return;
    cache.delete(oldest);
  }
}

function isObjectSha(value: unknown): value is string {
  return typeof value === "string" && OBJECT_SHA.test(value);
}

function treeEntriesOf(json: unknown): TreeEntry[] | null {
  if (!isRecord(json) || json.truncated !== false || !Array.isArray(json.tree)) return null;
  const entries: TreeEntry[] = [];
  for (const row of json.tree as unknown[]) {
    if (!isRecord(row) || typeof row.path !== "string" || typeof row.mode !== "string" || typeof row.type !== "string" || !isObjectSha(row.sha)) return null;
    entries.push({ path: row.path, mode: row.mode, type: row.type, sha: row.sha });
  }
  return entries;
}

function blobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

/** blob 응답 → 글. 해시가 다르거나 UTF-8 이 아니면 null. 다시 인코딩한 것의 해시를 보므로, 받은 바이트가 다른 것과 읽다가 바뀐 것이 함께 걸린다. */
function blobTextOf(json: unknown, sha: string): string | null {
  if (!isRecord(json) || json.encoding !== "base64" || typeof json.content !== "string") return null;
  const bytes = Buffer.from(json.content, "base64");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  return blobSha(Buffer.from(text, "utf8")) === sha ? text : null;
}

function pullRequestLinkOf(row: Record<string, unknown>): PullRequestLink | null {
  const { number, html_url: url } = row;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0 || typeof url !== "string" || !url.startsWith(GITHUB_WEB_ORIGIN_PREFIX)) return null;
  return { number, url };
}

function pullRequestViewOf(json: unknown): PullRequestView | null {
  if (!isRecord(json) || !isRecord(json.head) || !isObjectSha(json.head.sha) || typeof json.draft !== "boolean") return null;
  const link = pullRequestLinkOf(json);
  if (link === null || (json.state !== "open" && json.state !== "closed")) return null;
  return {
    ...link, state: json.merged === true ? "merged" : json.state, draft: json.draft, headCommit: json.head.sha,
    mergeable: typeof json.mergeable === "boolean" ? json.mergeable : null,
  };
}

function testCheckOf(json: unknown): TestCheckState | null {
  if (!isRecord(json) || !Array.isArray(json.check_runs)) return null;
  const runs = (json.check_runs as unknown[]).filter(isRecord)
    .filter((run) => run.name === TEST_CHECK_NAME && isRecord(run.app) && run.app.id === GITHUB_ACTIONS_APP_ID);
  if (runs.length === 0) return "missing";
  const newest = runs.reduce((left, right) => (Number(right.id) > Number(left.id) ? right : left));   // 다시 돌린 검사는 번호가 크다
  if (newest.status === "in_progress") return "running";
  if (newest.status !== "completed") return "waiting";
  return newest.conclusion === "success" ? "passed" : "failed";
}

export function createFixRepositoryReader(options: FixRepositoryReaderOptions): FixRepositoryReader {
  const { repository, profile } = options;
  const cache = options.cache ?? createFixRepositoryCache();
  const timeoutSignal = options.timeoutSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  const repositoryPath = `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
  // GitHub 은 바깥이다 — 호출자 머리글과 추적 ID 를 싣지 않는다
  const headers: Record<string, string> = { Accept: GITHUB_ACCEPT, "X-GitHub-Api-Version": FIX_GITHUB_API_VERSION };
  if (options.token.length > 0) headers.Authorization = `Bearer ${options.token}`;
  let batchSignal: AbortSignal | null = null;

  async function get(path: string, parameters: [string, string][] = []): Promise<Read<unknown>> {
    batchSignal ??= timeoutSignal(FIX_GITHUB_BATCH_TIMEOUT_MILLISECONDS);
    if (batchSignal.aborted) return UNAVAILABLE;
    try {
      const response = await options.fetch(upstreamUrl(options.baseUrl, `${repositoryPath}${path}`, parameters), {
        method: "GET", headers, redirect: "manual", cache: "no-store",
        signal: AbortSignal.any([batchSignal, timeoutSignal(FIX_GITHUB_CALL_TIMEOUT_MILLISECONDS)]),
      });
      const text = await response.text();
      if (response.status === 200) return { ok: true, value: JSON.parse(text) as unknown };
      const isLimited = response.status === 429
        || (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
      return isLimited ? { ok: false, reason: "rate_limited" } : UNAVAILABLE;
    } catch {
      return UNAVAILABLE;
    }
  }

  async function getParsed<Value>(path: string, parse: (json: unknown) => Value | null, parameters: [string, string][] = []): Promise<Read<Value>> {
    const response = await get(path, parameters);
    if (!response.ok) return response;
    const value = parse(response.value);
    return value === null ? UNAVAILABLE : { ok: true, value };
  }

  async function treeOf(commit: string): Promise<Read<{ tree: string; entries: TreeEntry[] }>> {
    if (!OBJECT_SHA.test(commit)) return UNAVAILABLE;
    const tree = await getParsed(`/git/commits/${commit}`, (json) => (isRecord(json) && isRecord(json.tree) && isObjectSha(json.tree.sha) ? json.tree.sha : null));
    if (!tree.ok) return tree;
    const entries = await getParsed(`/git/trees/${tree.value}`, treeEntriesOf, [["recursive", "1"]]);
    return entries.ok ? { ok: true, value: { tree: tree.value, entries: entries.value } } : entries;
  }

  async function blob(sha: string): Promise<Read<string>> {
    const known = cache.blobs.get(sha);
    if (known !== undefined) return { ok: true, value: known };
    const response = await get(`/git/blobs/${sha}`);
    if (!response.ok) return response;
    const text = blobTextOf(response.value, sha);
    if (text === null) return UNREADABLE;
    remember(cache.blobs, sha, text, BLOB_CACHE_LIMIT);
    return { ok: true, value: text };
  }

  /** 읽기 목록의 파일을 몇 개씩 나란히. 하나라도 실패하면 더 부르지 않는다. */
  async function readFiles(entries: readonly TreeEntry[]): Promise<Read<Map<string, string>>> {
    const shaByPath = new Map(entries.map(({ path, sha }) => [path, sha]));
    const paths = readablePaths(profile, entries);
    const contents = new Map<string, string>();
    const waiting = [...paths];
    let failure: { ok: false; reason: ReadFailureReason } | null = null;
    const readNext = async (): Promise<void> => {
      for (let path = waiting.shift(); path !== undefined && failure === null; path = waiting.shift()) {
        const content = await blob(shaByPath.get(path)!);
        if (content.ok) contents.set(path, content.value);
        else failure ??= content;
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_BLOB_READS }, readNext));
    return failure ?? { ok: true, value: new Map(paths.map((path) => [path, contents.get(path)!])) };
  }

  return {
    mainCommit() {
      return getParsed("/git/ref/heads/main", (json) => (isRecord(json) && isRecord(json.object) && isObjectSha(json.object.sha) ? json.object.sha : null));
    },

    async snapshot(commit) {
      const key = `${repository.owner}/${repository.name}@${commit}`;
      const known = cache.snapshots.get(key);
      if (known !== undefined) return { ok: true, value: known };
      const tree = await treeOf(commit);
      if (!tree.ok) return tree;
      const files = await readFiles(tree.value.entries);
      if (!files.ok) return files;
      const snapshot: RepositorySnapshot = { commit, ...tree.value, files: files.value };
      remember(cache.snapshots, key, snapshot, SNAPSHOT_CACHE_LIMIT);
      return { ok: true, value: snapshot };
    },

    async entries(commit) {
      const tree = await treeOf(commit);
      return tree.ok ? { ok: true, value: tree.value.entries } : tree;
    },

    async openPullRequest(branchPrefix) {
      const fullName = `${repository.owner}/${repository.name}`.toLowerCase();
      const response = await getParsed("/pulls", (json) => (Array.isArray(json) && json.every(isRecord) ? json : null),
        [["state", "open"], ["base", "main"], ["per_page", String(PULL_REQUEST_PAGE_SIZE)]]);
      if (!response.ok) return response;
      const ours = response.value.find(({ head }) => isRecord(head) && typeof head.ref === "string" && head.ref.startsWith(branchPrefix)
        && isRecord(head.repo) && typeof head.repo.full_name === "string" && head.repo.full_name.toLowerCase() === fullName);   // 남의 갈래(fork)에서 이름만 흉내 낸 것은 세지 않는다
      if (ours !== undefined) {
        const link = pullRequestLinkOf(ours);
        return link === null ? UNAVAILABLE : { ok: true, value: link };
      }
      return response.value.length >= PULL_REQUEST_PAGE_SIZE ? UNAVAILABLE : { ok: true, value: null };   // 꽉 찼으면 다 보지 못했다
    },

    pullRequest(number) {
      return getParsed(`/pulls/${number}`, pullRequestViewOf);
    },

    async testCheck(commit) {
      if (!OBJECT_SHA.test(commit)) return UNAVAILABLE;
      return getParsed(`/commits/${commit}/check-runs`, testCheckOf, [["check_name", TEST_CHECK_NAME]]);
    },
  };
}
