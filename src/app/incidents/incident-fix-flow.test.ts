/** 수정하기 — 화면(GET /incidents/fix) · 보내기(POST /api/incidents/fix) · 분석 화면의 링크를 실제 렌더와 진입 함수로.
 * 가짜: 관측 · 배포 마스터 · GitHub(전역 fetch) · 실행 자리(진짜 로컬 HTTP 서버 — 이 호출만 전역 fetch 를 쓰지 않는다) · Redis(FakeIoRedis). */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/temporary-restriction-status", () => ({ isTemporaryRestrictionActive: () => false }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    has: (name: string) => cookieJar.has(name),
    getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));
vi.mock("ioredis", async () => {
  const fakes = await import("@/features/incident-analysis/lib/analysis-test-fakes");
  return { default: fakes.FakeIoRedis, Redis: fakes.FakeIoRedis };
});

import IncidentAnalysisPage from "@/app/incidents/analysis/page";
import IncidentFixPage from "@/app/incidents/fix/page";
import * as fixRoute from "@/app/api/incidents/fix/route";
import { SESSION_COOKIE_NAME, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { logQueueOnShutdown } from "@/features/auth/server/shutdown-logging";
import {
  FAKE_CLAUDE_RUNNER_CALL_SECRET, FAKE_LOG_REDIS_URL, FAKE_REDIS_CONNECTIONS, SHARED_FAKE_REDIS_STATE, everythingStored, resetFakeRedisState,
} from "@/features/incident-analysis/lib/analysis-test-fakes";
import { incidentAnalysisKeys, type StoredAnalysisAttempt } from "@/features/incident-analysis/lib/incident-analysis-service";
import { resetIncidentAnalysisService } from "@/features/incident-analysis/server/incident-analysis";
import {
  BASE_COMMIT, ENVIRONMENT_FILE_SHA, NO_FIX_ANSWER, REPOSITORY, createFakeGitHub, fakePrivateKeyBase64, fillPinnedBlobs, rawFixAnswer, treeEntriesFor, type FakeGitHub,
} from "@/features/incident-fix/lib/fix-github-test-fakes";
import { incidentHash } from "@/features/incident-fix/lib/fix-publication";
import { incidentFixKeys, type StoredFixAttempt } from "@/features/incident-fix/lib/fix-store";
import { FIX_REFUSAL_TEXTS, FIX_STATUS_TEXTS, INCIDENT_FIX_TEXT } from "@/features/incident-fix/lib/incident-fix-screen";
import { CHAT_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";
import { INCIDENT_FIX_BODY_MAX_BYTES, existingFixGeneration, resetIncidentFixServices } from "@/features/incident-fix/server/incident-fix";
import { deployIncidentId, errorLogsIncidentId, monitorIncidentId } from "@/features/incidents/lib/incident-id";
import {
  MINUTE, NOW, alertRecordsBody, deploymentRow, deploymentsBody, iso, latestBody, latestServerRow, logRow, logsBody, monitorsBody,
} from "@/features/incidents/lib/incidents-test-fakes";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_BACKEND_URL, FAKE_DEPLOY_MASTER_URL, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, jsonBody,
} from "@/shared/lib/upstream-test-fakes";

const LLM = errorLogsIncidentId("llm");
const CAUSE_MARK = "원인-표지-글자-C7";
const EVIDENCE_MARK = "근거-표지-글자-E5";
const REASON_MARK = "까닭-표지-글자-R3";
const GITHUB_TOKEN_MARK = "fake-github-token-marker-g1";
const APP_KEY = fakePrivateKeyBase64();
const HASH = incidentHash(FAKE_SIGNING_KEY, LLM);

let github: FakeGitHub;
let restoreProfile: (() => void) | null = null;
let otherCalls: string[] = [];
let consoleLines: string[] = [];
let openLlm: boolean;
let runnerServer: Server;
let runnerUrl: string;
let runnerAnswer: unknown;
const runnerCalls: { path: string; body: Record<string, unknown>; raw: string; headers: Record<string, unknown> }[] = [];
let holdRunner: Promise<void> | null = null;

const upstreamFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(String(input));
  if (url.host === "api.github.com") return github.respond(url, init);
  otherCalls.push(`${url.origin}${url.pathname}`);
  const parameters = url.searchParams;
  switch (`${url.origin}${url.pathname}`) {
    case `${FAKE_ALERT_URL}/monitors`: return jsonBody(monitorsBody([{ name: "front", status: "DOWN", down_since: iso(NOW - MINUTE), reason: "status 502" }]));
    case `${FAKE_ALERT_URL}/incidents`: return jsonBody(alertRecordsBody([]));
    case `${FAKE_OBSERVE_URL}/metrics/latest`: return jsonBody(latestBody([latestServerRow("s1", [["llm-app-blue", "llm-app"]])], []));
    case `${FAKE_OBSERVE_URL}/logs`: {
      const rows = ["llm", "backend"].filter((service) => service !== "llm" || openLlm)
        .map((service, index) => logRow({ id: `${NOW - MINUTE}-${index}`, at: iso(NOW - MINUTE), level: "error", service, message: "오류" }));
      return jsonBody(logsBody(rows, parameters.get("from")!, parameters.get("to")!));
    }
    case `${FAKE_DEPLOY_MASTER_URL}/deploys`: return jsonBody(deploymentsBody([
      deploymentRow({ request_id: "req-llm-1", service: "llm", state: "failed", failed_stage: "ci_test", commit_sha: "b".repeat(40), accepted_at: iso(NOW - 40 * MINUTE), finished_at: iso(NOW - 30 * MINUTE) }),
    ]));
    default: throw new Error(`unexpected ${url.href}`);
  }
});

function storeAnalysis(overrides: Partial<StoredAnalysisAttempt> = {}, incidentId = LLM) {
  const attempt: StoredAnalysisAttempt = {
    version: 1, requestId: "adm-analysis-1", incidentId, incidentSince: null, account: `admin:${FAKE_ADMIN_ID}`, startedAt: iso(NOW - 10 * MINUTE), prompt: "보낸 분석 글", promptBytes: 10,
    state: "succeeded", finishedAt: iso(NOW - 9 * MINUTE), durationMilliseconds: MINUTE, failureReason: null,
    answer: { cause: `한도를 보지 않는다 ${CAUSE_MARK}`, evidence: [EVIDENCE_MARK], confidence: "high", remedy: "한도를 넣는다", recommendedAction: "none" }, ...overrides,
  };
  const keys = incidentAnalysisKeys(incidentId);
  SHARED_FAKE_REDIS_STATE.strings.set(keys.attempt(attempt.requestId), { value: JSON.stringify(attempt), expiresAt: null });
  SHARED_FAKE_REDIS_STATE.lists.set(keys.history, { items: [attempt.requestId], expiresAt: null });
}

async function markup(element: unknown): Promise<string> {
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

async function renderFix(parameters: Record<string, string> = { incident: LLM }): Promise<string> {
  return markup(await IncidentFixPage({ searchParams: Promise.resolve(parameters) }));
}

async function renderAnalysis(incident = LLM): Promise<string> {
  return markup(await IncidentAnalysisPage({ searchParams: Promise.resolve({ incident }) }));
}

function unescapeHtml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#10;/g, "\n").replace(/&amp;/g, "&");
}

function textOf(html: string): string {
  return unescapeHtml(html.replace(/<[^>]+>/g, ""));
}

function formOf(html: string): Record<string, string> {
  const form = /<form\b[^>]*action="\/api\/incidents\/fix"[^>]*>([\s\S]*?)<\/form>/.exec(html);
  expect(form, textOf(html)).not.toBeNull();
  return Object.fromEntries([...form![1].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(([, name, value]) => [name, unescapeHtml(value)]));
}

async function preview(): Promise<Record<string, string>> {
  return formOf(await renderFix({ incident: LLM, preview: "1" }));
}

async function post(fields: Record<string, string> | string | URLSearchParams, headers: Record<string, string> = {}): Promise<Response> {
  const body = typeof fields === "string" ? fields : new URLSearchParams(fields).toString();
  return fixRoute.POST(new Request(new URL("/api/incidents/fix", FAKE_ORIGIN), {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: FAKE_ORIGIN, ...headers }, body,
  }));
}

async function idle() {
  await existingFixGeneration()?.whenIdle();
}

function storedFixes(): StoredFixAttempt[] {
  const keys = incidentFixKeys(LLM);
  return (SHARED_FAKE_REDIS_STATE.lists.get(keys.history)?.items ?? []).map((id) => JSON.parse(SHARED_FAKE_REDIS_STATE.strings.get(keys.attempt(id))!.value) as StoredFixAttempt);
}

function fixCommands(): string[] {
  return SHARED_FAKE_REDIS_STATE.commands.filter((command) => command.includes("incident-fix:"));
}

beforeAll(async () => {
  runnerServer = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      runnerCalls.push({ path: request.url ?? "", body: JSON.parse(raw) as Record<string, unknown>, raw, headers: request.headers });
      void Promise.resolve(holdRunner).then(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ success: true, data: { answer: runnerAnswer, purpose: "fix" } }));
      });
    });
  });
  await new Promise<void>((resolve) => { runnerServer.listen(0, "127.0.0.1", resolve); });
  runnerUrl = `http://127.0.0.1:${(runnerServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  runnerServer.closeAllConnections();
  await new Promise((resolve) => { runnerServer.close(resolve); });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const [name, value] of Object.entries({
    SESSION_SECRET: FAKE_SIGNING_KEY, ADMIN_ORIGIN: FAKE_ORIGIN, ADMIN_USER: FAKE_ADMIN_ID, ALERT_URL: FAKE_ALERT_URL, ALERT_SECRET: FAKE_ALERT_SECRET,
    OBSERVE_URL: FAKE_OBSERVE_URL, OBSERVE_SECRET: FAKE_OBSERVE_SECRET, BACKEND_URL: FAKE_BACKEND_URL, DEPLOY_MASTER_URL: FAKE_DEPLOY_MASTER_URL,
    DEPLOY_SECRET: FAKE_DEPLOY_SECRET, CLAUDE_RUNNER_URL: runnerUrl, CLAUDE_RUNNER_SECRET: FAKE_CLAUDE_RUNNER_CALL_SECRET, LOG_REDIS_URL: FAKE_LOG_REDIS_URL,
    GITHUB_TOKEN: GITHUB_TOKEN_MARK, FIX_MODE: "propose", FIX_GITHUB_APP_ID: "fake-app-id-marker", FIX_GITHUB_INSTALLATION_ID: "", FIX_GITHUB_PRIVATE_KEY_BASE64: APP_KEY,
  })) vi.stubEnv(name, value);
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, NOW - 60_000));
  github = createFakeGitHub();
  otherCalls = [];
  consoleLines = [];
  openLlm = true;
  runnerCalls.length = 0;
  runnerAnswer = rawFixAnswer({ reason: REASON_MARK });
  holdRunner = null;
  FAKE_REDIS_CONNECTIONS.length = 0;
  resetFakeRedisState(SHARED_FAKE_REDIS_STATE);
  resetIncidentAnalysisService();
  resetIncidentFixServices();
  storeAnalysis();
  upstreamFetch.mockClear();
  vi.stubGlobal("fetch", upstreamFetch);
  for (const method of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

afterEach(async () => {
  await idle();
  restoreProfile?.();
  restoreProfile = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("꺼졌을 때", () => {
  it.each([["", "FIX_MODE"], ["on", "FIX_MODE"]])("FIX_MODE=%j — 화면은 이름만 말하고 아무 데도 부르지 않는다", async (mode, name) => {
    vi.stubEnv("FIX_MODE", mode);
    const text = textOf(await renderFix({ incident: LLM, preview: "1" }));
    expect(text).toContain(INCIDENT_FIX_TEXT.off);
    expect(text).toContain(name);
    expect(upstreamFetch).not.toHaveBeenCalled();
    expect(FAKE_REDIS_CONNECTIONS).toEqual([]);
  });

  it("보내기는 503 이고 아무 데도 부르지 않는다", async () => {
    const fields = await preview();
    resetIncidentFixServices();
    upstreamFetch.mockClear();
    SHARED_FAKE_REDIS_STATE.commands.length = 0;
    vi.stubEnv("FIX_MODE", "");
    expect((await post(fields)).status).toBe(503);
    expect(upstreamFetch).not.toHaveBeenCalled();
    expect(SHARED_FAKE_REDIS_STATE.commands).toEqual([]);
    expect(consoleLines.some((line) => line.includes(`incident-fix:not_configured incident=${LLM}`))).toBe(true);
  });

  it("분석 화면은 링크 한 줄만 다르고, 요청과 Redis 명령은 같다", async () => {
    const enabled = await renderAnalysis();
    const enabledCalls = [...otherCalls];
    const enabledCommands = [...SHARED_FAKE_REDIS_STATE.commands];
    otherCalls = [];
    SHARED_FAKE_REDIS_STATE.commands.length = 0;
    vi.stubEnv("FIX_MODE", "");
    const disabled = await renderAnalysis();
    const link = '<p><a href="/incidents/fix?incident=errors%3Allm">수정하기</a></p>';
    expect(enabled).toContain(link);
    expect(disabled).toBe(enabled.replace(link, ""));
    expect(otherCalls).toEqual(enabledCalls);
    expect(SHARED_FAKE_REDIS_STATE.commands).toEqual(enabledCommands);
  });

  it("종료 줄은 만들기를 쓴 적이 있을 때만", async () => {
    logQueueOnShutdown();
    expect(consoleLines.some((line) => line.includes("incident-fix:shutdown"))).toBe(false);
    await renderFix();
    logQueueOnShutdown();
    expect(consoleLines.some((line) => line.includes("incident-fix:shutdown running=0"))).toBe(true);
  });
});

describe("분석 화면의 링크", () => {
  it.each([["실패한 분석", () => storeAnalysis({ state: "failed", answer: null, failureReason: "timeout" })], ["닫힌 문제", () => { openLlm = false; }]])("%s 이면 없다", async (_name, arrange) => {
    arrange();
    expect(await renderAnalysis()).not.toContain("/incidents/fix");
  });

  it("대상이 아닌 서비스와 종류면 없다", async () => {
    for (const incident of [errorLogsIncidentId("backend"), monitorIncidentId("front")]) {
      storeAnalysis({ incidentId: incident, incidentSince: incident === monitorIncidentId("front") ? iso(NOW - MINUTE) : null }, incident);
      expect(await renderAnalysis(incident)).not.toContain("/incidents/fix");
    }
  });
});

describe("미리보기", () => {
  it("보낼 글을 그대로 보이고 아무것도 쓰지 않는다 · 검사의 정의가 다르다고 알린다", async () => {
    const html = await renderFix({ incident: LLM, preview: "1" });
    const text = textOf(html);
    expect(text).toContain(FIX_REFUSAL_TEXTS.workflow_changed);
    expect(text).toContain(CAUSE_MARK);
    expect(text).not.toContain(EVIDENCE_MARK);
    expect(text).toContain("return limit");
    expect(Object.keys(formOf(html)).sort()).toEqual(["incident", "preview"]);
    expect(fixCommands().filter((command) => !/^(get|lrange) /.test(command))).toEqual([]);
    expect(runnerCalls).toEqual([]);
    expect(github.calls.some((call) => call.includes(ENVIRONMENT_FILE_SHA))).toBe(false);
  });

  it("해시가 맞으면 알림이 없다", async () => {
    restoreProfile = fillPinnedBlobs();
    expect(textOf(await renderFix({ incident: LLM, preview: "1" }))).not.toContain(FIX_REFUSAL_TEXTS.workflow_changed);
  });

  it("앞의 까닭이 하나라도 있으면 GitHub 을 부르지 않는다", async () => {
    const cases: [string, () => void, string][] = [
      [errorLogsIncidentId("observe"), () => undefined, FIX_REFUSAL_TEXTS.closed],
      [monitorIncidentId("front"), () => undefined, FIX_REFUSAL_TEXTS.kind_not_supported],
      [errorLogsIncidentId("backend"), () => undefined, FIX_REFUSAL_TEXTS.service_not_supported],
      [LLM, () => storeAnalysis({ state: "failed", answer: null, failureReason: "timeout" }), FIX_REFUSAL_TEXTS.no_analysis],
      [LLM, () => storeAnalysis({ startedAt: iso(NOW - 24 * 60 * MINUTE) }), FIX_REFUSAL_TEXTS.analysis_too_old],
    ];
    for (const [incident, arrange, expected] of cases) {
      arrange();
      expect(textOf(await renderFix({ incident, preview: "1" }))).toContain(expected);
    }
    expect(github.calls).toEqual([]);
  });

  it("24시간에 1밀리초 모자라면 받고, 언제부터를 아는 문제에는 나이를 보지 않는다", async () => {
    storeAnalysis({ startedAt: iso(NOW - 24 * 60 * MINUTE + 1) });
    await preview();
    const deploy = deployIncidentId("llm", "req-llm-1");
    storeAnalysis({ incidentId: deploy, incidentSince: iso(NOW - 30 * MINUTE), startedAt: iso(NOW - 48 * 60 * MINUTE) }, deploy);
    formOf(await renderFix({ incident: deploy, preview: "1" }));
  });

  it("열린 PR · 찬 이름 · 긴 소스 · 읽지 못함", async () => {
    const pullRequest = { number: 9, html_url: "https://github.com/x/y/pull/9", head: { ref: `fix/incident-${HASH}-12345678`, repo: { full_name: `${REPOSITORY.owner}/${REPOSITORY.name}` } } };
    github.pullRequests = [pullRequest];
    const html = await renderFix({ incident: LLM, preview: "1" });
    expect(textOf(html)).toContain(FIX_REFUSAL_TEXTS.open_pull_request);
    expect(html).toContain('href="https://github.com/x/y/pull/9"');
    expect(github.calls).toHaveLength(1);
    github.pullRequests = [];

    const names = ["", ...Array.from({ length: 8 }, (_unused, index) => `_${index + 2}`)].map((suffix) => `wrapper/src/test/test_incident_${HASH}${suffix}.py`);
    const { entries } = github;
    github.entries = [...entries, ...names.map((path) => ({ path, mode: "100644", type: "blob", sha: "1".repeat(40) }))];
    expect(textOf(await renderFix({ incident: LLM, preview: "1" }))).toContain(FIX_REFUSAL_TEXTS.test_name_exhausted);

    resetIncidentFixServices();
    github.files.set(CHAT_PATH, "가".repeat(60_000));
    github.entries = treeEntriesFor(github.files);
    expect(textOf(await renderFix({ incident: LLM, preview: "1" }))).toContain(FIX_REFUSAL_TEXTS.source_too_long);

    github.overrides.set("/git/ref", () => new Response("{}", { status: 500 }));
    expect(textOf(await renderFix({ incident: LLM, preview: "1" }))).toContain(FIX_REFUSAL_TEXTS.source_unavailable);
  });
});

describe("보내기", () => {
  it("본 글 그대로 세 칸만 보내고, 올라갈 것 전부를 보인다", async () => {
    const html = await renderFix({ incident: LLM, preview: "1" });
    const shown = unescapeHtml(/<pre[^>]*>([\s\S]*?)<\/pre>/.exec(html)![1]);
    const response = await post(formOf(html));
    expect([response.status, response.headers.get("location")]).toEqual([303, "/incidents/fix?incident=errors%3Allm"]);
    await idle();
    expect(runnerCalls).toHaveLength(1);
    const [{ path, body, headers }] = runnerCalls;
    expect(path).toBe("/runs");
    expect(Object.keys(body).sort()).toEqual(["prompt", "purpose", "request_id"]);
    expect(body).toMatchObject({ purpose: "fix", prompt: shown });
    expect(body.request_id).toMatch(/^fix-[A-Za-z0-9_-]{24}$/);
    expect(headers["x-request-id"]).toBeUndefined();
    expect(upstreamFetch.mock.calls.some(([input]) => String(input).startsWith(runnerUrl))).toBe(false);

    const text = textOf(await renderFix());
    for (const word of [INCIDENT_FIX_TEXT.publicWarning, `문제 ${HASH} 의 수정 제안`, BASE_COMMIT, "return min(limit, 10)", "def test_answer_is_limited", REASON_MARK, INCIDENT_FIX_TEXT.uploadOff, "FIX_GITHUB_INSTALLATION_ID"]) expect(text).toContain(word);
    expect(text).not.toContain("FIX_GITHUB_APP_ID");
  });

  it("비밀값과 GitHub 자격이 실행 자리 · 로그 · 화면 · Redis 에 없다 · 모델과 분석의 글이 로그에 없다", async () => {
    await post(await preview());
    await idle();
    const html = await renderFix();
    const logs = consoleLines.join("\n");
    for (const secret of [GITHUB_TOKEN_MARK, "fake-app-id-marker", APP_KEY, APP_KEY.slice(40, 80)]) {
      for (const place of [JSON.stringify(runnerCalls), logs, html, everythingStored(SHARED_FAKE_REDIS_STATE)]) expect(place).not.toContain(secret);
    }
    for (const place of [html, logs, everythingStored(SHARED_FAKE_REDIS_STATE)]) expect(place).not.toContain(FAKE_CLAUDE_RUNNER_CALL_SECRET);
    for (const mark of [CAUSE_MARK, EVIDENCE_MARK, REASON_MARK, "return min"]) expect(logs).not.toContain(mark);
    expect(logs).toContain("incident-fix:generation_ready");
  });

  it("출처 → 세션 → 본문 → 서명 값의 꼴 · 시각 — 거절이면 아무 데도 부르지 않는다", async () => {
    const fields = await preview();
    upstreamFetch.mockClear();
    const commands = SHARED_FAKE_REDIS_STATE.commands.length;
    expect((await post(fields, { origin: "https://evil.example.test" })).status).toBe(403);
    const malformedBodies: (Record<string, string> | string)[] = [{ incident: LLM }, { ...fields, incident: "x" }, `${new URLSearchParams(fields)}&preview=x`, { ...fields, preview: "fp1.x" }, { ...fields, extra: "x".repeat(INCIDENT_FIX_BODY_MAX_BYTES) }];
    for (const body of malformedBodies) {
      expect((await post(body)).status).toBe(400);
    }
    expect((await post(fields, { "content-type": "application/json" })).status).toBe(400);
    vi.setSystemTime(NOW + 10 * MINUTE);
    expect((await post(fields)).status).toBe(409);
    expect(consoleLines.at(-1)).toContain("incident-fix:preview_expired");
    vi.setSystemTime(NOW);
    cookieJar.clear();
    expect((await post(fields, { origin: "https://evil.example.test" })).status).toBe(403);
    expect((await post(fields)).status).toBe(401);
    expect(upstreamFetch).not.toHaveBeenCalled();
    expect(SHARED_FAKE_REDIS_STATE.commands).toHaveLength(commands);
  });

  it("분석이 바뀌었거나 다른 문제 · 다른 계정의 값이면 409 stale_preview", async () => {
    const fields = await preview();
    const stale = async () => {
      expect((await post(fields)).status).toBe(409);
      expect(consoleLines.at(-1)).toContain("incident-fix:stale_preview");
    };
    storeAnalysis({ requestId: "adm-analysis-2" });
    await stale();
    storeAnalysis({ answer: { cause: "바뀐 원인", evidence: ["근거"], confidence: "high", remedy: "대처", recommendedAction: "none" } });
    await stale();
    storeAnalysis();
    vi.stubEnv("ADMIN_USER", "another-admin");
    await stale();
    expect(runnerCalls).toEqual([]);
    expect(fixCommands().filter((command) => command.startsWith("set "))).toEqual([]);
  });

  it("main 이 움직여도 본 커밋의 글을 보낸다", async () => {
    const fields = await preview();
    github.commit = "c".repeat(40);
    expect((await post(fields)).status).toBe(303);
    await idle();
    expect(storedFixes()[0].baseCommit).toBe(BASE_COMMIT);
  });

  it("한 번만 — 같은 값은 409", async () => {
    const fields = await preview();
    expect((await post(fields)).status).toBe(303);
    await idle();
    expect((await post(fields)).status).toBe(409);
    expect(consoleLines.at(-1)).toContain("incident-fix:preview_used");
    expect(runnerCalls).toHaveLength(1);
  });

  it("도는 동안 다시 보내면 새로 부르지 않고 303 · 화면은 다시 읽되 GitHub 을 부르지 않는다", async () => {
    const [first, second] = [await preview(), await preview()];
    let release = () => {};
    holdRunner = new Promise((resolve) => { release = resolve; });
    try {
      expect((await post(first)).status).toBe(303);
      expect((await post(second)).status).toBe(303);
      await vi.waitFor(() => expect(runnerCalls).toHaveLength(1));
      github.calls.length = 0;
      const html = await renderFix({ incident: LLM, preview: "1" });
      expect(textOf(html)).toContain(FIX_STATUS_TEXTS.generating);
      expect(html).toContain('<meta http-equiv="refresh" content="5; url=/incidents/fix?incident=errors%3Allm"/>');
      expect(html).not.toContain("<form");
      expect(github.calls).toEqual([]);
      logQueueOnShutdown();
      expect(consoleLines.some((line) => line.includes("incident-fix:shutdown running=1"))).toBe(true);
    } finally {
      release();
    }
    await idle();
    expect(runnerCalls).toHaveLength(1);
  });

  it("검사의 정의가 다르면 pull_request 에서는 막고, 맞으면 보낸다", async () => {
    const fields = await preview();
    vi.stubEnv("FIX_MODE", "pull_request");
    expect((await post(fields)).status).toBe(409);
    expect(consoleLines.at(-1)).toContain("incident-fix:workflow_changed");
    restoreProfile = fillPinnedBlobs();
    expect((await post(fields)).status).toBe(303);
  });

  it("올리기까지 켜져도 이 판에는 단추가 없다", async () => {
    vi.stubEnv("FIX_MODE", "pull_request");
    vi.stubEnv("FIX_GITHUB_INSTALLATION_ID", "77");
    restoreProfile = fillPinnedBlobs();
    await post(await preview());
    await idle();
    const html = await renderFix();
    expect(textOf(html)).toContain(INCIDENT_FIX_TEXT.uploadOff);
    expect(html).not.toContain("<form");
  });
});

describe("저장소가 도중에 멈출 때", () => {
  it("잠금만 남았으면 시작했다고 하지 않는다 — 7분 뒤에는 시작한다", async () => {
    const [first, second] = [await preview(), await preview()];
    const { commands } = SHARED_FAKE_REDIS_STATE;
    const lockKey = incidentFixKeys(LLM).lock;
    // 잠금은 잡고 기록은 적지 못하게: 잠금 명령이 지나간 다음에 멈춘다
    const push = commands.push.bind(commands);
    commands.push = (...items) => {
      if (items.includes(`set ${lockKey}`)) SHARED_FAKE_REDIS_STATE.downAfterCommands = 0;
      return push(...items);
    };
    const failed = await post(first);
    commands.push = push;
    SHARED_FAKE_REDIS_STATE.down = false;
    SHARED_FAKE_REDIS_STATE.downAfterCommands = null;
    expect(failed.status).toBe(503);
    expect(await failed.text()).toContain(INCIDENT_FIX_TEXT.startFailed);
    const again = await post(first);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("없으면 시작하지 못한 것");
    const held = await post(second);
    expect(held.status).toBe(409);
    expect(await held.text()).toContain("다른 요청이 잠금을 쥐고 있습니다. 길면 7분 뒤 다시 요청하세요");
    expect(consoleLines.at(-1)).toContain("incident-fix:lock_held");
    expect(textOf(await renderFix())).toContain(INCIDENT_FIX_TEXT.noAttempt);
    vi.setSystemTime(NOW + 7 * MINUTE);
    expect((await post(await preview())).status).toBe(303);
  });
});

describe("저장된 것을 다시 볼 때", () => {
  it("열린 PR 의 머리가 올린 커밋이 아니면 그 검사를 이 수정의 것으로 보이지 않는다", async () => {
    await post(await preview());
    await idle();
    const [attempt] = storedFixes();
    const url = `https://github.com/${REPOSITORY.owner}/${REPOSITORY.name}/pull/7`;
    const commit = "d".repeat(40);
    const stored = SHARED_FAKE_REDIS_STATE.strings.get(incidentFixKeys(LLM).attempt(attempt.requestId))!;
    stored.value = JSON.stringify({ ...attempt, state: "opened", upload: { startedAt: iso(NOW), requestedBy: "admin:fake", commit, pullRequest: { number: 7, url } } });
    const before = stored.value;
    const seen: string[] = [];
    for (const head of [commit, "e".repeat(40)]) {
      github.overrides.set("/pulls/7", () => jsonBody({ number: 7, html_url: url, state: "open", draft: true, merged: false, merged_at: null, mergeable: true, head: { sha: head, ref: "x", repo: { full_name: `${REPOSITORY.owner}/${REPOSITORY.name}` } }, base: { ref: "main" } }));
      github.overrides.set("/commits/", () => jsonBody({ total_count: 1, check_runs: [{ name: "test", head_sha: head, status: "completed", conclusion: "success", app: { id: 15_368 } }] }));
      seen.push(textOf(await renderFix()));
    }
    expect(seen[0]).toContain(INCIDENT_FIX_TEXT.checkPassed);
    expect(seen[0]).not.toContain("올린 뒤 PR 의 내용이 바뀌었습니다");
    expect(seen[1]).toContain("올린 뒤 PR 의 내용이 바뀌었습니다. 아래 검사 결과는 이 수정의 것이 아닐 수 있습니다");
    expect(seen[1]).not.toContain("테스트를 통과했습니다");
    expect(stored.value).toBe(before);
  });

  it("답이 한 글자라도 규칙에 어긋나게 바뀌었으면 보이지 않는다", async () => {
    await post(await preview());
    await idle();
    const [attempt] = storedFixes();
    attempt.answer!.edits[0].old_text = "    return other\n";
    SHARED_FAKE_REDIS_STATE.strings.get(incidentFixKeys(LLM).attempt(attempt.requestId))!.value = JSON.stringify(attempt);
    const text = textOf(await renderFix());
    expect(text).toContain(INCIDENT_FIX_TEXT.patchChanged);
    expect(text).not.toContain("return min");
  });

  it("문제가 닫혀도 만든 것은 보인다 · no_fix 는 까닭을", async () => {
    await post(await preview());
    await idle();
    openLlm = false;
    const text = textOf(await renderFix());
    expect(text).toContain(FIX_REFUSAL_TEXTS.closed);
    expect(text).toContain("return min(limit, 10)");
    openLlm = true;
    runnerAnswer = NO_FIX_ANSWER;
    await post(await preview());
    await idle();
    expect(textOf(await renderFix())).toContain(NO_FIX_ANSWER.reason);
  });

  it("저장소에 닿지 못하면 그렇다고 한 번 말한다 — 분석이 없다고 하지 않는다 · 보내기는 503", async () => {
    const fields = await preview();
    SHARED_FAKE_REDIS_STATE.down = true;
    const text = textOf(await renderFix());
    expect(text.split(INCIDENT_FIX_TEXT.storeUnavailable)).toHaveLength(2);
    expect(text).not.toContain(FIX_REFUSAL_TEXTS.no_analysis);
    expect((await post(fields)).status).toBe(503);
    expect(runnerCalls).toEqual([]);
  });
});

it("브라우저 묶음 검사가 새 이름과 표지를 찾는다", () => {
  const script = readFileSync(fileURLToPath(new URL("../../../scripts/check-client-bundle.sh", import.meta.url)), "utf8");
  const patterns = /FORBIDDEN_PATTERNS='([\s\S]*?)'/.exec(script)![1].split("\n");
  const appNames = ["FIX_GITHUB_APP_ID", "FIX_GITHUB_INSTALLATION_ID", "FIX_GITHUB_PRIVATE_KEY_BASE64"];
  for (const pattern of ["FIX_MODE", ...appNames, "fake-fix-app-key-marker"]) expect(patterns).toContain(pattern);
  const valueNames = /VALUE_NAMES='([^']*)'/.exec(script)![1].split(" ");
  for (const name of appNames) expect(valueNames).toContain(name);
  expect(valueNames).not.toContain("FIX_MODE");
});
