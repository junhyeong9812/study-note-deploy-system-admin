/** 테스트 전용 — 수정 제안의 만들기와 화면을 바깥에서 본다: 요청을 넣고, 무엇이 나갔고(가짜 GitHub · 이 컴퓨터의 실행 자리 HTTP 서버) 무엇이 저장됐고(가짜 Redis) 무엇이 보이는지.
 * 계약에 이름이 없어 이 파일이 정한 것은 "정한 이름" 한 곳에 모았다 — 다르면 여기만 고친다.
 * 실행 자리는 진짜 HTTP 서버다(127.0.0.1). 이 호출은 전역 fetch 로 하면 안 되므로, 전역 fetch 로 닿으면 violations 에 남는다.
 * 비밀값은 모두 지어낸 것이다. */
import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, vi } from "vitest";
import { SESSION_COOKIE_NAME, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { GITHUB_REPOSITORY_NAMES, GITHUB_REPOSITORY_OWNER } from "@/features/deploy-detail/lib/github-repository";
import {
  FAKE_CLAUDE_RUNNER_CALL_SECRET, FAKE_LOG_REDIS_URL, FakeIoRedis, SHARED_FAKE_REDIS_STATE, resetFakeRedisState,
} from "@/features/incident-analysis/lib/analysis-test-fakes";
import { incidentAnalysisKeys, type StoredAnalysisAttempt } from "@/features/incident-analysis/lib/incident-analysis-service";
import { FIX_PROFILES } from "@/features/incident-fix/lib/fix-profile";
import { incidentHash } from "@/features/incident-fix/lib/fix-publication";
import { LLM_BASE_PATHS, VALIDATE_PATH, llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";
import { deployIncidentId, errorLogsIncidentId, monitorIncidentId } from "@/features/incidents/lib/incident-id";
import {
  MINUTE, NOW, deploymentRow, deploymentsBody, iso, latestBody, latestServerRow, logRow, logsBody, monitorsBody,
} from "@/features/incidents/lib/incidents-test-fakes";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_BACKEND_URL, FAKE_DEPLOY_MASTER_URL, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, UPSTREAM_RAW_MARKER,
  createRoutedFetch, headersOf, jsonBody,
} from "@/shared/lib/upstream-test-fakes";

// ── 정한 이름(계약에 글자가 없거나 하나로 정해지지 않은 것) ─────────────────

/** 빌드 때가 아니라 실행할 때 찾는다 — 아직 없는 파일이어도 이 파일을 읽을 수 있게. */
const PAGE_MODULE = "@/app/incidents/fix/page";
const ROUTE_MODULE = "@/app/api/incidents/fix/route";
/** 프로세스에 하나인 것을 globalThis 의 Symbol.for("….incident-fix…") 에 둔다고 본다(분석과 같은 방식). 사례마다 지운다. */
const PROCESS_HOLDER_PATTERN = /incident-fix/;
/** 읽을 수 없는 기록을 알리는 글 */
export const UNREADABLE_TEXT = /읽지 못|읽을 수 없/;
/** GitHub 을 읽지 못한 까닭으로 받아들이는 낱말 */
export const UNREADABLE_SOURCE_WORDS = ["source_unavailable", "source_unreadable", "rate_limited"] as const;

export const FIX_PAGE_PATH = "/incidents/fix";
export const FIX_START_PATH = "/api/incidents/fix";
export const FIX_LOCK_MILLISECONDS = 420_000;
export const FIX_RETENTION_MILLISECONDS = 30 * 24 * 60 * MINUTE;

// ── 문제 · 표식 ──────────────────────────────────────────

export const LLM_ERRORS = errorLogsIncidentId("llm");
export const BACKEND_ERRORS = errorLogsIncidentId("backend");
export const LLM_MONITOR = monitorIncidentId("llm");
export const LLM_DEPLOY = deployIncidentId("llm", "req-llm-failed-1");
export const LLM_DEPLOY_FAILED_AT = NOW - 30 * 60 * MINUTE;
export const HASH = incidentHash(FAKE_SIGNING_KEY, LLM_ERRORS);
export const NEW_TEST_PATH = `wrapper/src/test/test_incident_${HASH}.py`;

export const CAUSE_MARK = "원인표식K1";
export const REMEDY_MARK = "대처표식K2";
export const EVIDENCE_MARK = "근거표식K3 연결 풀이 열두 번 비었다는 줄이 되풀이된다";
export const REASON_MARK = "까닭표식K4";
export const EDIT_MARK = "edit_mark_k5";
export const TEST_MARK = "test_mark_k6";

export const FAKE_GITHUB_TOKEN = "fake-github-token-marker-f91";
export const FAKE_FIX_APP_KEY = "fake-fix-app-key-marker-f92";
export const APP_SETTING_NAMES = ["FIX_GITHUB_APP_ID", "FIX_GITHUB_INSTALLATION_ID", "FIX_GITHUB_PRIVATE_KEY_BASE64"] as const;

// ── 요청의 틀 ────────────────────────────────────────────

export const cookieJar = new Map<string, string>();

export function nextHeadersMock() {
  return {
    cookies: async () => ({
      get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
      has: (name: string) => cookieJar.has(name),
      getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
    }),
    headers: async () => new Headers(),
  };
}

export function nextNavigationMock() {
  return { redirect: (location: string) => { throw new Error(`redirect:${location}`); } };
}

/** 참을 돌려준 명령만 거부한다(이름 · 열쇠 · 값) — Redis 전체의 멈춤은 SHARED_FAKE_REDIS_STATE.down. */
export const redisFault: { rejects: ((command: string, key: string, value: string) => boolean) | null } = { rejects: null };

class FaultyIoRedis extends FakeIoRedis {
  override async set(key: string, value: string, mode: "PX", milliseconds: number, condition?: "NX"): Promise<"OK" | null> {
    if (redisFault.rejects?.("set", key, value)) throw new Error("connect ECONNREFUSED redis.example.test:6379");
    return super.set(key, value, mode, milliseconds, condition);
  }

  override async lpush(key: string, value: string): Promise<number> {
    if (redisFault.rejects?.("lpush", key, value)) throw new Error("connect ECONNREFUSED redis.example.test:6379");
    return super.lpush(key, value);
  }
}

export function ioredisMock() {
  return { default: FaultyIoRedis, Redis: FaultyIoRedis };
}

/** 참이 될 때까지 실제 시간으로 기다린다 — vi.waitFor 는 가짜 Date 를 함께 밀어 시각의 경계를 흔든다. */
export async function until(isDone: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    if (isDone()) return;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  throw new Error(`기다렸지만 되지 않았다: ${what}`);
}

// ── 가짜 GitHub ──────────────────────────────────────────

export interface RepositoryFile {
  content: string | Buffer;
  mode?: string;
  type?: string;
  /** 내용과 무관하게 정한 해시(내용을 읽으면 안 되는 파일) */
  sha?: string;
}

export interface PullRequestFixture {
  number: number;
  headRef: string;
  headSha?: string;
  /** 머리의 저장소(기본은 우리 저장소) */
  headRepository?: string;
  state?: "open" | "closed";
  merged?: boolean;
  mergeable?: boolean | null;
}

export const REPOSITORY_NAME = `${GITHUB_REPOSITORY_OWNER}/${GITHUB_REPOSITORY_NAMES.llm}`;
const GITHUB_ORIGIN = "https://api.github.com";

function sha1(text: string | Buffer): string {
  return createHash("sha1").update(text).digest("hex");
}

export function blobSha(content: string | Buffer): string {
  const bytes = Buffer.from(content);
  return sha1(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]));
}

/** 고칠 줄 앞에 일곱 줄 · 뒤에 여섯 줄. */
export const TARGET_LINE = "TIMEOUT_SECONDS = 5";
export const LINES_BEFORE = Array.from({ length: 7 }, (_unused, index) => `BEFORE_${index} = ${index}`);
export const LINES_AFTER = Array.from({ length: 6 }, (_unused, index) => `AFTER_${index} = ${index}`);
export const VALIDATE_CONTENT = `${[...LINES_BEFORE, TARGET_LINE, ...LINES_AFTER].join("\n")}\n`;

/** llm 의 기준 트리 — 파일마다 내용이 달라 해시로 어느 파일을 읽었는지 안다. */
export function baseRepository(changes: Record<string, RepositoryFile | null> = {}): Record<string, RepositoryFile> {
  const files: Record<string, RepositoryFile> = {};
  for (const path of [...LLM_BASE_PATHS, "wrapper/run_tests.py"]) files[path] = { content: `# ${path}\n` };
  files[VALIDATE_PATH] = { content: VALIDATE_CONTENT };
  for (const [path, sha] of Object.entries(llmProfile().githubBlobs)) files[path] = { content: "", sha };
  for (const [path, file] of Object.entries(changes)) {
    if (file === null) delete files[path];
    else files[path] = file;
  }
  return files;
}

let commitSequence = 0;

export class FakeGitHub {
  main = "";
  truncated = false;
  pulls: PullRequestFixture[] = [];
  checkRuns: Record<string, unknown>[] = [];
  /** 답을 바꾼다 — null 이면 원래대로 */
  respond: ((path: string) => Response | null) | null = null;
  readonly calls: { path: string; search: string; headers: Headers; redirect: RequestRedirect | undefined }[] = [];
  readonly blobReads: string[] = [];
  maximumConcurrentBlobReads = 0;
  private concurrentBlobReads = 0;
  private readonly commits = new Map<string, string>();
  private readonly trees = new Map<string, Record<string, RepositoryFile>>();
  private readonly blobs = new Map<string, { path: string; bytes: Buffer }>();

  /** 새 커밋을 만들어 main 으로 둔다. 커밋의 해시는 부를 때마다 다르다(앞 사례가 기억한 것과 섞이지 않게). */
  push(files: Record<string, RepositoryFile>): string {
    commitSequence += 1;
    const tree = sha1(`tree ${commitSequence}`);
    const commit = sha1(`commit ${commitSequence}`);
    this.commits.set(commit, tree);
    this.trees.set(tree, files);
    for (const [path, file] of Object.entries(files)) if (file.sha === undefined) this.blobs.set(blobSha(file.content), { path, bytes: Buffer.from(file.content) });
    this.main = commit;
    return commit;
  }

  handle(url: URL, init: RequestInit): Response | Promise<Response> {
    const prefix = `/repos/${REPOSITORY_NAME}`;
    const path = url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : url.pathname;
    this.calls.push({ path, search: url.search, headers: headersOf(init), redirect: init.redirect });
    if ((init.method ?? "GET").toUpperCase() !== "GET") throw violation(`GitHub 에 쓰려 했다: ${init.method} ${path}`);
    const replaced = this.respond?.(path) ?? null;
    if (replaced !== null) return replaced;
    if (path === "/git/ref/heads/main") return jsonBody({ ref: "refs/heads/main", object: { sha: this.main, type: "commit" } });
    const commit = /^\/git\/commits\/([0-9a-f]{40})$/.exec(path)?.[1];
    if (commit !== undefined) {
      const tree = this.commits.get(commit);
      return tree === undefined ? jsonBody({ message: UPSTREAM_RAW_MARKER }, 404) : jsonBody({ sha: commit, tree: { sha: tree }, parents: [], message: "커밋" });
    }
    const tree = /^\/git\/trees\/([0-9a-f]{40})$/.exec(path)?.[1];
    if (tree !== undefined) return this.treeResponse(tree, url);
    const blob = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(path)?.[1];
    if (blob !== undefined) return this.blobResponse(blob);
    if (path === "/pulls") {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ state: "open", base: "main", per_page: "100" });
      return jsonBody(this.pulls.filter(({ state }) => (state ?? "open") === "open").map(pullRequestBody));
    }
    const pullNumber = /^\/pulls\/(\d+)$/.exec(path)?.[1];
    const pull = this.pulls.find(({ number }) => String(number) === pullNumber);
    if (pull !== undefined) return jsonBody(pullRequestBody(pull));
    if (/^\/commits\/[0-9a-f]{40}\/check-runs$/.test(path)) {
      expect(url.searchParams.get("check_name")).toBe("test");
      return jsonBody({ total_count: this.checkRuns.length, check_runs: this.checkRuns });
    }
    throw violation(`모르는 GitHub 경로: ${path}`);
  }

  private treeResponse(tree: string, url: URL): Response {
    expect(url.searchParams.get("recursive")).toBe("1");
    const files = this.trees.get(tree);
    if (files === undefined) return jsonBody({ message: UPSTREAM_RAW_MARKER }, 404);
    const folders = new Set(Object.keys(files).flatMap((path) => path.split("/").slice(0, -1).map((_part, index, parts) => parts.slice(0, index + 1).join("/"))));
    const entries = [
      ...[...folders].map((path) => ({ path, mode: "040000", type: "tree", sha: sha1(`folder ${path}`) })),
      ...Object.entries(files).map(([path, file]) => ({ path, mode: file.mode ?? "100644", type: file.type ?? "blob", sha: file.sha ?? blobSha(file.content), size: Buffer.byteLength(file.content) })),
    ];
    return jsonBody({ sha: tree, tree: entries, truncated: this.truncated });
  }

  private async blobResponse(sha: string): Promise<Response> {
    const blob = this.blobs.get(sha);
    if (blob === undefined) throw violation("읽으면 안 되는 blob 을 읽었다");
    this.blobReads.push(blob.path);
    this.concurrentBlobReads += 1;
    this.maximumConcurrentBlobReads = Math.max(this.maximumConcurrentBlobReads, this.concurrentBlobReads);
    await new Promise((resolve) => { setTimeout(resolve, 1); });
    this.concurrentBlobReads -= 1;
    const content = blob.bytes.toString("base64").replace(/.{60}/g, "$&\n");   // GitHub 은 60자마다 줄을 바꾼다
    return jsonBody({ sha, size: blob.bytes.length, encoding: "base64", content });
  }
}

function pullRequestBody(pull: PullRequestFixture): Record<string, unknown> {
  const merged = pull.merged ?? false;
  return {
    number: pull.number, state: pull.state ?? "open", draft: true, merged, merged_at: merged ? iso(NOW) : null, mergeable: pull.mergeable === undefined ? true : pull.mergeable,
    title: "제목", body: "본문", html_url: `https://github.com/${REPOSITORY_NAME}/pull/${pull.number}`,
    head: { ref: pull.headRef, sha: pull.headSha ?? "d".repeat(40), repo: { full_name: pull.headRepository ?? REPOSITORY_NAME } },
    base: { ref: "main", sha: "e".repeat(40), repo: { full_name: REPOSITORY_NAME } },
  };
}

// ── 실행 자리(진짜 HTTP 서버) ──────────────────────────────────

export interface RunnerCall {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  rawBody: string;
  body: Record<string, unknown>;
}

export type RunnerResponder = (response: ServerResponse, call: RunnerCall) => void;

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

export function answerWith(answer: unknown): RunnerResponder {
  return (response, call) => sendJson(response, 200, { success: true, data: { answer, purpose: "fix", request_id: call.body.request_id, duration_ms: 120_000, usage: { input_tokens: 9000, output_tokens: 900 } } });
}

export class FakeRunner {
  respond: RunnerResponder = answerWith(fixAnswer());
  readonly calls: RunnerCall[] = [];
  private server: Server | null = null;
  private port = 0;
  private readonly held: (() => void)[] = [];

  get url(): string { return `http://127.0.0.1:${this.port}`; }

  async listen(): Promise<void> {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const call: RunnerCall = { method: request.method ?? "", path: request.url ?? "", headers: request.headers, rawBody, body: rawBody === "" ? {} : JSON.parse(rawBody) as Record<string, unknown> };
        this.calls.push(call);
        this.respond(response, call);
      });
    });
    await new Promise<void>((resolve) => { server.listen(this.port, "127.0.0.1", resolve); });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  /** 닫으면 연결이 거절된다. 다시 listen 하면 같은 주소다. */
  async close(): Promise<void> {
    const { server } = this;
    if (server === null) return;
    this.server = null;
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }

  /** 답을 붙잡아 둔다. 돌려준 함수나 releaseAll 이 풀어 준다. */
  hold(then: RunnerResponder = answerWith(fixAnswer())): () => void {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    this.respond = (response, call) => { void released.then(() => then(response, call)); };
    this.held.push(release);
    return release;
  }

  releaseAll(): void {
    for (const release of this.held.splice(0)) release();
  }
}

export const SAFE_TEST = `def test_incident():\n    ${TEST_MARK} = 1\n    assert ${TEST_MARK} == 1\n`;

export function rawEdit(path: string, oldText: string, newText: string) {
  return { path, old_text: oldText, new_text: newText };
}

export function fixAnswer(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { decision: "fix", reason: `기다리는 시간을 늘렸다 ${REASON_MARK}`, edits: [rawEdit(VALIDATE_PATH, TARGET_LINE, `${EDIT_MARK} = 30`)], new_test: SAFE_TEST, ...changes };
}

export function noFixAnswer(reason = `자료만으로 확신할 수 없다 ${REASON_MARK}`): Record<string, unknown> {
  return { decision: "no_fix", reason, edits: [], new_test: "" };
}

// ── 시험대 ───────────────────────────────────────────────

export const github = { current: new FakeGitHub() };
export const runner = new FakeRunner();
export const consoleLines: { level: string; line: string }[] = [];
export const violations: string[] = [];
/** 문제의 출처(알림 · 관측 · 배포)의 답을 사례마다 바꾼다 */
export const sources = { errorServices: ["llm"] as string[], logsStatus: 200 };

function violation(text: string): Error {
  violations.push(text);
  return new Error(text);
}

const upstreamFetch = createRoutedFetch((url, init) => {
  if (url.origin === GITHUB_ORIGIN) return github.current.handle(url, init);
  if (url.origin === runner.url) throw violation("실행 자리를 전역 fetch 로 불렀다");
  switch (`${url.origin}${url.pathname}`) {
    case `${FAKE_ALERT_URL}/monitors`: return jsonBody(monitorsBody([
      { name: "llm", status: "DOWN", down_since: iso(NOW - 20 * MINUTE), reason: "status 502" }, { name: "backend", status: "UP", down_since: "", reason: "" },
    ]));
    case `${FAKE_OBSERVE_URL}/metrics/latest`: return jsonBody(latestBody([latestServerRow("s158")], []));
    case `${FAKE_OBSERVE_URL}/logs`: return sources.logsStatus === 200
      ? jsonBody(logsBody(sources.errorServices.map((service, index) => logRow({ id: `${NOW - MINUTE}-${index}`, service })), url.searchParams.get("from")!, url.searchParams.get("to")!))
      : jsonBody({}, sources.logsStatus);
    case `${FAKE_DEPLOY_MASTER_URL}/deploys`: return jsonBody(deploymentsBody([deploymentRow({
      request_id: "req-llm-failed-1", service: "llm", state: "failed", failed_stage: "ci_test", commit_sha: "b".repeat(40),
      accepted_at: iso(LLM_DEPLOY_FAILED_AT - MINUTE), finished_at: iso(LLM_DEPLOY_FAILED_AT),
    })]));
    default: throw violation(`모르는 주소: ${url.origin}${url.pathname}`);
  }
});

/** 전역 fetch 로 나간 경로(GitHub 밖) */
export function sourceCalls(): string[] {
  return upstreamFetch.mock.calls.map(([input]) => new URL(String(input))).filter(({ origin }) => origin !== GITHUB_ORIGIN).map(({ pathname }) => pathname);
}

export function upstreamCallCount(): number {
  return upstreamFetch.mock.calls.length + runner.calls.length;
}

const REAL_PINS = { ...llmProfile().pinnedBlobs };
/** 사람이 아직 읽지 않은 프로필 — 사례마다 여기서 시작한다. */
const EMPTY_PINS = Object.fromEntries(Object.keys(REAL_PINS).map((path) => [path, ""]));

/** 사람이 검사의 정의를 읽고 해시를 넣은 뒤 — 프로필의 값만 바꾼다. */
export function pinCheckDefinition(): void {
  const pins = FIX_PROFILES.llm!.pinnedBlobs as Record<string, string>;
  for (const path of Object.keys(pins)) pins[path] = blobSha(`# ${path}\n`);
}

/** 이 프로세스가 기억하는 것(서비스 · 읽은 것)을 버린다. */
export function forgetProcess(): void {
  for (const symbol of Object.getOwnPropertySymbols(globalThis)) {
    if (PROCESS_HOLDER_PATTERN.test(symbol.description ?? "")) delete (globalThis as unknown as Record<symbol, unknown>)[symbol];
  }
}

export function setUpBench(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries({
    SESSION_SECRET: FAKE_SIGNING_KEY, ADMIN_ORIGIN: FAKE_ORIGIN, ADMIN_USER: FAKE_ADMIN_ID, ALERT_URL: FAKE_ALERT_URL, ALERT_SECRET: FAKE_ALERT_SECRET,
    OBSERVE_URL: FAKE_OBSERVE_URL, OBSERVE_SECRET: FAKE_OBSERVE_SECRET, BACKEND_URL: FAKE_BACKEND_URL, DEPLOY_MASTER_URL: FAKE_DEPLOY_MASTER_URL,
    DEPLOY_SECRET: FAKE_DEPLOY_SECRET, CLAUDE_RUNNER_URL: runner.url, CLAUDE_RUNNER_SECRET: FAKE_CLAUDE_RUNNER_CALL_SECRET, LOG_REDIS_URL: FAKE_LOG_REDIS_URL,
    GITHUB_TOKEN: FAKE_GITHUB_TOKEN, FIX_MODE: "propose", FIX_GITHUB_APP_ID: "", FIX_GITHUB_INSTALLATION_ID: "", FIX_GITHUB_PRIVATE_KEY_BASE64: "",
  })) vi.stubEnv(name, value);
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, NOW - MINUTE));
  resetFakeRedisState(SHARED_FAKE_REDIS_STATE);
  redisFault.rejects = null;
  Object.assign(sources, { errorServices: ["llm"], logsStatus: 200 });
  Object.assign(FIX_PROFILES.llm!.pinnedBlobs, EMPTY_PINS);
  github.current = new FakeGitHub();
  github.current.push(baseRepository());
  runner.respond = answerWith(fixAnswer());
  runner.calls.length = 0;
  consoleLines.length = 0;
  violations.length = 0;
  forgetProcess();
  upstreamFetch.mockClear();
  vi.stubGlobal("fetch", upstreamFetch);
  for (const [method, level] of [["log", "info"], ["info", "info"], ["warn", "warning"], ["error", "error"]] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push({ level, line: parts.map(String).join(" ") }); });
  }
}

/** 붙잡아 둔 답을 풀고 뒤의 일이 끝나기를 기다린다. 시험이 바깥에 닿으려 했거나 어느 사례든 로그에 비밀값이 새면 여기서 빨강이다. */
export async function tearDownBench(): Promise<void> {
  const isGenerating = lockHolder() !== null && runner.calls.length > 0;
  runner.releaseAll();
  if (isGenerating) await new Promise((resolve) => { setTimeout(resolve, 50); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Object.assign(FIX_PROFILES.llm!.pinnedBlobs, REAL_PINS);
  expect(violations).toEqual([]);
  expectNoSecret(logLines().join("\n"), "로그");
}

// ── 저장된 것 ────────────────────────────────────────────

/** 계약의 StoredFixAttempt — 바깥에서 본 JSON. */
export interface StoredAttemptJson extends Record<string, unknown> {
  requestId: string;
  state: string;
  failure: { reason: string; path: string | null } | null;
  answer: Record<string, unknown> | null;
  baseCommit: string;
  testPath: string;
  prompt: string;
}

export function fixKeys(incidentId = LLM_ERRORS) {
  const prefix = `incident-fix:v1:${Buffer.from(incidentId, "utf8").toString("base64url")}`;
  return { lock: `${prefix}:lock`, history: `${prefix}:history`, attempt: (requestId: string) => `${prefix}:attempt:${requestId}` };
}

/** 최근 것부터 */
export function storedAttempts(incidentId = LLM_ERRORS): StoredAttemptJson[] {
  const keys = fixKeys(incidentId);
  return (SHARED_FAKE_REDIS_STATE.lists.get(keys.history)?.items ?? [])
    .map((requestId) => SHARED_FAKE_REDIS_STATE.strings.get(keys.attempt(requestId)))
    .filter((entry) => entry !== undefined).map(({ value }) => JSON.parse(value) as StoredAttemptJson);
}

export function lockHolder(incidentId = LLM_ERRORS): string | null {
  const entry = SHARED_FAKE_REDIS_STATE.strings.get(fixKeys(incidentId).lock);
  return entry === undefined || (entry.expiresAt !== null && entry.expiresAt <= Date.now()) ? null : entry.value;
}

export function fixRedisWrites(): string[] {
  return SHARED_FAKE_REDIS_STATE.commands.filter((command) => /^(set|lpush|ltrim|pexpire|del) incident-fix:/.test(command));
}

/** 가장 최근 시도의 기록을 바꿔 적는다(글을 주면 그대로). */
export function rewriteLatestAttempt(change: Record<string, unknown> | string, incidentId = LLM_ERRORS): void {
  const [latest] = storedAttempts(incidentId);
  const entry = SHARED_FAKE_REDIS_STATE.strings.get(fixKeys(incidentId).attempt(latest.requestId))!;
  entry.value = typeof change === "string" ? change : JSON.stringify({ ...latest, ...change });
}

export interface AnalysisSeed {
  incidentId?: string;
  since?: string | null;
  startedAt?: number;
  state?: "running" | "succeeded" | "failed";
  requestId?: string;
  cause?: string;
}

/** 분석(12-4)이 남긴 기록 — 가장 최근 것으로 넣는다. */
export function seedAnalysis(seed: AnalysisSeed = {}): StoredAnalysisAttempt {
  const { incidentId = LLM_ERRORS, since = null, startedAt = NOW - 5 * MINUTE, state = "succeeded", requestId = `adm-analysis-${SHARED_FAKE_REDIS_STATE.strings.size}`, cause } = seed;
  const attempt: StoredAnalysisAttempt = {
    version: 1, requestId, incidentId, incidentSince: since, account: `admin:${FAKE_ADMIN_ID}`, startedAt: iso(startedAt), prompt: "분석에 보낸 글", promptBytes: 21, state,
    finishedAt: state === "running" ? null : iso(startedAt + MINUTE), durationMilliseconds: state === "running" ? null : MINUTE,
    answer: state === "succeeded"
      ? { cause: cause ?? `기다리는 시간이 짧다 ${CAUSE_MARK}`, evidence: [EVIDENCE_MARK], confidence: "medium", remedy: `기다리는 시간을 늘린다 ${REMEDY_MARK}`, recommendedAction: "none" }
      : null,
    failureReason: state === "failed" ? "timeout" : null,
  };
  const keys = incidentAnalysisKeys(incidentId);
  SHARED_FAKE_REDIS_STATE.strings.set(keys.attempt(requestId), { value: JSON.stringify(attempt), expiresAt: null });
  const history = SHARED_FAKE_REDIS_STATE.lists.get(keys.history) ?? { items: [], expiresAt: null };
  history.items.unshift(requestId);
  SHARED_FAKE_REDIS_STATE.lists.set(keys.history, history);
  return attempt;
}

// ── 화면 · 요청 ───────────────────────────────────────────

type PageComponent = (input: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;

export async function renderToHtml(element: unknown): Promise<string> {
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

export async function renderFixPage(searchParams: Record<string, string> = { incident: LLM_ERRORS }): Promise<string> {
  const page = (await import(/* @vite-ignore */ PAGE_MODULE)) as { default: PageComponent };
  return renderToHtml(await page.default({ searchParams: Promise.resolve(searchParams) }));
}

export function renderPreview(incidentId = LLM_ERRORS): Promise<string> {
  return renderFixPage({ incident: incidentId, preview: "1" });
}

export async function fixRoute(): Promise<Record<string, unknown> & { POST: (request: Request) => Promise<Response> }> {
  return (await import(/* @vite-ignore */ ROUTE_MODULE)) as Record<string, unknown> & { POST: (request: Request) => Promise<Response> };
}

export function unescapeHtml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#10;/g, "\n").replace(/&amp;/g, "&");
}

export function textOf(html: string): string {
  return unescapeHtml(html.replace(/<[^>]+>/g, ""));
}

/** 접힌 것을 뺀 글 — 누르지 않아도 보이는 것. */
export function unfoldedTextOf(html: string): string {
  return textOf(html.replace(/<details\b[\s\S]*?<\/details>/g, ""));
}

export function foldedBlocksOf(html: string): string[] {
  return [...html.matchAll(/<details\b[\s\S]*?<\/details>/g)].map(([block]) => textOf(block));
}

export interface StartFields { incident: string; preview: string }

/** 미리보기의 폼 — 보낼 곳과 숨은 칸 전부. */
export function startFormOf(html: string): { action: string; fields: Record<string, string> } | null {
  for (const [, attributes, inner] of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
    const action = unescapeHtml(/action="([^"]*)"/.exec(attributes)?.[1] ?? "");
    if (action !== FIX_START_PATH) continue;
    const fields = Object.fromEntries([...inner.matchAll(/<(?:input|textarea|button)\b([^>]*)>/g)].flatMap(([, tag]) => {
      const name = /name="([^"]*)"/.exec(tag)?.[1];
      return name === undefined ? [] : [[name, unescapeHtml(/value="([^"]*)"/.exec(tag)?.[1] ?? "")]];
    }));
    return { action, fields };
  }
  return null;
}

export async function previewFields(incidentId = LLM_ERRORS): Promise<StartFields> {
  const form = startFormOf(await renderPreview(incidentId));
  if (form === null) throw new Error("미리보기에 보내는 폼이 없다");
  return { incident: form.fields.incident, preview: form.fields.preview };
}

/** 꼴만 맞는 서명 값 — 서명보다 앞에서 걸리는 것을 볼 때. */
export function wellFormedToken(changes: { issuedAt?: number; baseCommit?: string; boundary?: string } = {}): string {
  return ["fp1", changes.issuedAt ?? Date.now(), changes.baseCommit ?? github.current.main, changes.boundary ?? "0".repeat(32), "adm-analysis-0", "A".repeat(43)].join(".");
}

export interface PostOptions { origin?: string | null; contentType?: string }

export async function postStart(fields: Record<string, string> | string, options: PostOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { "content-type": options.contentType ?? "application/x-www-form-urlencoded" };
  if (options.origin !== null) headers.origin = options.origin ?? FAKE_ORIGIN;
  const body = typeof fields === "string" ? fields : new URLSearchParams(fields).toString();
  return (await fixRoute()).POST(new Request(new URL(FIX_START_PATH, FAKE_ORIGIN), { method: "POST", headers, body }));
}

/** 뒤의 일이 끝나 결과가 적히고 잠금이 풀릴 때까지. */
export async function whenGenerated(incidentId = LLM_ERRORS): Promise<StoredAttemptJson> {
  await until(() => (storedAttempts(incidentId)[0]?.state ?? "generating") !== "generating", "만들기의 결과가 적힘");
  await until(() => lockHolder(incidentId) === null, "잠금이 풀림");
  return storedAttempts(incidentId)[0];
}

/** 미리보기 → 보내기 → 결과까지. */
export async function generate(respond?: RunnerResponder, incidentId = LLM_ERRORS): Promise<StoredAttemptJson> {
  if (respond !== undefined) runner.respond = respond;
  const response = await postStart({ ...(await previewFields(incidentId)) });
  expect(response.status).toBe(303);
  return whenGenerated(incidentId);
}

export function logLines(): string[] {
  return consoleLines.map(({ line }) => line);
}

/** `<시도 ID>:admin:incident-fix:<낱말> …` 줄 */
export function fixLogs(word: string): { level: string; line: string }[] {
  return consoleLines.filter(({ line }) => new RegExp(`^[^:]+:admin:incident-fix:${word}(?: |$)`).test(line));
}

/** 어디에도 나오면 안 되는 글자(비밀값 · 다른 서버의 주소와 글) */
export function expectNoSecret(value: string, where: string): void {
  const words = [
    FAKE_GITHUB_TOKEN, FAKE_FIX_APP_KEY, FAKE_CLAUDE_RUNNER_CALL_SECRET, FAKE_SIGNING_KEY, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_SECRET, FAKE_ALERT_SECRET,
    "redis.example.test", runner.url, new URL(runner.url).host, UPSTREAM_RAW_MARKER,
  ];
  for (const word of words) expect(value.includes(word), `${where} 에 ${word} 가 새었다`).toBe(false);
}
