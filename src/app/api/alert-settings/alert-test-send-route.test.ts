/** POST /api/alert-settings/test-send — 시험 발송(명세 ⑦ "A2 의 계약" · 2절 "어드민의 쓰기 차례" · "화면 · 응답 · 기록에 IP 가 나오지 않는다").
 * 실제 route · 실제 설정 읽기 · 실제 세션 검증 + 가짜 전역 fetch(알림 서버의 설정 두 경로만 — 그 밖의 곳을 부르면 실패).
 * 차례: 출처(403 JSON) → 세션(401 JSON — 다른 쓰기 동작과 같다) → 어드민 안의 속도 제한(세션마다 10초에 한 번) → 알림 서버 호출
 *   (requested_by = admin:<계정> · 기한 28초 · 호출자 · 요청 ID 머리글) → 결과 화면(서버가 그린 HTML · 스크립트 없음) → 어드민 로그 한 줄.
 * 확인 값 · 비밀번호는 묻지 않는다(로그인 흐름 — 관측 서버 — 를 부르지 않는다). 앞 단계가 거절하면 알림 서버를 부르지 않음을 가짜의 기록으로 본다. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cookieJar: new Map<string, string>(), requestHeaders: new Headers() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.cookieJar.has(name) ? { name, value: state.cookieJar.get(name)! } : undefined),
    has: (name: string) => state.cookieJar.has(name),
    getAll: () => [...state.cookieJar].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => state.requestHeaders,
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import { NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, SESSION_LIFETIME_MILLISECONDS, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import {
  ALERT_SETTINGS_FORBIDDEN_IN_RESULTS, ALERT_SETTINGS_HEADER, FAKE_ALERT_SETTINGS_SECRET, createFakeAlertSettingsServer, tooSoonResponse,
  type FakeAlertSettingsServer,
} from "@/features/alert-settings/lib/alert-settings-test-fakes";
import { fetchFailureWithoutCause, undiciFetchFailure } from "@/features/deploy-redeploy/lib/redeploy-test-fakes";
import { middleware } from "@/middleware";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_DEPLOY_MASTER_URL, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, expectNoForbiddenText,
  jsonBody, leakyErrorBody, textResponse,
} from "@/shared/lib/upstream-test-fakes";

const TEST_SEND_PATH = "/api/alert-settings/test-send";
const REQUEST_ID = "alert_test_send_trace_07";

let alert: FakeAlertSettingsServer;
let baseTime = Date.UTC(2026, 11, 10, 0, 0, 0);
/** 알림 서버 밖으로 간 호출(있으면 안 된다 — 확인 값 · 비밀번호를 묻지 않으므로 관측 서버도 부르지 않는다). */
const otherCalls: string[] = [];
const consoleLines: string[] = [];

/** 이 경로의 모듈 — 구현이 없으면 import 가 실패해 사례마다 빨강(다른 파일의 사례는 그대로 돈다). */
async function routeModule(): Promise<Record<string, unknown>> {
  return import("@/app/api/alert-settings/test-send/route") as Promise<Record<string, unknown>>;
}

async function post(request: Request = testSendRequest()): Promise<Response> {
  const module = await routeModule();
  return (module.POST as (request: Request) => Promise<Response>)(request);
}

function testSendRequest(options: { origin?: string | null; method?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded", "x-real-ip": "198.51.100.77", "x-request-id": REQUEST_ID });
  if (options.origin !== null) headers.set("origin", options.origin ?? FAKE_ORIGIN);
  const method = options.method ?? "POST";
  return new Request(new URL(TEST_SEND_PATH, FAKE_ORIGIN), { method, headers, body: method === "GET" ? undefined : "" });
}

/** 세션 — issuedAt 이 다르면 다른 세션(다른 토큰). */
function useSession(issuedAt = Date.now() - 60_000) {
  state.cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, issuedAt));
}

const testSendCalls = () => alert.calls("POST", "/settings/test-send");
const testSendLines = () => consoleLines.filter((line) => line.includes(":alert-test-send:"));

function expectHtml(response: Response) {
  expect(response.headers.get("content-type") ?? "").toContain("text/html");
  expect(response.headers.get("cache-control") ?? "").toContain("no-store");
}

function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

/** 표의 줄 — 줄 머리(th scope=row)의 글 → 그 줄의 td 글들. */
function rowsOf(html: string): Record<string, string[]> {
  const rows: Record<string, string[]> = {};
  for (const [, row] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const head = /<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>/.exec(row);
    if (head === null) continue;
    rows[textOf(head[1]).trim()] = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => textOf(cell[1]).trim());
  }
  return rows;
}

/** 모든 결과 화면의 공통 — HTML · no-store · 스크립트 없음 · "알림 설정으로 돌아가기" 링크 · 비밀값 · 주소 · 원문 없음 · 비밀번호 칸 없음 · 쿠키를 놓지 않는다. */
async function expectResultPage(response: Response, status: number): Promise<string> {
  expect(response.status).toBe(status);
  expectHtml(response);
  const html = await response.text();
  expect(html).not.toMatch(/<script/i);
  expect(html).toMatch(/<a[^>]*href="\/alert-settings"[^>]*>\s*알림 설정으로 돌아가기\s*<\/a>/);
  expect(html).not.toMatch(/type="password"/);
  expectNoForbiddenText(html, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  expect(response.headers.get("set-cookie")).toBeNull();
  return html;
}

beforeEach(() => {
  baseTime += 3_600_000;   // 사례마다 한 시간씩 — 앞 사례의 속도 제한 창이 남지 않게
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(baseTime);
  state.cookieJar.clear();
  state.requestHeaders = new Headers({ "x-request-id": REQUEST_ID });
  otherCalls.length = 0;
  consoleLines.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv("ADMIN_USER", FAKE_ADMIN_ID);
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("OBSERVE_URL", FAKE_OBSERVE_URL);
  vi.stubEnv("OBSERVE_SECRET", FAKE_OBSERVE_SECRET);
  vi.stubEnv("ALERT_URL", FAKE_ALERT_URL);
  vi.stubEnv("ALERT_SECRET", FAKE_ALERT_SECRET);
  vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
  vi.stubEnv("DEPLOY_MASTER_URL", FAKE_DEPLOY_MASTER_URL);
  vi.stubEnv("DEPLOY_SECRET", FAKE_DEPLOY_SECRET);
  vi.stubEnv("LOG_REDIS_URL", "");
  alert = createFakeAlertSettingsServer();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin === new URL(FAKE_ALERT_URL).origin) return alert.fetch(String(input), init);
    otherCalls.push(`${(init.method ?? "GET").toUpperCase()} ${url.origin}${url.pathname}`);
    throw new Error(`unexpected upstream ${url.hostname}`);
  }));
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("차례 1 출처 — 출처가 다르면 403 · 알림 서버를 부르지 않는다", () => {
  it.each([
    ["Origin 없음", null], ["다른 출처", "https://evil.example.test"], ["null", "null"], ["끝에 / 가 붙은 같은 출처", `${FAKE_ORIGIN}/`],
  ] as const)("%s → 403 JSON origin_rejected · 알림 서버 호출 0", async (_label, origin) => {
    useSession();
    const response = await post(testSendRequest({ origin }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ success: false, error: { code: "origin_rejected" } });
    expect(alert.requests).toHaveLength(0);
    expect(otherCalls).toEqual([]);
  });

  it("출처가 다르고 세션도 없으면 출처가 먼저 — 403", async () => {
    const response = await post(testSendRequest({ origin: "https://evil.example.test" }));
    expect(response.status).toBe(403);
    expect(alert.requests).toHaveLength(0);
  });
});

describe("차례 2 세션 — 없으면 다른 쓰기 동작과 같은 응답(401 JSON unauthorized) · 알림 서버를 부르지 않는다", () => {
  it.each([
    ["없음", (): string | undefined => undefined],
    ["위조(다른 키)", (): string | undefined => issueSessionToken("fake-other-signing-key-for-tests-0000000000", Date.now())],
    ["만료", (): string | undefined => issueSessionToken(FAKE_SIGNING_KEY, Date.now() - SESSION_LIFETIME_MILLISECONDS - 1000)],
  ] as [string, () => string | undefined][])("%s → 401 JSON · Set-Cookie 없음 · 알림 서버 호출 0", async (_label, makeToken) => {
    const token = makeToken();
    if (token !== undefined) state.cookieJar.set(SESSION_COOKIE_NAME, token);
    const response = await post();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ success: false, error: { code: "unauthorized" } });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(alert.requests).toHaveLength(0);
    expect(otherCalls).toEqual([]);
  });

  it("배포된 서버의 차례 — 세션이 없으면 middleware 가 먼저 401 · route 에 닿지 않는다", async () => {
    const request = testSendRequest();
    const gate = await middleware(new NextRequest(request.url, { method: "POST", headers: request.headers }));
    expect(gate.headers.get("x-middleware-next")).not.toBe("1");
    expect(gate.status).toBe(401);
    expect(alert.requests).toHaveLength(0);
  });
});

describe("메서드 — POST 만 받는다(GET 등은 내보내지 않는다 — Next 가 405)", () => {
  it("route 모듈은 POST 만 내보낸다", async () => {
    const module = await routeModule();
    expect(typeof module.POST).toBe("function");
    for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) expect(module[method], method).toBeUndefined();
  });
});

describe("차례 3 어드민 안의 속도 제한 — 세션마다 10초에 한 번(알림 서버의 30초 제한과 따로)", () => {
  it("같은 세션의 두 번째가 3초 뒤면 429 '잠시 뒤 다시' · '7초 뒤 다시' · 알림 서버 호출은 첫 번의 하나뿐", async () => {
    useSession();
    expect((await post()).status).toBe(200);
    vi.setSystemTime(Date.now() + 3_000);
    const limited = await post();
    const html = await expectResultPage(limited, 429);
    expect(textOf(html)).toContain("잠시 뒤 다시");
    expect(textOf(html)).toContain("7초 뒤 다시");
    expect(testSendCalls()).toHaveLength(1);
  });

  it("경계 — 9.999초 뒤는 막고('1초 뒤 다시') 10초 뒤는 받는다", async () => {
    useSession();
    const start = Date.now();
    expect((await post()).status).toBe(200);
    vi.setSystemTime(start + 9_999);
    const limited = await post();
    expect(limited.status).toBe(429);
    expect(textOf(await limited.text())).toContain("1초 뒤 다시");
    vi.setSystemTime(start + 10_000);
    expect((await post()).status).toBe(200);
    expect(testSendCalls()).toHaveLength(2);
  });

  it("세션마다 센다 — 다른 세션은 막히지 않는다", async () => {
    useSession(Date.now() - 60_000);
    expect((await post()).status).toBe(200);
    useSession(Date.now() - 120_000);
    expect((await post()).status).toBe(200);
    expect(testSendCalls()).toHaveLength(2);
  });

  it("로그 한 줄 — alert-test-send:rate_limited", async () => {
    useSession();
    await post();
    consoleLines.length = 0;
    vi.setSystemTime(Date.now() + 1_000);
    await post();
    expect(testSendLines()).toHaveLength(1);
    expect(testSendLines()[0]).toMatch(/:alert-test-send:rate_limited\b/);
  });
});

describe("차례 4 알림 서버 호출 — requested_by · 머리글 · 기한 28초(이 호출에만)", () => {
  it("POST /settings/test-send 한 번 · 본문 {requested_by: admin:<계정>}(다른 쓰기 동작과 같은 계정 표기) · 확인 값 · 비밀번호를 묻지 않는다(관측 서버 0)", async () => {
    useSession();
    const response = await post();
    expect(response.status).toBe(200);
    expect(alert.requests.map((request) => `${request.method} ${request.path}`)).toEqual(["POST /settings/test-send"]);
    expect(testSendCalls()[0].body).toEqual({ requested_by: `admin:${FAKE_ADMIN_ID}` });
    expect(otherCalls).toEqual([]);
  });

  it("머리글 — X-Alert-Settings-Secret(ALERT_SETTINGS_SECRET) · X-Alert-Secret 은 없다 · X-Caller-Service: admin · 그 요청의 X-Request-Id", async () => {
    useSession();
    await post();
    const [call] = testSendCalls();
    expect(call.headers.get(ALERT_SETTINGS_HEADER)).toBe(FAKE_ALERT_SETTINGS_SECRET);
    expect(call.headers.get("x-alert-secret")).toBeNull();
    expect(call.headers.get("x-caller-service")).toBe("admin");
    expect(call.headers.get("x-request-id")).toBe(REQUEST_ID);
  });

  it("기한은 이 호출에만 28초 — 이 요청이 거는 기한은 28000 하나(5초 기한의 호출이 없다)", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    useSession();
    await post();
    expect(timeoutSpy.mock.calls.map((call) => call[0])).toEqual([28_000]);
  });
});

describe("결과 화면의 갈래 — 서버가 그린 HTML · 모든 갈래에 '알림 설정으로 돌아가기'", () => {
  it("보냄 → 200 · 채널마다 성공 / 실패와 사유(알림 서버가 준 가린 사유 그대로)", async () => {
    useSession();
    const html = await expectResultPage(await post(), 200);
    expect(textOf(html)).toContain("시험 알림을 보냈습니다");
    const rows = rowsOf(html);
    expect(rows.discord.join(" ")).toContain("성공");
    expect(rows.discord.join(" ")).not.toContain("실패");
    expect(rows.slack.join(" ")).toContain("실패");
    expect(rows.slack.join(" ")).toContain("status 503");
  });

  it("보냄 — 알림 서버가 준 채널 이름 · 사유는 HTML 로 무력화해 그린다", async () => {
    alert.outcomes = [
      { channel: "<script>alert('channel')</script>", delivered: false, reason: "<img src=x onerror=alert(1)>" },
      { channel: "slack", delivered: false, reason: "\"><script>alert('reason')</script>" },
    ];
    useSession();
    const html = await expectResultPage(await post(), 200);
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
    const text = textOf(html);
    expect(text).toContain("<script>alert('channel')</script>");
    expect(text).toContain("<img src=x onerror=alert(1)>");
  });

  it("너무 잦음(알림 서버의 429) → 429 '잠시 뒤 다시' · '17초 뒤 다시'(알림 서버가 준 남은 초)", async () => {
    alert.override["POST /settings/test-send"] = () => tooSoonResponse(17);
    useSession();
    const html = await expectResultPage(await post(), 429);
    expect(textOf(html)).toContain("잠시 뒤 다시");
    expect(textOf(html)).toContain("17초 뒤 다시");
    expect(testSendCalls()).toHaveLength(1);
  });

  it("비밀값 없음(ALERT_SETTINGS_SECRET 이 비었다) → 503 · 이름 ALERT_SETTINGS_SECRET · 알림 서버를 부르지 않는다(ALERT_SECRET 으로 대신하지 않는다)", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    useSession();
    const html = await expectResultPage(await post(), 503);
    expect(textOf(html)).toContain("ALERT_SETTINGS_SECRET");
    expect(html).not.toContain(FAKE_ALERT_SECRET);
    expect(alert.requests).toHaveLength(0);
  });

  it("비밀값이 다름(알림 서버의 401) → 502 '설정 비밀값을 받지 않았습니다'", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "fake-different-settings-secret-d02");
    useSession();
    const html = await expectResultPage(await post(), 502);
    expect(textOf(html)).toContain("설정 비밀값을 받지 않았습니다");
    expect(html).not.toContain("fake-different-settings-secret-d02");
    expect(testSendCalls()).toHaveLength(1);
  });

  it("기한을 넘김 → 504 '결과를 알 수 없음 — 채널을 직접 확인' · '보냈을 수도' · 다시 보내지 않는다", async () => {
    alert.override["POST /settings/test-send"] = () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    useSession();
    const html = await expectResultPage(await post(), 504);
    const text = textOf(html);
    expect(text).toContain("결과를 알 수 없음 — 채널을 직접 확인");
    expect(text).toContain("보냈을 수도");
    expect(text).not.toContain("시험 알림을 보냈습니다");
    expect(testSendCalls()).toHaveLength(1);
  });

  it.each([
    ["보낸 뒤 끊김", () => Promise.reject(undiciFetchFailure("UND_ERR_SOCKET"))],
    ["cause 없는 실패", () => Promise.reject(fetchFailureWithoutCause())],
    ["알림 서버의 500", () => textResponse(leakyErrorBody(), 500)],
  ] as [string, () => Response | Promise<Response>][])("%s → 504 '결과를 알 수 없음' · 다시 보내지 않는다 · 원문 없음", async (_label, respond) => {
    alert.override["POST /settings/test-send"] = respond;
    useSession();
    const html = await expectResultPage(await post(), 504);
    expect(textOf(html)).toContain("결과를 알 수 없음 — 채널을 직접 확인");
    expect(testSendCalls()).toHaveLength(1);
  });

  it("닿지 않음(연결을 맺지 못함) → 502 '알림 서버에 닿지 않았습니다' · '결과를 알 수 없음'이라고 하지 않는다", async () => {
    alert.override["POST /settings/test-send"] = () => Promise.reject(undiciFetchFailure("ECONNREFUSED"));
    useSession();
    const html = await expectResultPage(await post(), 502);
    expect(textOf(html)).toContain("알림 서버에 닿지 않았습니다");
    expect(textOf(html)).not.toContain("결과를 알 수 없음");
    expect(testSendCalls()).toHaveLength(1);
  });

  it("그 밖(알림 서버의 422) → 502 '예상하지 못한 응답'", async () => {
    alert.override["POST /settings/test-send"] = () => jsonBody({ success: false, error: { code: "invalid_request", detail: "requested_by" } }, 422);
    useSession();
    const html = await expectResultPage(await post(), 502);
    expect(textOf(html)).toContain("예상하지 못한 응답");
  });
});

describe("로그 — 한 번에 한 줄(누가 · 결과의 갈래 · 요청 ID) · 채널의 사유 글 · 비밀값 · 주소는 싣지 않는다", () => {
  const outcomes: [string, () => void, string][] = [
    ["보냄", () => undefined, "sent"],
    ["너무 잦음(알림 서버)", () => { alert.override["POST /settings/test-send"] = () => tooSoonResponse(9); }, "too_soon"],
    ["비밀값 없음", () => { vi.stubEnv("ALERT_SETTINGS_SECRET", ""); }, "not_configured"],
    ["비밀값이 다름", () => { vi.stubEnv("ALERT_SETTINGS_SECRET", "fake-different-settings-secret-d02"); }, "unauthorized"],
    ["기한을 넘김", () => { alert.override["POST /settings/test-send"] = () => Promise.reject(new DOMException("timeout", "TimeoutError")); }, "unknown"],
    ["닿지 않음", () => { alert.override["POST /settings/test-send"] = () => Promise.reject(undiciFetchFailure("ECONNREFUSED")); }, "unreachable"],
    ["그 밖", () => { alert.override["POST /settings/test-send"] = () => jsonBody({ success: false, error: { code: "invalid_request" } }, 422); }, "unexpected"],
  ];
  for (const [label, arrange, word] of outcomes) {
    it(`${label} → 한 줄 '<요청 ID>:admin:alert-test-send:${word} account=${FAKE_ADMIN_ID}…'`, async () => {
      arrange();
      useSession();
      await post();
      const lines = testSendLines();
      expect(lines).toHaveLength(1);
      expect(lines[0].startsWith(`${REQUEST_ID}:`), lines[0]).toBe(true);
      expect(lines[0]).toMatch(new RegExp(`:alert-test-send:${word}\\b`));
      expect(lines[0]).toContain(`account=${FAKE_ADMIN_ID}`);
    });
  }

  it("채널의 사유 글은 싣지 않는다 — 보냄의 실패 사유(status 503 · auth_failed · 무력화할 글)가 로그 어디에도 없다", async () => {
    alert.outcomes = [
      { channel: "discord", delivered: false, reason: "status 503" },
      { channel: "mail", delivered: false, reason: "auth_failed" },
      { channel: "slack", delivered: false, reason: "reason-text-marker-r55" },
    ];
    useSession();
    await post();
    expect(testSendLines()).toHaveLength(1);
    const logged = consoleLines.join("\n");
    for (const reason of ["status 503", "auth_failed", "reason-text-marker-r55"]) expect(logged).not.toContain(reason);
  });

  it("비밀값 · 알림 서버의 주소 · 원문은 어느 갈래의 로그에도 없다", async () => {
    useSession();
    await post();
    alert.override["POST /settings/test-send"] = () => textResponse(leakyErrorBody(), 500);
    vi.setSystemTime(Date.now() + 11_000);
    await post();
    alert.override["POST /settings/test-send"] = () => Promise.reject(undiciFetchFailure("ECONNREFUSED"));
    vi.setSystemTime(Date.now() + 11_000);
    await post();
    expect(testSendLines()).toHaveLength(3);
    expectNoForbiddenText(consoleLines.join("\n"), ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  });
});

// ---- 계약이 비워 둔 둘(구현 task 에서 정함) — ① 계정 표기를 만들 수 없을 때 ② 어드민의 간격과 "비밀값 없음"의 차례 ----

describe("계정 표기를 만들 수 없으면(requestedByFor 가 null) — 다른 쓰기 동작처럼 422 · 알림 서버를 부르지 않는다", () => {
  it.each([["쌍점(:)이 든 계정", "fake:admin"], ["빈칸이 든 계정", "fake admin"], ["@ 가 든 계정", "fake@admin"]])("%s → 422 HTML · 알림 서버 호출 0 · 로그 account_not_allowed account=(not_allowed)", async (_label, account) => {
    vi.stubEnv("ADMIN_USER", account);
    useSession();
    const html = await expectResultPage(await post(), 422);
    expect(textOf(html)).toContain("이 계정 이름으로는 시험 알림을 보낼 수 없습니다");
    expect(html).not.toContain(account);
    expect(alert.requests).toHaveLength(0);
    expect(otherCalls).toEqual([]);
    const lines = testSendLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/:alert-test-send:account_not_allowed account=\(not_allowed\)$/);
    expect(lines[0]).not.toContain(account);
  });

  it("계정 표기가 막힌 요청은 간격을 먹지 않는다 — 계정을 고친 뒤 곧바로 보낼 수 있다", async () => {
    vi.stubEnv("ADMIN_USER", "fake:admin");
    useSession();
    expect((await post()).status).toBe(422);
    vi.stubEnv("ADMIN_USER", FAKE_ADMIN_ID);
    vi.setSystemTime(Date.now() + 1_000);
    expect((await post()).status).toBe(200);
    expect(testSendCalls()).toHaveLength(1);
  });
});

describe("비밀값 없음이 어드민의 간격보다 먼저 — 부르지도 않을 요청이 간격을 먹지 않는다", () => {
  it("간격 안에서도 비밀값이 없으면 429 가 아니라 503(설정을 먼저 알린다) · 알림 서버 호출은 첫 번의 하나뿐", async () => {
    useSession();
    expect((await post()).status).toBe(200);
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    vi.setSystemTime(Date.now() + 1_000);
    const html = await expectResultPage(await post(), 503);
    expect(textOf(html)).toContain("ALERT_SETTINGS_SECRET");
    expect(testSendCalls()).toHaveLength(1);
    expect(testSendLines().at(-1)).toMatch(/:alert-test-send:not_configured\b/);
  });

  it("비밀값 없음으로 막힌 요청은 간격을 먹지 않는다 — 비밀값을 넣은 뒤 곧바로 보낼 수 있다", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    useSession();
    expect((await post()).status).toBe(503);
    vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
    vi.setSystemTime(Date.now() + 1_000);
    expect((await post()).status).toBe(200);
    expect(testSendCalls()).toHaveLength(1);
  });
});

describe("어드민의 간격 — 시계가 뒤로 가도 오래 막지 않는다 · 간격 밖의 세션은 표에서 지운다", () => {
  it("보냄 → 시계를 5분 뒤로 → 같은 세션이 곧바로 받아진다(받은 시각이 지금보다 뒤면 낡은 값)", async () => {
    useSession(Date.now() - 10 * 60_000);   // 시계를 되돌려도 세션이 미래 발급이 되지 않게
    expect((await post()).status).toBe(200);
    vi.setSystemTime(Date.now() - 5 * 60_000);
    expect((await post()).status).toBe(200);
    expect(testSendCalls()).toHaveLength(2);
  });

  it("createTestSendInterval — 간격이 지난 세션은 다음 판정 때 표에서 지운다(간격 안의 세션은 남는다)", async () => {
    const { createTestSendInterval } = (await import("@/features/alert-settings/server/alert-test-send")) as typeof import("@/features/alert-settings/server/alert-test-send");
    const interval = createTestSendInterval(10_000);
    expect(interval.secondsUntilAllowed("session-a", 0)).toBeNull();
    expect(interval.secondsUntilAllowed("session-b", 5_000)).toBeNull();
    expect(interval.trackedSessionCount()).toBe(2);
    expect(interval.secondsUntilAllowed("session-c", 12_000)).toBeNull();   // a 는 간격 밖 → 지움 · b 는 간격 안
    expect(interval.trackedSessionCount()).toBe(2);
    expect(interval.secondsUntilAllowed("session-d", 60_000)).toBeNull();   // b · c 모두 간격 밖
    expect(interval.trackedSessionCount()).toBe(1);
  });

  it("createTestSendInterval — 받은 시각이 지금보다 뒤인 줄(시계가 뒤로 감)은 낡은 값으로 지우고 받는다", async () => {
    const { createTestSendInterval } = (await import("@/features/alert-settings/server/alert-test-send")) as typeof import("@/features/alert-settings/server/alert-test-send");
    const interval = createTestSendInterval(10_000);
    expect(interval.secondsUntilAllowed("session-a", 100_000)).toBeNull();
    expect(interval.secondsUntilAllowed("session-a", 103_000)).toBe(7);
    expect(interval.secondsUntilAllowed("session-a", 40_000)).toBeNull();
    expect(interval.secondsUntilAllowed("session-b", 41_000)).toBeNull();
    expect(interval.trackedSessionCount()).toBe(2);
  });
});

describe("알림 서버의 429 — 범위(this_slot · all_slots)를 말하지 않는다", () => {
  it("scope this_slot 의 429 → '잠시 뒤 다시' · '모든 자리'라는 말이 없다", async () => {
    alert.override["POST /settings/test-send"] = () => new Response(JSON.stringify({
      success: false, error: { code: "too_soon", retry_after_seconds: 12 }, data: { rate_limit: { interval_seconds: 30, scope: "this_slot" } },
    }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "12" } });
    useSession();
    const html = await expectResultPage(await post(), 429);
    expect(textOf(html)).toContain("12초 뒤 다시");
    expect(textOf(html)).not.toContain("모든 자리");
  });
});

describe("요청을 만들 수 없는 설정 — '모름'이 아니라 '설정 없음' · 아무것도 나가지 않는다", () => {
  it("한글이 든 설정용 비밀값 → 503 설정 없음 · 알림 서버 호출 0 · '결과를 알 수 없음'이 아니다 · 값이 화면 · 로그에 없다", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "가짜-설정-비밀값-한글");
    useSession();
    const html = await expectResultPage(await post(), 503);
    expect(textOf(html)).toContain("ALERT_SETTINGS_SECRET");
    expect(textOf(html)).not.toContain("결과를 알 수 없음");
    expect(html).not.toContain("가짜-설정-비밀값-한글");
    expect(alert.requests).toHaveLength(0);
    expect(otherCalls).toEqual([]);
    expect(testSendLines()).toHaveLength(1);
    expect(testSendLines()[0]).toMatch(/:alert-test-send:not_configured\b/);
    expect(consoleLines.join("\n")).not.toContain("가짜-설정-비밀값-한글");
  });

  it("계정 정보가 든 ALERT_URL → 503 설정 없음 · 호출 0 · 주소 · 계정 정보가 화면 · 로그에 없다", async () => {
    const withCredentials = new URL(FAKE_ALERT_URL);
    withCredentials.username = "fake-url-user";
    withCredentials.password = "fake-url-pass";
    vi.stubEnv("ALERT_URL", withCredentials.toString());
    useSession();
    const html = await expectResultPage(await post(), 503);
    expect(textOf(html)).not.toContain("결과를 알 수 없음");
    for (const word of ["fake-url-user", "fake-url-pass"]) {
      expect(html).not.toContain(word);
      expect(consoleLines.join("\n")).not.toContain(word);
    }
    expect(alert.requests).toHaveLength(0);
    expect(otherCalls).toEqual([]);
  });
});

describe("요청을 만들 수 없는 설정은 어드민의 간격을 먹지 않는다 — 같은 설정으로 다시 눌러도 503(429 에 가려지지 않는다)", () => {
  it("한글이 든 설정용 비밀값으로 두 번 → 둘 다 503 · 호출 0 · 로그 둘 다 not_configured", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "가짜-설정-비밀값-한글");
    useSession();
    expect((await post()).status).toBe(503);
    vi.setSystemTime(Date.now() + 1_000);
    expect((await post()).status).toBe(503);
    expect(alert.requests).toHaveLength(0);
    expect(testSendLines().map((line) => /:alert-test-send:(\w+)/.exec(line)?.[1])).toEqual(["not_configured", "not_configured"]);
  });

  it("계정 정보가 든 ALERT_URL 로 두 번 → 둘 다 503 · 호출 0", async () => {
    const withCredentials = new URL(FAKE_ALERT_URL);
    withCredentials.username = "fake-url-user";
    withCredentials.password = "fake-url-pass";
    vi.stubEnv("ALERT_URL", withCredentials.toString());
    useSession();
    expect((await post()).status).toBe(503);
    vi.setSystemTime(Date.now() + 1_000);
    expect((await post()).status).toBe(503);
    expect(alert.requests).toHaveLength(0);
  });

  it("고친 뒤에는 곧바로 보낼 수 있다 — 막힌 요청이 간격을 남기지 않았다", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "가짜-설정-비밀값-한글");
    useSession();
    expect((await post()).status).toBe(503);
    vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
    vi.setSystemTime(Date.now() + 1_000);
    expect((await post()).status).toBe(200);
    expect(testSendCalls()).toHaveLength(1);
  });
});
