/** 감시 대상의 편집 · 되돌리기 — 네 쓰기 경로(명세 ⑦ "A3 의 계약" · 2절 "어드민의 쓰기 차례" · "화면 · 응답 · 기록에 IP 가 나오지 않는다").
 *   POST /api/alert-settings/monitors/add · /monitors/edit · /monitors/remove · /api/alert-settings/revisions/restore — 스크립트 없는 폼(urlencoded).
 * 실제 route · 실제 설정 읽기 · 실제 세션 검증 · 실제 loginService(argon2 · 잠금 판정 — 다른 쓰기 동작의 비밀번호 재확인 그대로) +
 * 가짜 전역 fetch(알림 서버 — alert-monitor-test-fakes · 관측 서버 — 로그인 시도 · 그 밖의 곳을 부르면 실패).
 * 고정하는 계약:
 * - 차례(네 동작 모두): 출처(403 JSON) → 세션(401 JSON) → 계정 표기(422 HTML) → 설정(ALERT_URL · ALERT_SETTINGS_SECRET — 503 HTML) → 입력. 앞이 거절하면 알림 서버 호출 0.
 * - 두 걸음. 첫 POST(확인 값 칸이 없다) = 확인 화면(200 — 무엇이 어떻게 바뀌는가 + 숨은 칸(내용 · base_revision · confirmation)).
 *   더하기 · 고치기: 알림 서버의 probe 를 한 번 불러 본 결과(정상 / 정상이 아님과 사유 / 너무 잦아 못 불러 봄 — 어느 쪽이든 저장 단추) · 비밀번호 칸이 없다.
 *   빼기 · 되돌리기: 비밀번호 칸이 있다 · 빼는 대상이 지금 장애면 "진행 중인 장애가 감시에서 뺌으로 닫힙니다" · 되돌리기는 그 판과 지금의 차이.
 * - 둘째 POST: 확인 값(계정 · 동작 · 내용 · 그때의 최신 판 번호 · 5분)이 맞아야 — 아니면 쓰지 않는다(낡음 410 · 틀림 400). 빼기 · 되돌리기는 그다음 비밀번호(틀리면 401 · 로그인 실패로 센다 · 쓰지 않는다).
 *   그다음 최신 판의 목록에 한 가지 변경만 얹은 목록 전체를 POST /settings/revisions `{requested_by, base_revision, monitors}` 로(되돌리기는 POST /settings/revisions/{id}/restore) — 한 번만.
 * - 결과 화면(HTML · no-store · 스크립트 없음 · 모든 갈래에 "알림 설정으로 돌아가기"): 저장됨 200 · 그사이 바뀜 409 · 검사 실패 422(errors[] 를 사람의 말로) · 바뀐 것 없음 422 ·
 *   확인 값 낡음 410 / 틀림 400 · 비밀번호 틀림 401 · 설정 없음 503 · 비밀값 다름 502 · 닿지 않음 502 · 모름 504("저장됐을 수도") · 판 기능을 쓸 수 없음 503.
 * - 로그 한 요청에 한 줄 `alert-monitor:<결과> account=<계정> action=<동작> target=<이름|-> revision=<판|->` — 비밀값 · 주소 · 비밀번호 · 확인 값 없음.
 * 구현 모듈은 사례 안에서 불러온다(구현이 없을 때 이 파일의 사례만 빨강이고 다른 파일은 그대로 돈다). */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

import { hash } from "@node-rs/argon2";
import { NextRequest } from "next/server";
import { ALERT_SETTINGS_FORBIDDEN_IN_RESULTS, ALERT_SETTINGS_HEADER, FAKE_ALERT_SETTINGS_SECRET } from "@/features/alert-settings/lib/alert-settings-test-fakes";
import {
  BACKEND_DEPS_LINE, BACKEND_LINE, FRONT_LINE, createFakeAlertMonitorServer, monitorLine, type FakeAlertMonitorServer, type FakeMonitorLine,
} from "@/features/alert-settings/lib/alert-monitor-test-fakes";
import { SESSION_COOKIE_NAME, SESSION_LIFETIME_MILLISECONDS, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_PASSWORD, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { fetchFailureWithoutCause, undiciFetchFailure } from "@/features/deploy-redeploy/lib/redeploy-test-fakes";
import { middleware } from "@/middleware";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_DEPLOY_MASTER_URL, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, expectNoForbiddenText,
  jsonBody, leakyErrorBody, textResponse,
} from "@/shared/lib/upstream-test-fakes";

type Action = "add" | "edit" | "remove" | "restore";
type Fields = Record<string, string | string[] | null>;

const ACTIONS: readonly Action[] = ["add", "edit", "remove", "restore"];
const ROUTE_PATHS: Record<Action, string> = {
  add: "/api/alert-settings/monitors/add",
  edit: "/api/alert-settings/monitors/edit",
  remove: "/api/alert-settings/monitors/remove",
  restore: "/api/alert-settings/revisions/restore",
};
const ROUTE_MODULES: Record<Action, () => Promise<Record<string, unknown>>> = {
  add: () => import("@/app/api/alert-settings/monitors/add/route") as Promise<Record<string, unknown>>,
  edit: () => import("@/app/api/alert-settings/monitors/edit/route") as Promise<Record<string, unknown>>,
  remove: () => import("@/app/api/alert-settings/monitors/remove/route") as Promise<Record<string, unknown>>,
  restore: () => import("@/app/api/alert-settings/revisions/restore/route") as Promise<Record<string, unknown>>,
};

/** 첫 걸음의 칸 — 화면의 폼이 보내는 것. */
const FIRST_FIELDS: Record<Action, Fields> = {
  add: { name: "llm-new", address_variable: "MONITOR_LLM_URL", path: "/v1/health", expect: "status" },
  // 고치기는 이름을 바꾸지 않는다(사용자가 정한 것 — 12-10 16:14) — 대상(target)과 세 칸만 보낸다
  edit: { target: "front", address_variable: "MONITOR_FRONT_URL", path: "/ready", expect: "status" },
  remove: { target: "front" },
  restore: { revision: "2" },
};
const NEW_LINE = monitorLine("llm-new", "MONITOR_LLM_URL", "/v1/health", "status");
const EDITED_FRONT = monitorLine("front", "MONITOR_FRONT_URL", "/ready", "status");
const NEEDS_PASSWORD: Record<Action, boolean> = { add: false, edit: false, remove: true, restore: true };

const REQUEST_ID = "alert_monitor_change_trace_09";
const LOGIN_SERVICE_KEY = Symbol.for("study-note-admin.login-service");
/** 틀린 비밀번호 — 응답 · 로그 어디에도 나오면 안 되는 표시 글자. */
const WRONG_PASSWORD = "fake-wrong-password-marker-pw8";
const REQUESTED_BY = `admin:${FAKE_ADMIN_ID}`;

let passwordHash = "";
let baseTime = Date.UTC(2026, 11, 10, 0, 0, 0);
let alert: FakeAlertMonitorServer;
type ObserveResponder = (body: Record<string, unknown>) => Response | Promise<Response>;
let respondAttempt: ObserveResponder;
const observeCalls: { path: string; body: Record<string, unknown> }[] = [];
/** 모든 바깥 호출의 차례(메서드 + 주소의 경로) */
const callOrder: string[] = [];
const otherCalls: string[] = [];
const consoleLines: string[] = [];

const verdict = (overrides: Record<string, unknown> = {}) =>
  jsonBody({ success: true, data: { allowed: true, outcome: "success", locked_until: null, lock_started: false, failures: 0, ...overrides } });
const normalObserve: ObserveResponder = (body) => (body.credential_ok ? verdict() : verdict({ allowed: false, outcome: "failure", failures: 1 }));
const attemptCalls = () => observeCalls.filter((call) => call.path === "/auth/attempts");
const monitorLines = () => consoleLines.filter((line) => line.includes(":alert-monitor:"));

interface RequestOptions { origin?: string | null; contentType?: string | null; rawBody?: string }

function formRequest(action: Action, fields: Fields, options: RequestOptions = {}): Request {
  const headers = new Headers({ "x-real-ip": "198.51.100.77", "user-agent": "FakeBrowser/1.0", "x-request-id": REQUEST_ID });
  if (options.contentType !== null) headers.set("content-type", options.contentType ?? "application/x-www-form-urlencoded");
  if (options.origin !== null) headers.set("origin", options.origin ?? FAKE_ORIGIN);
  let body = options.rawBody;
  if (body === undefined) {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(fields)) {
      if (value === null) continue;
      for (const each of Array.isArray(value) ? value : [value]) search.append(name, each);
    }
    body = search.toString();
  }
  return new Request(new URL(ROUTE_PATHS[action], FAKE_ORIGIN), { method: "POST", headers, body });
}

async function post(action: Action, fields: Fields, options: RequestOptions = {}): Promise<Response> {
  const module = await ROUTE_MODULES[action]();
  return (module.POST as (request: Request) => Promise<Response>)(formRequest(action, fields, options));
}

function useSession(issuedAt = Date.now() - 60_000) {
  state.cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, issuedAt));
}

function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&#36;/g, "$").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

function unescapeAttribute(text: string): string {
  return text.replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

interface ParsedForm { action: string; method: string; hidden: Record<string, string>; passwordInput: string | null; button: string; inputs: string[] }

/** 확인 화면의 폼(첫째) — action · 숨은 칸(이스케이프를 푼 값) · 비밀번호 칸 · 단추의 글. 없으면 null. */
function formOf(html: string): ParsedForm | null {
  const form = /<form([^>]*)>([\s\S]*?)<\/form>/.exec(html);
  if (form === null) return null;
  const hidden: Record<string, string> = {};
  const inputs = [...form[2].matchAll(/<input[^>]*>/g)].map((match) => match[0]);
  for (const input of inputs) {
    if (!/type="hidden"/.test(input)) continue;
    const name = /name="([^"]*)"/.exec(input)?.[1];
    if (name !== undefined) hidden[name] = unescapeAttribute(/value="([^"]*)"/.exec(input)?.[1] ?? "");
  }
  return {
    action: unescapeAttribute(/action="([^"]*)"/.exec(form[1])?.[1] ?? ""),
    method: (/method="([^"]*)"/.exec(form[1])?.[1] ?? "").toLowerCase(),
    hidden,
    passwordInput: inputs.find((input) => /type="password"/.test(input)) ?? null,
    button: textOf(/<button[^>]*type="submit"[^>]*>([\s\S]*?)<\/button>/.exec(form[2])?.[1] ?? "").trim(),
    inputs,
  };
}

/** 모든 결과 · 확인 화면의 공통 — HTML · no-store · 스크립트 없음 · "알림 설정으로 돌아가기" · 비밀값 · 주소 · 원문 · 비밀번호 없음 · 쿠키를 놓지 않는다. */
async function expectPage(response: Response, status: number): Promise<string> {
  const html = await response.text();
  expect(response.status, textOf(html).slice(0, 240)).toBe(status);
  expect(response.headers.get("content-type") ?? "").toContain("text/html");
  expect(response.headers.get("cache-control") ?? "").toContain("no-store");
  expect(html).not.toMatch(/<script/i);
  // 그사이 바뀜(409)의 링크는 "알림 설정으로 돌아가 다시 보기" 하나 — 리뷰 뒤에 더한 계약. 그 밖의 갈래는 "알림 설정으로 돌아가기"
  expect(html).toMatch(/<a[^>]*href="\/alert-settings"[^>]*>\s*알림 설정으로 돌아가(기| 다시 보기)\s*<\/a>/);
  expectNoForbiddenText(html, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  for (const word of [FAKE_PASSWORD, WRONG_PASSWORD, FAKE_SIGNING_KEY]) expect(html).not.toContain(word);
  expect(response.headers.get("set-cookie")).toBeNull();
  return html;
}

/** 첫 걸음 → 확인 화면(200)의 숨은 칸. */
async function confirmationStep(action: Action, fields: Fields = FIRST_FIELDS[action]): Promise<Record<string, string>> {
  const html = await expectPage(await post(action, fields), 200);
  const form = formOf(html);
  expect(form, `${action} 확인 화면의 폼`).not.toBeNull();
  return form!.hidden;
}

/** 두 걸음 — 확인 화면의 숨은 칸 그대로(+ 빼기 · 되돌리기는 비밀번호). */
async function confirmedChange(action: Action, fields: Fields = FIRST_FIELDS[action], password: string = FAKE_PASSWORD): Promise<Response> {
  const hidden = await confirmationStep(action, fields);
  return post(action, NEEDS_PASSWORD[action] ? { ...hidden, password } : hidden);
}

beforeAll(async () => {
  passwordHash = await hash(FAKE_PASSWORD, { algorithm: 2 });
});

beforeEach(() => {
  baseTime += 3_600_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(baseTime);
  delete (globalThis as Record<symbol, unknown>)[LOGIN_SERVICE_KEY];
  state.cookieJar.clear();
  state.requestHeaders = new Headers({ "x-request-id": REQUEST_ID });
  observeCalls.length = 0;
  callOrder.length = 0;
  otherCalls.length = 0;
  consoleLines.length = 0;
  respondAttempt = normalObserve;
  vi.unstubAllEnvs();
  vi.stubEnv("ADMIN_USER", FAKE_ADMIN_ID);
  vi.stubEnv("ADMIN_PASSWORD_HASH", passwordHash);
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
  alert = createFakeAlertMonitorServer();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    callOrder.push(`${method} ${url.origin}${url.pathname}`);
    if (url.origin === new URL(FAKE_OBSERVE_URL).origin) {
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      observeCalls.push({ path: url.pathname, body });
      if (url.pathname === "/auth/attempts") return respondAttempt(body);
      return jsonBody({ success: true, data: {} });
    }
    if (url.origin === new URL(FAKE_ALERT_URL).origin) return alert.fetch(String(input), init);
    otherCalls.push(`${method} ${url.origin}${url.pathname}`);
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

// ---------------------------------------------------------------- 차례(네 동작 모두)

describe("차례 — 출처 → 세션 → 계정 표기 → 설정 → 입력 · 앞이 거절하면 알림 서버 호출 0", () => {
  for (const action of ACTIONS) {
    describe(action, () => {
      it.each([
        ["Origin 없음", null], ["다른 출처", "https://evil.example.test"], ["null", "null"], ["끝에 / 가 붙은 같은 출처", `${FAKE_ORIGIN}/`],
      ] as const)("출처: %s → 403 JSON origin_rejected · 알림 서버 · 관측 서버 0", async (_label, origin) => {
        useSession();
        const response = await post(action, { ...FIRST_FIELDS[action], password: FAKE_PASSWORD }, { origin });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ success: false, error: { code: "origin_rejected" } });
        expect(alert.requests).toHaveLength(0);
        expect(observeCalls).toHaveLength(0);
        expect(otherCalls).toEqual([]);
      });

      it("출처가 다르고 세션도 없으면 출처가 먼저 — 403", async () => {
        const response = await post(action, FIRST_FIELDS[action], { origin: "https://evil.example.test" });
        expect(response.status).toBe(403);
        expect(alert.requests).toHaveLength(0);
      });

      it.each([
        ["없음", (): string | undefined => undefined],
        ["위조(다른 키)", (): string | undefined => issueSessionToken("fake-other-signing-key-for-tests-0000000000", Date.now())],
        ["만료", (): string | undefined => issueSessionToken(FAKE_SIGNING_KEY, Date.now() - SESSION_LIFETIME_MILLISECONDS - 1000)],
      ] as [string, () => string | undefined][])("세션: %s → 401 JSON unauthorized(다른 쓰기 동작과 같다) · Set-Cookie 없음 · 호출 0", async (_label, makeToken) => {
        const token = makeToken();
        if (token !== undefined) state.cookieJar.set(SESSION_COOKIE_NAME, token);
        const response = await post(action, FIRST_FIELDS[action]);
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ success: false, error: { code: "unauthorized" } });
        expect(response.headers.get("set-cookie")).toBeNull();
        expect(alert.requests).toHaveLength(0);
        expect(observeCalls).toHaveLength(0);
      });

      it("세션이 없고 계정 표기도 만들 수 없으면 세션이 먼저 — 401", async () => {
        vi.stubEnv("ADMIN_USER", "fake:admin");
        const response = await post(action, FIRST_FIELDS[action]);
        expect(response.status).toBe(401);
        expect(alert.requests).toHaveLength(0);
      });

      it("배포된 서버의 차례 — 세션이 없으면 middleware 가 먼저 401 · route 에 닿지 않는다", async () => {
        const request = formRequest(action, FIRST_FIELDS[action]);
        const gate = await middleware(new NextRequest(request.url, { method: "POST", headers: request.headers, body: await request.clone().text() }));
        expect(gate.headers.get("x-middleware-next")).not.toBe("1");
        expect(gate.status).toBe(401);
        expect(alert.requests).toHaveLength(0);
      });

      it.each([["쌍점(:)이 든 계정", "fake:admin"], ["빈칸이 든 계정", "fake admin"], ["@ 가 든 계정", "fake@admin"]])(
        "계정 표기: %s → 422 HTML '이 계정 이름으로는' · 호출 0 · 로그 account_not_allowed account=(not_allowed)", async (_label, account) => {
          vi.stubEnv("ADMIN_USER", account);
          useSession();
          const html = await expectPage(await post(action, FIRST_FIELDS[action]), 422);
          expect(textOf(html)).toContain("이 계정 이름으로는");
          expect(html).not.toContain(account);
          expect(alert.requests).toHaveLength(0);
          const lines = monitorLines();
          expect(lines).toHaveLength(1);
          expect(lines[0]).toMatch(/:alert-monitor:account_not_allowed\b/);
          expect(lines[0]).toContain("account=(not_allowed)");
          expect(lines[0]).not.toContain(account);
        });

      it("계정 표기를 만들 수 없고 설정도 없으면 계정이 먼저 — 422", async () => {
        vi.stubEnv("ADMIN_USER", "fake:admin");
        vi.stubEnv("ALERT_SETTINGS_SECRET", "");
        useSession();
        expect((await post(action, FIRST_FIELDS[action])).status).toBe(422);
        expect(alert.requests).toHaveLength(0);
      });

      it.each([
        ["설정용 비밀값이 비었다", "ALERT_SETTINGS_SECRET", ""],
        ["설정용 비밀값에 머리글로 실을 수 없는 글자", "ALERT_SETTINGS_SECRET", "가짜-설정-비밀값-한글"],
        ["ALERT_URL 이 없다", "ALERT_URL", ""],
        ["ALERT_URL 이 http(s) 가 아니다", "ALERT_URL", "alert.example.test:16000"],
      ] as const)("설정: %s → 503 HTML 'ALERT_SETTINGS_SECRET' · 호출 0 · ALERT_SECRET 으로 대신하지 않는다", async (_label, name, value) => {
        vi.stubEnv(name, value);
        useSession();
        const html = await expectPage(await post(action, FIRST_FIELDS[action]), 503);
        expect(textOf(html)).toContain("ALERT_SETTINGS_SECRET");
        expect(html).not.toContain("가짜-설정-비밀값-한글");
        expect(alert.requests).toHaveLength(0);
        expect(consoleLines.join("\n")).not.toContain("가짜-설정-비밀값-한글");
        expect(monitorLines().at(-1)).toMatch(/:alert-monitor:not_configured\b/);
      });

      it("설정이 없고 입력도 꼴이 아니면 설정이 먼저 — 503(입력은 설정 뒤에 본다)", async () => {
        vi.stubEnv("ALERT_SETTINGS_SECRET", "");
        useSession();
        const response = await post(action, FIRST_FIELDS[action], { contentType: "application/json", rawBody: JSON.stringify(FIRST_FIELDS[action]) });
        expect(response.status).toBe(503);
        expect(alert.requests).toHaveLength(0);
      });

      it("route 모듈은 POST 만 내보낸다(GET 등은 Next 가 405)", async () => {
        const module = await ROUTE_MODULES[action]();
        expect(typeof module.POST).toBe("function");
        for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) expect(module[method], method).toBeUndefined();
      });
    });
  }
});

// ---------------------------------------------------------------- 입력의 꼴

describe("입력의 꼴 — 폼으로만 · 칸마다 하나 · 뻔한 것은 어드민이 거절(불러 보기 · 쓰기 0)", () => {
  const malformed: [string, Action, Fields, RequestOptions][] = [
    ["JSON 본문", "add", {}, { contentType: "application/json", rawBody: JSON.stringify(FIRST_FIELDS.add) }],
    ["Content-Type 접두만 같음", "add", FIRST_FIELDS.add, { contentType: "application/x-www-form-urlencodedevil" }],
    ["본문 4KB 넘음", "add", { ...FIRST_FIELDS.add, path: `/${"a".repeat(4_200)}` }, {}],
    ["같은 칸이 둘", "add", { ...FIRST_FIELDS.add, name: ["llm-new", "llm-two"] }, {}],
    ["칸이 빠짐(경로)", "add", { ...FIRST_FIELDS.add, path: null }, {}],
    ["자유 주소 칸(address)", "add", { ...FIRST_FIELDS.add, address: "http://10.0.0.1:8080/health" }, {}],
    ["보낸 사람을 브라우저가 정함(requested_by)", "add", { ...FIRST_FIELDS.add, requested_by: "admin:someone-else" }, {}],
    ["고치기에 대상이 없음", "edit", { ...FIRST_FIELDS.edit, target: null }, {}],
    ["빼기에 대상이 둘", "remove", { target: ["front", "backend"] }, {}],
    ["되돌리기의 판 번호가 수가 아님", "restore", { revision: "abc" }, {}],
    ["되돌리기의 판 번호 0", "restore", { revision: "0" }, {}],
    ["되돌리기의 판 번호 음수", "restore", { revision: "-1" }, {}],
  ];
  for (const [label, action, fields, options] of malformed) {
    it(`${action} · ${label} → 400 '요청의 꼴이 맞지 않습니다' · 불러 보기 · 쓰기 0`, async () => {
      useSession();
      const html = await expectPage(await post(action, fields, options), 400);
      expect(textOf(html)).toContain("요청의 꼴이 맞지 않습니다");
      expect(alert.probes()).toHaveLength(0);
      expect(alert.writes()).toHaveLength(0);
      expect(observeCalls).toHaveLength(0);
    });
  }

  const invalidInput: [string, Action, Fields, string][] = [
    ["이름에 대문자", "add", { ...FIRST_FIELDS.add, name: "LLM" }, "이름"],
    ["이름 41자", "add", { ...FIRST_FIELDS.add, name: "a".repeat(41) }, "이름"],
    ["경로가 / 로 시작하지 않음", "add", { ...FIRST_FIELDS.add, path: "health" }, "경로"],
    ["경로에 ..", "add", { ...FIRST_FIELDS.add, path: "/a/../b" }, "경로"],
    ["경로에 //", "add", { ...FIRST_FIELDS.add, path: "//evil.example.test/x" }, "경로"],
    ["경로에 질의", "add", { ...FIRST_FIELDS.add, path: "/health?x=1" }, "경로"],
    ["경로에 ${…}", "add", { ...FIRST_FIELDS.add, path: "/${ALERT_SECRET}" }, "경로"],
    ["경로에 @", "add", { ...FIRST_FIELDS.add, path: "/a@b" }, "경로"],
    ["모르는 정상의 기준", "add", { ...FIRST_FIELDS.add, expect: "body" }, "정상의 기준"],
    ["주소 설정이 아닌 설정 이름(ALERT_SECRET)", "add", { ...FIRST_FIELDS.add, address_variable: "ALERT_SECRET" }, "주소 설정"],
    ["주소 설정 자리에 주소", "add", { ...FIRST_FIELDS.add, address_variable: "http://10.0.0.1:8080" }, "주소 설정"],
    ["알림 서버의 목록에 없는 주소 설정", "add", { ...FIRST_FIELDS.add, address_variable: "MONITOR_OTHER_URL" }, "주소 설정"],
    ["고치기 — 경로에 ..", "edit", { ...FIRST_FIELDS.edit, path: "/../x" }, "경로"],
    ["고치기 — 목록에 없는 주소 설정", "edit", { ...FIRST_FIELDS.edit, address_variable: "MONITOR_OTHER_URL" }, "주소 설정"],
  ];
  for (const [label, action, fields, fieldLabel] of invalidInput) {
    it(`${action} · ${label} → 422 · 칸 '${fieldLabel}' · 불러 보기 · 쓰기 0`, async () => {
      useSession();
      const html = await expectPage(await post(action, fields), 422);
      expect(textOf(html)).toContain(fieldLabel);
      expect(alert.probes()).toHaveLength(0);
      expect(alert.writes()).toHaveLength(0);
    });
  }
});

// ---------------------------------------------------------------- 더하기 · 고치기

describe("더하기 · 고치기의 첫 걸음 — probe 로 한 번 불러 본 결과 + 확인 값 · 비밀번호 칸이 없다 · 쓰지 않는다", () => {
  it("더하기 → 200 확인 화면 · 더해지는 것(이름 · 가린 주소 · 기준) · '정상' · 저장 단추 · 숨은 칸(내용 · base_revision = 최신 판 · am1 확인 값) · 쓰기 0", async () => {
    useSession();
    const html = await expectPage(await post("add", FIRST_FIELDS.add), 200);
    const text = textOf(html);
    expect(text).toContain("llm-new");
    expect(text).toContain("${MONITOR_LLM_URL}/v1/health");
    expect(text).toContain("status");
    expect(text).toContain("정상");
    expect(text).not.toContain("정상이 아님");
    const form = formOf(html)!;
    expect(form.action).toBe(ROUTE_PATHS.add);
    expect(form.method).toBe("post");
    expect(form.passwordInput).toBeNull();
    expect(form.button).toContain("저장");
    expect(form.hidden).toEqual({ ...FIRST_FIELDS.add, base_revision: "3", confirmation: form.hidden.confirmation });
    expect(form.hidden.confirmation).toMatch(/^am1\.\d+\.[A-Za-z0-9_-]{43}$/);
    expect(alert.writes()).toHaveLength(0);
    expect(observeCalls).toHaveLength(0);
  });

  it("probe 의 본문은 칸 셋 그대로 {address_variable, path, expect} · 한 번", async () => {
    useSession();
    await post("add", FIRST_FIELDS.add);
    expect(alert.probes()).toHaveLength(1);
    expect(alert.probes()[0].body).toEqual({ address_variable: "MONITOR_LLM_URL", path: "/v1/health", expect: "status" });
  });

  it("고치기 → 확인 화면에 지금 → 바뀐 것(가린 주소 둘) · probe 는 바뀐 주소로 · 비밀번호 칸 없음 · 숨은 칸에 대상", async () => {
    useSession();
    const html = await expectPage(await post("edit", FIRST_FIELDS.edit), 200);
    const text = textOf(html);
    expect(text).toContain("${MONITOR_FRONT_URL}/healthz");
    expect(text).toContain("${MONITOR_FRONT_URL}/ready");
    expect(alert.probes()[0].body).toEqual({ address_variable: "MONITOR_FRONT_URL", path: "/ready", expect: "status" });
    const form = formOf(html)!;
    expect(form.action).toBe(ROUTE_PATHS.edit);
    expect(form.passwordInput).toBeNull();
    expect(form.hidden).toEqual({ ...FIRST_FIELDS.edit, base_revision: "3", confirmation: form.hidden.confirmation });
    expect(alert.writes()).toHaveLength(0);
  });

  it("정상이 아님 → '정상이 아님'과 알림 서버가 준 사유(status 503) · 그래도 저장 단추가 있다", async () => {
    alert.probeResult = { healthy: false, reason: "status 503" };
    useSession();
    const html = await expectPage(await post("add", FIRST_FIELDS.add), 200);
    expect(textOf(html)).toContain("정상이 아님");
    expect(textOf(html)).toContain("status 503");
    expect(formOf(html)!.button).toContain("저장");
    expect(formOf(html)!.hidden.confirmation).toMatch(/^am1\./);
  });

  it("너무 잦음(알림 서버의 429) → '너무 잦아 불러 보지 못했습니다' · 그래도 저장 단추가 있다 · '정상'이라고 하지 않는다", async () => {
    alert.probeRetryAfterSeconds = 4;
    useSession();
    const html = await expectPage(await post("add", FIRST_FIELDS.add), 200);
    const text = textOf(html);
    expect(text).toContain("너무 잦아 불러 보지 못했습니다");
    expect(text).not.toMatch(/불러 본 결과[^.]*정상(?!이 아님)/);
    expect(formOf(html)!.button).toContain("저장");
  });

  it("알림 서버가 준 사유는 무력화해 그린다(태그가 되지 않는다)", async () => {
    alert.probeResult = { healthy: false, reason: "<script>alert('reason')</script><img src=x onerror=alert(1)>" };
    useSession();
    const html = await expectPage(await post("add", FIRST_FIELDS.add), 200);
    expect(html).not.toContain("<img src=x");
    expect(textOf(html)).toContain("<script>alert('reason')</script>");
  });

  it("base_revision 은 그때 저장된 최신 판 — 도는 판(3)보다 최신(4)이 크면 4", async () => {
    alert.addRevision([BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE, monitorLine("docs", "MONITOR_FRONT_URL", "/docs", "status")]);
    useSession();
    const hidden = await confirmationStep("add");
    expect(hidden.base_revision).toBe("4");
  });

  it("고치기 — 대상이 최신 판의 목록에 없으면 409 '그사이 바뀌었습니다' · 불러 보기 · 쓰기 0", async () => {
    useSession();
    const html = await expectPage(await post("edit", { ...FIRST_FIELDS.edit, target: "gone" }), 409);
    expect(textOf(html)).toContain("그사이 바뀌었습니다");
    expect(alert.probes()).toHaveLength(0);
    expect(alert.writes()).toHaveLength(0);
  });
});

describe("더하기 · 고치기의 둘째 걸음 — 최신 판의 목록에 한 가지 변경만 얹은 목록 전체를 한 번 쓴다", () => {
  it("더하기 → 200 '저장했습니다' · '판 4' · '다음 감시 바퀴' · 본문 = 판 3 의 목록 그대로(차례 · 칸) + 새 줄 끝에 · base_revision 3 · requested_by admin:<계정>", async () => {
    useSession();
    const html = await expectPage(await confirmedChange("add"), 200);
    const text = textOf(html);
    expect(text).toContain("저장했습니다");
    expect(text).toContain("판 4");
    expect(text).toContain("다음 감시 바퀴");
    expect(alert.writes()).toHaveLength(1);
    expect(alert.writes()[0].path).toBe("/settings/revisions");
    expect(alert.writes()[0].body).toEqual({ requested_by: REQUESTED_BY, base_revision: 3, monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE, NEW_LINE] });
    expect(alert.revisions.at(-1)).toMatchObject({ id: 4, created_by: `admin·${FAKE_ADMIN_ID}` });
  });

  it("둘째 걸음은 다시 불러 보지 않는다 — probe 는 첫 걸음의 한 번뿐 · 비밀번호를 묻지 않는다(로그인 흐름 0)", async () => {
    useSession();
    await confirmedChange("add");
    expect(alert.probes()).toHaveLength(1);
    expect(attemptCalls()).toHaveLength(0);
  });

  it("고치기 → 그 줄만 바뀐다 · 다른 줄 · 차례는 그대로", async () => {
    useSession();
    expect((await confirmedChange("edit")).status).toBe(200);
    expect(alert.writes()[0].body).toEqual({ requested_by: REQUESTED_BY, base_revision: 3, monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, EDITED_FRONT] });
  });

  it("고치기로 쓴 목록 — 그 줄의 이름은 target 그대로 · 세 칸(주소 설정 · 경로 · 기준)만 바뀐다 · 자리(차례) 그대로", async () => {
    useSession();
    const fields = { target: "backend-deps", address_variable: "MONITOR_LLM_URL", path: "/deps", expect: "status" };
    expect((await confirmedChange("edit", fields)).status).toBe(200);
    expect(alert.writes()[0].body).toEqual({
      requested_by: REQUESTED_BY, base_revision: 3, monitors: [BACKEND_LINE, monitorLine("backend-deps", "MONITOR_LLM_URL", "/deps", "status"), FRONT_LINE],
    });
  });

  it("장애 중인 대상을 고쳐도(주소 설정만 바꿈) 목록에 그 이름이 남는다 — 고치기로 빼기의 비밀번호 · 장애 경고를 건너뛰지 못한다", async () => {
    alert.downNames = ["front"];
    useSession();
    expect((await confirmedChange("edit", { target: "front", address_variable: "MONITOR_LLM_URL", path: "/healthz", expect: "status" })).status).toBe(200);
    const written = (alert.writes()[0].body as { monitors: FakeMonitorLine[] }).monitors;
    expect(written.map((line) => line.name)).toEqual(["backend", "backend-deps", "front"]);
    expect(written[2]).toEqual(monitorLine("front", "MONITOR_LLM_URL", "/healthz", "status"));
    expect(attemptCalls()).toHaveLength(0);
  });

  it("목록은 도는 판이 아니라 저장된 최신 판에서 읽는다 — 도는 판 3 · 최신 4 이면 판 4 의 목록 + 새 줄 · base_revision 4", async () => {
    const docs = monitorLine("docs", "MONITOR_FRONT_URL", "/docs", "status");
    alert.addRevision([BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE, docs]);
    useSession();
    expect((await confirmedChange("add")).status).toBe(200);
    expect(alert.writes()[0].body).toEqual({ requested_by: REQUESTED_BY, base_revision: 4, monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE, docs, NEW_LINE] });
  });

  it("알림 서버의 모든 호출 — 설정 경로는 X-Alert-Settings-Secret(X-Alert-Secret 없음) · 호출자 admin · 그 요청의 X-Request-Id", async () => {
    useSession();
    await confirmedChange("add");
    await confirmedChange("edit");
    alert.downNames = ["backend-deps"];
    await confirmedChange("remove", { target: "backend-deps" });
    await confirmedChange("restore", { revision: "1" });
    expect(alert.requests.length).toBeGreaterThan(0);
    for (const call of alert.requests) {
      const where = `${call.method} ${call.path}`;
      expect(call.headers.get("x-caller-service"), where).toBe("admin");
      expect(call.headers.get("x-request-id"), where).toBe(REQUEST_ID);
      if (call.path.startsWith("/settings")) {
        expect(call.headers.get(ALERT_SETTINGS_HEADER), where).toBe(FAKE_ALERT_SETTINGS_SECRET);
        expect(call.headers.get("x-alert-secret"), where).toBeNull();
      } else {
        // 설정 경로 밖은 읽기만(지금 장애인가 — GET /monitors)이고 ALERT_SECRET 으로 연다
        expect(where).toBe("GET /monitors");
        expect(call.headers.get("x-alert-secret"), where).toBe(FAKE_ALERT_SECRET);
        expect(call.headers.get(ALERT_SETTINGS_HEADER), where).toBeNull();
      }
    }
    expect(otherCalls).toEqual([]);
  });

  it("알림 서버 호출의 기한은 모두 5초(불러 보기 포함) — 28초 기한은 시험 발송에만", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    useSession();
    await confirmedChange("add");
    const milliseconds = timeoutSpy.mock.calls.map((call) => call[0]);
    expect(milliseconds.length).toBeGreaterThan(0);
    expect(new Set(milliseconds)).toEqual(new Set([5_000]));
  });
});

// ---------------------------------------------------------------- 확인 값

describe("확인 값 — 없거나 낡거나 다른 내용 · 다른 판 번호 · 다른 계정 · 다른 동작에 묶인 값으로는 쓰지 않는다", () => {
  it("확인 값 칸을 뺀 둘째 걸음(base_revision 만 남김) → 쓰지 않는다 · '저장했습니다'가 아니다", async () => {
    useSession();
    const { confirmation: _confirmation, ...withoutConfirmation } = await confirmationStep("add");
    const response = await post("add", withoutConfirmation);
    expect(response.status).not.toBe(200);
    expect(textOf(await response.text())).not.toContain("저장했습니다");
    expect(alert.writes()).toHaveLength(0);
  });

  it("5분이 지난 확인 값 → 410 '확인한 지 5분이 지났습니다' · 쓰기 0 / 4분 59초는 통한다", async () => {
    useSession(Date.now() - 60_000);
    const hidden = await confirmationStep("add");
    vi.setSystemTime(Date.now() + 300_000);
    const html = await expectPage(await post("add", hidden), 410);
    expect(textOf(html)).toContain("확인한 지 5분이 지났습니다");
    expect(alert.writes()).toHaveLength(0);
    const fresh = await confirmationStep("add");
    vi.setSystemTime(Date.now() + 299_000);
    expect((await post("add", fresh)).status).toBe(200);
    expect(alert.writes()).toHaveLength(1);
  });

  const tampered: [string, Action, (hidden: Record<string, string>) => Fields][] = [
    ["더하기 — 숨은 칸의 경로를 바꿔 씀", "add", (hidden) => ({ ...hidden, path: "/admin" })],
    ["더하기 — 숨은 칸의 주소 설정을 바꿔 씀", "add", (hidden) => ({ ...hidden, address_variable: "MONITOR_BACKEND_URL" })],
    ["더하기 — 숨은 칸의 이름을 바꿔 씀", "add", (hidden) => ({ ...hidden, name: "other" })],
    ["더하기 — 다른 판 번호(3 → 2)", "add", (hidden) => ({ ...hidden, base_revision: "2" })],
    ["고치기 — 대상을 바꿔 씀(front → backend)", "edit", (hidden) => ({ ...hidden, target: "backend" })],
    ["고치기 — 다른 판 번호(3 → 4)", "edit", (hidden) => ({ ...hidden, base_revision: "4" })],
    ["고치기 — 숨은 칸의 주소 설정을 바꿔 씀", "edit", (hidden) => ({ ...hidden, address_variable: "MONITOR_LLM_URL" })],
    ["고치기 — 숨은 칸의 경로를 바꿔 씀", "edit", (hidden) => ({ ...hidden, path: "/admin" })],
    ["고치기 — 숨은 칸의 기준을 바꿔 씀", "edit", (hidden) => ({ ...hidden, expect: "components" })],
    ["빼기 — 대상을 바꿔 씀(front → backend)", "remove", (hidden) => ({ ...hidden, target: "backend", password: FAKE_PASSWORD })],
    ["빼기 — 다른 판 번호", "remove", (hidden) => ({ ...hidden, base_revision: "2", password: FAKE_PASSWORD })],
    ["되돌리기 — 판을 바꿔 씀(2 → 1)", "restore", (hidden) => ({ ...hidden, revision: "1", password: FAKE_PASSWORD })],
    ["되돌리기 — 다른 판 번호", "restore", (hidden) => ({ ...hidden, base_revision: "2", password: FAKE_PASSWORD })],
    ["꼴이 아닌 확인 값", "add", (hidden) => ({ ...hidden, confirmation: "not-a-token" })],
    ["상한의 확인 값(cc1) 바꿔 끼우기", "add", (hidden) => ({ ...hidden, confirmation: `cc1.${Date.now()}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA` })],
  ];
  for (const [label, action, change] of tampered) {
    it(`${label} → 400 '확인 값이 맞지 않습니다' · 쓰기 0 · 비밀번호를 보지 않는다(로그인 흐름 0)`, async () => {
      useSession();
      const hidden = await confirmationStep(action);
      const html = await expectPage(await post(action, change(hidden)), 400);
      expect(textOf(html)).toContain("확인 값이 맞지 않습니다");
      expect(alert.writes()).toHaveLength(0);
      expect(attemptCalls()).toHaveLength(0);
    });
  }

  it("더하기의 확인 값으로 고치기 경로를 부르면 → 400 · 쓰기 0(동작에 묶임)", async () => {
    useSession();
    const hidden = await confirmationStep("add");
    // 더하기의 name 칸은 빼고(고치기는 name 칸을 받지 않는다) 대상만 얹는다 — 동작이 달라 확인 값이 맞지 않아야 한다
    const { name: _name, ...withoutName } = hidden;
    const response = await post("edit", { ...withoutName, target: "llm-new" });
    expect(response.status).toBe(400);
    expect(alert.writes()).toHaveLength(0);
  });

  it("다른 계정의 확인 값 → 400 · 쓰기 0(계정에 묶임)", async () => {
    useSession();
    const hidden = await confirmationStep("add");
    vi.stubEnv("ADMIN_USER", "fake-other-admin");
    const response = await post("add", hidden);
    expect(response.status).toBe(400);
    expect(alert.writes()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- 빼기 · 되돌리기

describe("빼기 · 되돌리기의 첫 걸음 — 확인 화면 + 비밀번호 칸 · 쓰지 않는다 · 비밀번호를 보지 않는다", () => {
  it("빼기 → 200 · 빼는 대상의 이름 · 비밀번호 칸(password · current-password · required · label) · 숨은 칸(대상 · base_revision · 확인 값) · 불러 보기 · 쓰기 · 로그인 흐름 0", async () => {
    useSession();
    const html = await expectPage(await post("remove", FIRST_FIELDS.remove), 200);
    expect(textOf(html)).toContain("front");
    const form = formOf(html)!;
    expect(form.action).toBe(ROUTE_PATHS.remove);
    expect(form.method).toBe("post");
    expect(form.hidden).toEqual({ target: "front", base_revision: "3", confirmation: form.hidden.confirmation });
    expect(form.hidden.confirmation).toMatch(/^am1\.\d+\.[A-Za-z0-9_-]{43}$/);
    expect(form.passwordInput).toMatch(/name="password"/);
    expect(form.passwordInput).toMatch(/autocomplete="current-password"/i);
    expect(form.passwordInput).toMatch(/\brequired\b/);
    const passwordId = /id="([^"]+)"/.exec(form.passwordInput!)?.[1];
    expect(html).toMatch(new RegExp(`<label[^>]*for="${passwordId}"[^>]*>[^<]*비밀번호`));
    expect(form.button).toContain("비밀번호를 확인하고");
    expect(alert.probes()).toHaveLength(0);
    expect(alert.writes()).toHaveLength(0);
    expect(attemptCalls()).toHaveLength(0);
  });

  it("빼는 대상이 지금 장애(DOWN)면 '진행 중인 장애가 감시에서 뺌으로 닫힙니다' · UP 이면 그 문구가 없다", async () => {
    useSession();
    alert.downNames = ["front"];
    expect(textOf(await expectPage(await post("remove", FIRST_FIELDS.remove), 200))).toContain("진행 중인 장애가 감시에서 뺌으로 닫힙니다");
    alert.downNames = ["backend"];
    expect(textOf(await expectPage(await post("remove", FIRST_FIELDS.remove), 200))).not.toContain("진행 중인 장애");
  });

  it("빼기 — 대상이 최신 판의 목록에 없으면 409 '그사이 바뀌었습니다' · 비밀번호 칸 없음 · 쓰기 0", async () => {
    useSession();
    const html = await expectPage(await post("remove", { target: "gone" }), 409);
    expect(textOf(html)).toContain("그사이 바뀌었습니다");
    expect(html).not.toMatch(/type="password"/);
    expect(alert.writes()).toHaveLength(0);
  });

  it("되돌리기 → 200 · 그 판과 지금의 차이(판 1 → 지금 3: '더함: llm' · '뺌: front') · 비밀번호 칸 · 숨은 칸(판 · base_revision · 확인 값)", async () => {
    useSession();
    const html = await expectPage(await post("restore", { revision: "1" }), 200);
    const text = textOf(html);
    expect(text).toContain("판 1");
    expect(text).toMatch(/더함:\s*llm\b/);
    expect(text).toMatch(/뺌:\s*front\b/);
    expect(text).not.toMatch(/고침:\s*(llm|front|backend)/);
    const form = formOf(html)!;
    expect(form.action).toBe(ROUTE_PATHS.restore);
    expect(form.hidden).toEqual({ revision: "1", base_revision: "3", confirmation: form.hidden.confirmation });
    expect(form.passwordInput).toMatch(/name="password"/);
    expect(alert.writes()).toHaveLength(0);
    expect(attemptCalls()).toHaveLength(0);
  });

  it("도는 판 3 · 적용 전 최신 판 4 에서 판 3 으로 되돌리기 → 첫 걸음 확인 화면(판 4 에서 더한 docs 가 '뺌') · 둘째 걸음이 POST /settings/revisions/3/restore {base_revision: 4}", async () => {
    alert.addRevision([BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE, monitorLine("docs", "MONITOR_FRONT_URL", "/docs")]);
    useSession();
    const html = await expectPage(await post("restore", { revision: "3" }), 200);
    expect(textOf(html)).toMatch(/뺌:\s*docs\b/);
    const hidden = formOf(html)!.hidden;
    expect(hidden).toEqual({ revision: "3", base_revision: "4", confirmation: hidden.confirmation });
    expect((await post("restore", { ...hidden, password: FAKE_PASSWORD })).status).toBe(200);
    expect(alert.writes()).toHaveLength(1);
    expect(alert.writes()[0].path).toBe("/settings/revisions/3/restore");
    expect(alert.writes()[0].body).toEqual({ requested_by: REQUESTED_BY, base_revision: 4 });
  });

  it("되돌리기의 차이 — 판 2 → 지금 3: '고침: front'", async () => {
    useSession();
    const text = textOf(await expectPage(await post("restore", { revision: "2" }), 200));
    expect(text).toMatch(/고침:\s*front\b/);
    expect(text).not.toMatch(/더함:\s*(llm|front|backend)/);
    expect(text).not.toMatch(/뺌:\s*(llm|front|backend)/);
  });

  it("되돌리기 — 읽을 수 없는 판 → 422 '읽을 수 없는 판으로는 되돌릴 수 없습니다' · 비밀번호 칸 없음 · 쓰기 0", async () => {
    alert.revisions[0].monitors = null;
    useSession();
    const html = await expectPage(await post("restore", { revision: "1" }), 422);
    expect(textOf(html)).toContain("읽을 수 없는 판으로는 되돌릴 수 없습니다");
    expect(html).not.toMatch(/type="password"/);
    expect(alert.writes()).toHaveLength(0);
  });

  it("되돌리기 — 없는 판 → 404 '그 판이 없습니다' · 쓰기 0", async () => {
    useSession();
    const html = await expectPage(await post("restore", { revision: "99" }), 404);
    expect(textOf(html)).toContain("그 판이 없습니다");
    expect(alert.writes()).toHaveLength(0);
  });

  for (const action of ["remove", "restore"] as const) {
    it(`${action} — 확인 값 없이 맞는 비밀번호를 함께 보내도 확인 화면만(한 걸음 길 없음) · 로그인 흐름 0 · 쓰기 0`, async () => {
      useSession();
      const html = await expectPage(await post(action, { ...FIRST_FIELDS[action], password: FAKE_PASSWORD }), 200);
      expect(formOf(html)!.hidden.confirmation).toMatch(/^am1\./);
      expect(attemptCalls()).toHaveLength(0);
      expect(alert.writes()).toHaveLength(0);
    });
  }
});

describe("빼기 · 되돌리기의 둘째 걸음 — 비밀번호가 맞아야 쓴다(다른 쓰기 동작과 같은 로그인 흐름)", () => {
  for (const action of ["remove", "restore"] as const) {
    it(`${action} · 틀린 비밀번호 → 401 '비밀번호가 맞지 않습니다' · 실패 시도 1(credential_ok false) · 쓰기 0 · 같은 확인 값의 폼(비밀번호는 싣지 않는다)`, async () => {
      useSession();
      const hidden = await confirmationStep(action);
      const html = await expectPage(await post(action, { ...hidden, password: WRONG_PASSWORD }), 401);
      expect(textOf(html)).toContain("비밀번호가 맞지 않습니다");
      expect(attemptCalls()).toHaveLength(1);
      expect(attemptCalls()[0].body.credential_ok).toBe(false);
      expect(alert.writes()).toHaveLength(0);
      expect(formOf(html)?.hidden.confirmation).toBe(hidden.confirmation);
    });

    it(`${action} · 빈 비밀번호 → 쓰기 0 · 로그인 흐름 0`, async () => {
      useSession();
      const hidden = await confirmationStep(action);
      const response = await post(action, { ...hidden, password: "" });
      expect(response.status).not.toBe(200);
      expect(alert.writes()).toHaveLength(0);
      expect(attemptCalls()).toHaveLength(0);
    });

    it(`${action} · 잠겨 있으면 맞는 비밀번호도 423 '잠겨 있습니다' · 쓰기 0`, async () => {
      respondAttempt = () => verdict({ allowed: false, outcome: "locked", locked_until: "2026-12-10T01:15:00.000Z", failures: 5 });
      useSession();
      const html = await expectPage(await confirmedChange(action), 423);
      expect(textOf(html)).toContain("잠겨 있습니다");
      expect(alert.writes()).toHaveLength(0);
    });

    it(`${action} · 확인 값이 낡았으면(5분) 410 · 비밀번호를 보지 않는다(잠금 횟수가 늘지 않는다) · 쓰기 0`, async () => {
      useSession();
      const hidden = await confirmationStep(action);
      vi.setSystemTime(Date.now() + 300_000);
      const response = await post(action, { ...hidden, password: FAKE_PASSWORD });
      expect(response.status).toBe(410);
      expect(attemptCalls()).toHaveLength(0);
      expect(alert.writes()).toHaveLength(0);
    });
  }

  it("빼기 · 맞는 비밀번호 → 200 '판 4' · 본문 = 판 3 의 목록에서 그 줄만 뺀 목록 전체(차례 그대로) · 성공 시도 기록이 쓰기보다 먼저", async () => {
    useSession();
    const hidden = await confirmationStep("remove", { target: "backend-deps" });
    callOrder.length = 0;
    const html = await expectPage(await post("remove", { ...hidden, password: FAKE_PASSWORD }), 200);
    expect(textOf(html)).toContain("판 4");
    expect(alert.writes()).toHaveLength(1);
    expect(alert.writes()[0].path).toBe("/settings/revisions");
    expect(alert.writes()[0].body).toEqual({ requested_by: REQUESTED_BY, base_revision: 3, monitors: [BACKEND_LINE, FRONT_LINE] });
    expect(attemptCalls()).toHaveLength(1);
    expect(attemptCalls()[0].body.credential_ok).toBe(true);
    expect(JSON.stringify(attemptCalls()[0].body)).not.toContain(FAKE_PASSWORD);
    const attemptIndex = callOrder.indexOf(`POST ${FAKE_OBSERVE_URL}/auth/attempts`);
    const writeIndex = callOrder.indexOf(`POST ${FAKE_ALERT_URL}/settings/revisions`);
    expect(attemptIndex).toBeGreaterThanOrEqual(0);
    expect(attemptIndex).toBeLessThan(writeIndex);
  });

  it("되돌리기 · 맞는 비밀번호 → 200 '판 4' · POST /settings/revisions/2/restore {requested_by, base_revision: 3} 한 번 · 목록을 스스로 만들지 않는다(POST /settings/revisions 0)", async () => {
    useSession();
    const html = await expectPage(await confirmedChange("restore"), 200);
    expect(textOf(html)).toContain("판 4");
    expect(alert.writes()).toHaveLength(1);
    expect(alert.writes()[0].path).toBe("/settings/revisions/2/restore");
    expect(alert.writes()[0].body).toEqual({ requested_by: REQUESTED_BY, base_revision: 3 });
    expect(alert.calls("POST", "/settings/revisions")).toHaveLength(0);
    expect(alert.revisions.at(-1)).toMatchObject({ id: 4, monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, monitorLine("front", "MONITOR_FRONT_URL", "/", "status")] });
  });

  it("마지막 하나는 뺄 수 없다 — 판에 대상이 하나뿐이면 첫 걸음에서 422 '감시 대상은 1 ~ 40개여야 합니다' · 비밀번호 칸 없음 · 로그인 흐름 · 쓰기 0", async () => {
    alert.revisions = [{ id: 1, created_at: "2026-12-10T00:00:00Z", created_by: "seed", monitors: [BACKEND_LINE], applied: true }];
    alert.runningRevision = 1;
    useSession();
    const html = await expectPage(await post("remove", { target: "backend", password: FAKE_PASSWORD }), 422);
    expect(textOf(html)).toContain("감시 대상은 1 ~ 40개여야 합니다");
    expect(textOf(html)).not.toContain("마지막 하나는 뺄 수 없습니다");
    expect(html).not.toMatch(/type="password"/);
    expect(attemptCalls()).toHaveLength(0);
    expect(alert.writes()).toHaveLength(0);
    expect(alert.revisions).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- 결과의 갈래

describe("결과 화면의 갈래 — 알림 서버의 답을 사람의 말로 · 쓰기는 한 번(다시 보내지 않는다)", () => {
  it("그사이 바뀜(두 걸음 사이에 다른 판이 생김 — 알림 서버의 409) → 409 '그사이 바뀌었습니다' · '아무것도 쓰지 않았습니다' · /alert-settings 링크는 하나('알림 설정으로 돌아가 다시 보기') · 새 판은 남이 쓴 것뿐", async () => {
    useSession();
    const hidden = await confirmationStep("add");
    alert.addRevision([BACKEND_LINE, FRONT_LINE]);
    const html = await expectPage(await post("add", hidden), 409);
    const text = textOf(html);
    expect(text).toContain("그사이 바뀌었습니다");
    expect(text).toContain("아무것도 쓰지 않았습니다");
    // 리뷰 뒤에 더한 계약 — 같은 곳으로 가는 링크는 하나("알림 설정으로 돌아가 다시 보기")
    expect(html).toMatch(/<a[^>]*href="\/alert-settings"[^>]*>\s*알림 설정으로 돌아가 다시 보기\s*<\/a>/);
    expect([...html.matchAll(/href="\/alert-settings"/g)]).toHaveLength(1);
    expect(alert.revisions.map((revision) => revision.id)).toEqual([1, 2, 3, 4]);
    expect(alert.revisions.at(-1)!.monitors).toEqual([BACKEND_LINE, FRONT_LINE]);
  });

  it.each(["remove", "restore"] as const)("%s · 그사이 바뀜 → 409 · 남이 쓴 판 그대로", async (action) => {
    useSession();
    const hidden = await confirmationStep(action);
    alert.addRevision([BACKEND_LINE, FRONT_LINE]);
    const html = await expectPage(await post(action, { ...hidden, password: FAKE_PASSWORD }), 409);
    expect(textOf(html)).toContain("그사이 바뀌었습니다");
    expect(alert.revisions).toHaveLength(4);
  });

  const validationCases: [string, { index: number | null; field: string; code: string }, string, string | null][] = [
    ["invalid_name", { index: 3, field: "name", code: "invalid_name" }, "이름은 영문 소문자 · 숫자 · - 로 1~40자입니다", "이름"],
    ["duplicate_name", { index: 3, field: "name", code: "duplicate_name" }, "같은 이름의 감시 대상이 이미 있습니다", "이름"],
    ["unknown_address_variable", { index: 3, field: "address_variable", code: "unknown_address_variable" }, "알림 서버에 없는 주소 설정입니다", "주소 설정"],
    ["invalid_path", { index: 3, field: "path", code: "invalid_path" }, "경로의 꼴이 맞지 않습니다", "경로"],
    ["invalid_expect", { index: 3, field: "expect", code: "invalid_expect" }, "정상의 기준이 맞지 않습니다", "정상의 기준"],
    // 리뷰 뒤에 더한 계약 — 동작을 가리지 않는 문구(옛 문구 "마지막 하나는 뺄 수 없습니다"는 더하기에 맞지 않아 바뀌었다)
    ["invalid_count", { index: null, field: "monitors", code: "invalid_count" }, "감시 대상은 1 ~ 40개여야 합니다", null],
    ["unreadable_revision", { index: null, field: "monitors", code: "unreadable_revision" }, "읽을 수 없는 판으로는 되돌릴 수 없습니다", null],
  ];
  for (const [code, error, message, fieldLabel] of validationCases) {
    it(`검사 실패 ${code} → 422 '${message}'${fieldLabel === null ? "" : ` · 칸 '${fieldLabel}'`} · 쓰기 한 번`, async () => {
      alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "validation_failed", errors: [error] } }, 422);
      useSession();
      const html = await expectPage(await confirmedChange("add"), 422);
      const text = textOf(html);
      expect(text).toContain(message);
      if (fieldLabel !== null) expect(text).toContain(fieldLabel);
      expect(alert.writes()).toHaveLength(1);
    });
  }

  it("검사 실패가 여럿이면 모두 보인다(경로 · 기준)", async () => {
    alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "validation_failed", errors: [
      { index: 3, field: "path", code: "invalid_path" }, { index: 3, field: "expect", code: "invalid_expect" },
    ] } }, 422);
    useSession();
    const text = textOf(await expectPage(await confirmedChange("add"), 422));
    expect(text).toContain("경로의 꼴이 맞지 않습니다");
    expect(text).toContain("정상의 기준이 맞지 않습니다");
  });

  it("알림 서버가 준 모르는 code 는 무력화한다(태그가 되지 않는다)", async () => {
    alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "validation_failed", errors: [
      { index: 0, field: "<b>name</b>", code: "<img src=x onerror=alert(1)>" },
    ] } }, 422);
    useSession();
    const html = await expectPage(await confirmedChange("add"), 422);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>name</b>");
  });

  it("되돌리기 — 읽을 수 없는 판(알림 서버의 422 unreadable_revision) → 422 '읽을 수 없는 판으로는 되돌릴 수 없습니다'", async () => {
    alert.override["POST /settings/revisions/2/restore"] = () => jsonBody({ success: false, error: { code: "validation_failed", errors: [
      { index: null, field: "monitors", code: "unreadable_revision" },
    ] } }, 422);
    useSession();
    const html = await expectPage(await confirmedChange("restore"), 422);
    expect(textOf(html)).toContain("읽을 수 없는 판으로는 되돌릴 수 없습니다");
  });

  it("바뀐 것 없음(저장된 최신과 같은 목록으로 되돌림) → 첫 걸음에서 422 '바뀐 것이 없습니다' · 비밀번호 칸 없음 · 로그인 흐름 · 쓰기 0", async () => {
    useSession();
    // 판 3 의 목록으로 되돌리면 저장된 최신(3)과 같다
    alert.runningRevision = 2;
    const html = await expectPage(await post("restore", { revision: "3", password: FAKE_PASSWORD }), 422);
    expect(textOf(html)).toContain("바뀐 것이 없습니다");
    expect(html).not.toMatch(/type="password"/);
    expect(attemptCalls()).toHaveLength(0);
    expect(alert.writes()).toHaveLength(0);
    expect(alert.revisions).toHaveLength(3);
  });

  it("바뀐 것 없음(더하기 · 쓰기가 422 no_change) → 422 '바뀐 것이 없습니다' · '저장했습니다'가 아니다 · 쓰기 한 번", async () => {
    alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "no_change" } }, 422);
    useSession();
    const text = textOf(await expectPage(await confirmedChange("add"), 422));
    expect(text).toContain("바뀐 것이 없습니다");
    expect(text).not.toContain("저장했습니다");
    expect(alert.writes()).toHaveLength(1);
  });

  it("비밀값이 다름(알림 서버의 401) → 502 '설정 비밀값을 받지 않았습니다' · 쓰기 0(읽기에서 멈춘다)", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "fake-different-settings-secret-d03");
    useSession();
    const html = await expectPage(await post("add", FIRST_FIELDS.add), 502);
    expect(textOf(html)).toContain("설정 비밀값을 받지 않았습니다");
    expect(html).not.toContain("fake-different-settings-secret-d03");
    expect(alert.writes()).toHaveLength(0);
  });

  it("쓰기가 401 → 502 '설정 비밀값을 받지 않았습니다'", async () => {
    alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "unauthorized" } }, 401);
    useSession();
    expect(textOf(await expectPage(await confirmedChange("add"), 502))).toContain("설정 비밀값을 받지 않았습니다");
  });

  it("닿지 않음(쓰기의 연결을 맺지 못함) → 502 '알림 서버에 닿지 않았습니다' · '저장됐을 수도'라고 하지 않는다 · 쓰기 한 번", async () => {
    alert.override["POST /settings/revisions"] = () => Promise.reject(undiciFetchFailure("ECONNREFUSED"));
    useSession();
    const text = textOf(await expectPage(await confirmedChange("add"), 502));
    expect(text).toContain("알림 서버에 닿지 않았습니다");
    expect(text).not.toContain("저장됐을 수도");
    expect(alert.writes()).toHaveLength(1);
  });

  it("닿지 않음(첫 걸음의 읽기) → 502 '알림 서버에 닿지 않았습니다' · 확인 화면 없음", async () => {
    alert.override["GET /settings"] = () => Promise.reject(undiciFetchFailure("ECONNREFUSED"));
    useSession();
    const html = await expectPage(await post("add", FIRST_FIELDS.add), 502);
    expect(textOf(html)).toContain("알림 서버에 닿지 않았습니다");
    expect(html).not.toMatch(/<form/i);
    expect(alert.writes()).toHaveLength(0);
  });

  const unknowns: [string, () => Response | Promise<Response>][] = [
    ["기한(5초)을 넘김", () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"))],
    ["보낸 뒤 끊김", () => Promise.reject(undiciFetchFailure("UND_ERR_SOCKET"))],
    ["cause 없는 실패", () => Promise.reject(fetchFailureWithoutCause())],
    ["알림 서버의 500(원문에 비밀값 · 주소)", () => textResponse(leakyErrorBody(), 500)],
  ];
  for (const [label, respond] of unknowns) {
    for (const action of ["add", "restore"] as const) {
      it(`${action} · ${label} → 504 '저장됐을 수도 있습니다' · '판의 기록' · 쓰기 한 번(다시 보내지 않는다) · '저장했습니다'라고 하지 않는다`, async () => {
        alert.override[action === "add" ? "POST /settings/revisions" : "POST /settings/revisions/2/restore"] = respond;
        useSession();
        const html = await expectPage(await confirmedChange(action), 504);
        const text = textOf(html);
        expect(text).toContain("저장됐을 수도 있습니다");
        expect(text).toContain("판의 기록");
        expect(text).not.toContain("저장했습니다");
        expect(html).not.toMatch(/<form/i);
        expect(alert.writes()).toHaveLength(1);
      });
    }
  }

  it("판 기능을 쓸 수 없음(쓰기가 503 store_unavailable) → 503 '판 기능을 쓸 수 없습니다' · 쓰기 한 번", async () => {
    useSession();
    const hidden = await confirmationStep("add");
    alert.revisionsAvailable = false;
    const html = await expectPage(await post("add", hidden), 503);
    expect(textOf(html)).toContain("판 기능을 쓸 수 없습니다");
    expect(alert.revisions).toHaveLength(3);
  });

  it.each(ACTIONS)("%s · 판 기능을 쓸 수 없음(첫 걸음 — 알림 서버에 판이 없거나 판 경로가 503) → 503 '판 기능을 쓸 수 없습니다' · 확인 화면 없음 · 쓰기 0", async (action) => {
    alert.revisionsAvailable = false;
    useSession();
    const html = await expectPage(await post(action, FIRST_FIELDS[action]), 503);
    expect(textOf(html)).toContain("판 기능을 쓸 수 없습니다");
    expect(html).not.toMatch(/<form/i);
    expect(alert.writes()).toHaveLength(0);
    expect(alert.probes()).toHaveLength(0);
  });

  it("모든 갈래의 화면에 원문 · 비밀값 · 주소가 없다(500 의 원문 · 연결 실패의 문구)", async () => {
    alert.override["POST /settings/revisions"] = () => textResponse(leakyErrorBody(), 500);
    useSession();
    const html = await expectPage(await confirmedChange("add"), 504);
    expect(html).not.toContain("boom");
  });
});

// ---------------------------------------------------------------- 로그

describe("로그 — 한 요청에 한 줄(누가 · 동작 · 대상 이름 · 갈래 · 판 번호 · 요청 ID) · 비밀값 · 주소 · 비밀번호 · 확인 값 없음", () => {
  it("더하기 두 걸음 → 두 줄: confirmation_required(action=add target=llm-new) · saved(revision=4) — 모두 그 요청의 ID 로 시작 · account=<계정>", async () => {
    useSession();
    await confirmationStep("add");
    expect(monitorLines()).toHaveLength(1);
    expect(monitorLines()[0]).toMatch(/:alert-monitor:confirmation_required\b/);
    consoleLines.length = 0;
    await confirmedChange("add");
    const lines = monitorLines();
    expect(lines).toHaveLength(2);
    const saved = lines[1];
    expect(saved).toMatch(/:alert-monitor:saved\b/);
    for (const piece of [`account=${FAKE_ADMIN_ID}`, "action=add", "target=llm-new", "revision=4"]) expect(saved).toContain(piece);
    for (const line of lines) expect(line.startsWith(`${REQUEST_ID}:`), line).toBe(true);
  });

  it.each([
    ["edit", "action=edit", "target=front"], ["remove", "action=remove", "target=front"], ["restore", "action=restore", "revision=4"],
  ] as const)("%s 저장 → saved 한 줄 · %s · %s", async (action, first, second) => {
    useSession();
    const hidden = await confirmationStep(action);
    consoleLines.length = 0;
    await post(action, NEEDS_PASSWORD[action] ? { ...hidden, password: FAKE_PASSWORD } : hidden);
    const lines = monitorLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/:alert-monitor:saved\b/);
    expect(lines[0]).toContain(first);
    expect(lines[0]).toContain(second);
    expect(lines[0]).toContain("revision=4");
  });

  const outcomes: [string, () => void, string][] = [
    ["그사이 바뀜", () => { alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "stale_revision", latest_revision: 4 } }, 409); }, "stale"],
    ["검사 실패", () => { alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "validation_failed", errors: [{ index: 0, field: "path", code: "invalid_path" }] } }, 422); }, "rejected"],
    ["바뀐 것 없음", () => { alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "no_change" } }, 422); }, "no_change"],
    ["모름", () => { alert.override["POST /settings/revisions"] = () => Promise.reject(new DOMException("timeout", "TimeoutError")); }, "unknown"],
    ["닿지 않음", () => { alert.override["POST /settings/revisions"] = () => Promise.reject(undiciFetchFailure("ECONNREFUSED")); }, "unreachable"],
    ["판 기능 없음", () => { alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "store_unavailable" } }, 503); }, "store_unavailable"],
    ["비밀값 다름", () => { alert.override["POST /settings/revisions"] = () => jsonBody({ success: false, error: { code: "unauthorized" } }, 401); }, "unauthorized"],
  ];
  for (const [label, arrange, word] of outcomes) {
    it(`${label} → 둘째 걸음의 줄 하나 ':alert-monitor:${word}' · action=add · target=llm-new`, async () => {
      useSession();
      const hidden = await confirmationStep("add");
      arrange();
      consoleLines.length = 0;
      await post("add", hidden);
      const lines = monitorLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(new RegExp(`:alert-monitor:${word}\\b`));
      expect(lines[0]).toContain("action=add");
      expect(lines[0]).toContain("target=llm-new");
    });
  }

  it("비밀번호 틀림 → ':alert-monitor:password_failure' 한 줄 · action=remove", async () => {
    useSession();
    const hidden = await confirmationStep("remove");
    consoleLines.length = 0;
    await post("remove", { ...hidden, password: WRONG_PASSWORD });
    const lines = monitorLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/:alert-monitor:password_failure\b/);
    expect(lines[0]).toContain("action=remove");
  });

  it("어느 갈래의 로그에도 설정용 비밀값 · 알림 서버의 주소 · 비밀번호 · 비밀번호 해시 · 확인 값 · 원문이 없다", async () => {
    useSession();
    const addHidden = await confirmationStep("add");
    await post("add", addHidden);
    const removeHidden = await confirmationStep("remove", { target: "backend" });
    await post("remove", { ...removeHidden, password: WRONG_PASSWORD });
    await post("remove", { ...removeHidden, password: FAKE_PASSWORD });
    alert.override["POST /settings/revisions/1/restore"] = () => textResponse(leakyErrorBody(), 500);
    const restoreHidden = await confirmationStep("restore", { revision: "1" });
    await post("restore", { ...restoreHidden, password: FAKE_PASSWORD });
    const logged = consoleLines.join("\n");
    expect(monitorLines().length).toBeGreaterThanOrEqual(7);
    expectNoForbiddenText(logged, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    for (const secret of [FAKE_PASSWORD, WRONG_PASSWORD, passwordHash, FAKE_SIGNING_KEY, addHidden.confirmation, removeHidden.confirmation, restoreHidden.confirmation, "boom"]) {
      expect(logged).not.toContain(secret);
    }
  });
});

// ---------------------------------------------------------------- 무력화 · 새지 않음

describe("새지 않음 — 화면 · 응답에 설정용 비밀값 · 알림 서버의 주소 · 비밀번호가 없다 · 알림 서버가 준 글은 무력화", () => {
  it("되돌리기 확인 화면의 차이 — 알림 서버가 준 이름이 태그여도 글로 그린다", async () => {
    alert.revisions[0].monitors = [BACKEND_LINE, monitorLine("<img src=x onerror=alert(1)>", "MONITOR_LLM_URL", "/health")];
    useSession();
    const response = await post("restore", { revision: "1" });
    const html = await response.text();
    expect(html).not.toContain("<img src=x");
    expect(html).not.toMatch(/<script/i);
  });

  it.each(ACTIONS)("%s 의 두 걸음 — 응답 어디에도 비밀값 · 주소 · 비밀번호가 없다(expectPage 가 본다)", async (action) => {
    useSession();
    await expectPage(await confirmedChange(action), 200);
  });
});

/** 쓰인 목록의 꼴 — 칸 넷만(가린 주소 · 그 밖의 칸을 싣지 않는다). */
describe("쓰는 목록의 줄은 칸 넷만 — name · address_variable · path · expect(가린 주소 address 를 싣지 않는다)", () => {
  it.each(["add", "edit", "remove"] as const)("%s", async (action) => {
    useSession();
    await confirmedChange(action);
    const body = alert.writes()[0].body as { monitors: FakeMonitorLine[] };
    for (const line of body.monitors) expect(Object.keys(line).sort()).toEqual(["address_variable", "expect", "name", "path"]);
  });
});

// ================================================================ 리뷰 뒤에 더한 계약(명세 「A3 — 리뷰 뒤에 더한 계약」 12-10 15:38)

const CLOSING_WORDS = "진행 중인 장애가 감시에서 뺌으로 닫힙니다";

/** 그 글을 품은 줄(p · li)마다의 글 — 장애 문구가 대상마다 한 줄인지 센다. */
function linesWith(html: string, words: string): string[] {
  return [...html.matchAll(/<(p|li)[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => textOf(match[2]).trim()).filter((line) => line.includes(words));
}

describe("되돌리기의 확인 화면 — 그 판으로 가면 빠지는 대상 가운데 지금 장애인 것마다 장애 문구 · 상태를 못 읽어도 되돌리기는 계속", () => {
  beforeEach(() => {
    // 판 1 = backend 하나뿐 — 판 1 로 되돌리면 지금(판 3)의 backend-deps · front 가 빠진다
    alert.revisions[0].monitors = [BACKEND_LINE];
  });

  it("빠지는 front 가 장애 · 남는 backend 도 장애 · 빠지는 backend-deps 는 정상 → 장애 문구는 front 의 한 줄뿐 · GET /monitors 한 번", async () => {
    alert.downNames = ["front", "backend"];
    useSession();
    const html = await expectPage(await post("restore", { revision: "1" }), 200);
    const lines = linesWith(html, CLOSING_WORDS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("front");
    expect(lines[0]).not.toContain("backend");
    expect(alert.calls("GET", "/monitors")).toHaveLength(1);
    expect(formOf(html)!.passwordInput).not.toBeNull();
  });

  it("빠지는 둘이 모두 장애 → 대상마다 한 줄(front · backend-deps)", async () => {
    alert.downNames = ["front", "backend-deps"];
    useSession();
    const lines = linesWith(await expectPage(await post("restore", { revision: "1" }), 200), CLOSING_WORDS);
    expect(lines).toHaveLength(2);
    expect(lines.some((line) => line.includes("front"))).toBe(true);
    expect(lines.some((line) => line.includes("backend-deps"))).toBe(true);
  });

  it("빠지는 대상이 모두 정상이면 장애 문구가 없다", async () => {
    alert.downNames = ["backend"];
    useSession();
    expect(linesWith(await expectPage(await post("restore", { revision: "1" }), 200), CLOSING_WORDS)).toEqual([]);
  });

  it("상태를 읽지 못하면(GET /monitors 503) '지금 상태를 읽지 못했습니다' 한 줄 · 되돌리기는 막지 않는다(확인 값 · 비밀번호 칸) · GET /monitors 한 번", async () => {
    alert.override["GET /monitors"] = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);
    useSession();
    const html = await expectPage(await post("restore", { revision: "1" }), 200);
    expect(linesWith(html, "지금 상태를 읽지 못했습니다")).toHaveLength(1);
    expect(formOf(html)!.hidden.confirmation).toMatch(/^am1\./);
    expect(formOf(html)!.passwordInput).not.toBeNull();
    expect(alert.calls("GET", "/monitors")).toHaveLength(1);
  });

  it("장애가 시작된 시각은 한국 시각 표기(2026-12-10T05:40:00Z → 2026-12-10 14:40:00) · UTC ISO 가 화면에 없다", async () => {
    alert.downNames = ["front"];
    useSession();
    const html = await expectPage(await post("restore", { revision: "1" }), 200);
    expect(linesWith(html, CLOSING_WORDS)).toHaveLength(1);
    expect(linesWith(html, CLOSING_WORDS)[0]).toContain("2026-12-10 14:40:00");
    expect(html).not.toContain("T05:40:00Z");
  });

  it("견주는 기준은 '저장된 최신(판 3)' — '지금(판 3)'이라 부르지 않는다", async () => {
    useSession();
    const text = textOf(await expectPage(await post("restore", { revision: "1" }), 200));
    expect(text).toContain("저장된 최신(판 3)");
    expect(text).not.toContain("지금(판 3)");
  });
});

describe("빼기의 확인 화면 — 상태 읽기 실패 · 적용 전 대상 · 시작 시각(테스트의 빈 곳)", () => {
  it("상태를 읽지 못해도(GET /monitors 503) 확인 화면 200 · '지금 상태를 읽지 못했습니다' 한 줄 · 비밀번호 칸", async () => {
    alert.override["GET /monitors"] = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);
    useSession();
    const html = await expectPage(await post("remove", FIRST_FIELDS.remove), 200);
    expect(linesWith(html, "지금 상태를 읽지 못했습니다")).toHaveLength(1);
    expect(formOf(html)!.passwordInput).not.toBeNull();
    expect(alert.writes()).toHaveLength(0);
  });

  it("빼는 대상이 도는 판에 없으면(저장됐지만 적용 전) '아직 적용 전이라 상태가 없습니다' 한 줄 · 장애 문구 없음", async () => {
    alert.addRevision([BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE, monitorLine("docs", "MONITOR_FRONT_URL", "/docs")]);
    useSession();
    const html = await expectPage(await post("remove", { target: "docs" }), 200);
    expect(linesWith(html, "아직 적용 전이라 상태가 없습니다")).toHaveLength(1);
    expect(html).not.toContain(CLOSING_WORDS);
  });

  it("도는 판에 있는 대상에는 '아직 적용 전' 줄이 없다", async () => {
    useSession();
    expect(await expectPage(await post("remove", FIRST_FIELDS.remove), 200)).not.toContain("아직 적용 전이라 상태가 없습니다");
  });

  it("장애 문구의 시작 시각은 한국 시각(2026-12-10 14:40:00) · UTC ISO 가 없다", async () => {
    alert.downNames = ["front"];
    useSession();
    const html = await expectPage(await post("remove", FIRST_FIELDS.remove), 200);
    expect(linesWith(html, CLOSING_WORDS)).toHaveLength(1);
    expect(linesWith(html, CLOSING_WORDS)[0]).toContain("2026-12-10 14:40:00");
    expect(html).not.toContain("T05:40:00Z");
  });
});

describe("목록 수의 검사 실패 — 동작을 가리지 않는 문구 '감시 대상은 1 ~ 40개여야 합니다'", () => {
  it("더하기의 41번째 → 422 '감시 대상은 1 ~ 40개여야 합니다' · '마지막 하나'라는 말이 없다 · 새 판 없음", async () => {
    const forty = Array.from({ length: 40 }, (_unused, index) => monitorLine(`m-${index}`, "MONITOR_BACKEND_URL", `/h${index}`));
    alert.revisions = [{ id: 1, created_at: "2026-12-10T00:00:00Z", created_by: "seed", monitors: forty, applied: true }];
    alert.runningRevision = 1;
    useSession();
    let response = await post("add", FIRST_FIELDS.add);
    if (response.status === 200) response = await post("add", formOf(await response.text())!.hidden);
    const text = textOf(await expectPage(response, 422));
    expect(text).toContain("감시 대상은 1 ~ 40개여야 합니다");
    expect(text).not.toContain("마지막 하나");
    expect(alert.revisions).toHaveLength(1);
  });
});

describe("로그 — 첫 걸음의 낱말(빼기 · 되돌리기) · 고치기의 새 이름", () => {
  it.each([["remove", "target=front"], ["restore", "action=restore"]] as const)("%s 첫 걸음 → 한 줄 ':alert-monitor:confirmation_required' · %s", async (action, piece) => {
    useSession();
    await confirmationStep(action);
    const lines = monitorLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/:alert-monitor:confirmation_required\b/);
    expect(lines[0]).toContain(`action=${action}`);
    expect(lines[0]).toContain(piece);
  });

  it("고치기 saved 줄 — target=<대상> · 이름이 바뀌지 않으므로 ' name=' 덧붙임이 없다", async () => {
    useSession();
    const hidden = await confirmationStep("edit", { ...FIRST_FIELDS.edit, path: "/live" });
    consoleLines.length = 0;
    await post("edit", hidden);
    const [saved] = monitorLines();
    expect(saved).toMatch(/:alert-monitor:saved\b/);
    expect(saved).toContain("target=front");
    expect(saved).not.toContain(" name=");
  });
});

describe("고치기의 첫 걸음 — name 칸은 받지 않는다(400) · 바뀐 것 없음은 probe 전에 422", () => {
  it.each([["다른 줄과 같은 이름", "backend"], ["새 이름", "web"], ["대상과 같은 이름", "front"]])("첫 걸음에 name 칸(%s)이 오면 400 '요청의 꼴이 맞지 않습니다'(모르는 칸) · 알림 서버 호출 0", async (_label, name) => {
    useSession();
    const html = await expectPage(await post("edit", { ...FIRST_FIELDS.edit, name }), 400);
    expect(textOf(html)).toContain("요청의 꼴이 맞지 않습니다");
    expect(alert.requests).toHaveLength(0);
  });

  it("둘째 걸음에 name 칸을 끼워 넣어도 400 · 알림 서버 호출 0(첫 걸음 뒤로) · 새 판 없음", async () => {
    useSession();
    const hidden = await confirmationStep("edit");
    const before = alert.requests.length;
    const html = await expectPage(await post("edit", { ...hidden, name: "web" }), 400);
    expect(textOf(html)).toContain("요청의 꼴이 맞지 않습니다");
    expect(alert.requests).toHaveLength(before);
    expect(alert.revisions).toHaveLength(3);
  });

  it("지금 값과 같으면(front · MONITOR_FRONT_URL · /healthz · status) 첫 걸음 422 '바뀐 것이 없습니다' · 확인 화면 없음 · 쓰기 0", async () => {
    useSession();
    const html = await expectPage(await post("edit", { target: "front", address_variable: "MONITOR_FRONT_URL", path: "/healthz", expect: "status" }), 422);
    expect(textOf(html)).toContain("바뀐 것이 없습니다");
    expect(html).not.toMatch(/<form/i);
    expect(alert.writes()).toHaveLength(0);
  });
});

describe("기한 신호 — 알림 서버를 부르는 모든 호출에 AbortSignal 이 실제로 넘어간다(테스트의 빈 곳)", () => {
  it("GET /settings · GET /settings/revisions/N · probe · POST /settings/revisions · POST …/restore · GET /monitors — 호출마다 init.signal 이 AbortSignal", async () => {
    alert.downNames = ["front"];
    useSession();
    await confirmedChange("add");
    await confirmedChange("remove", { target: "backend-deps" });
    await confirmedChange("restore", { revision: "1" });
    const seen = new Set(alert.requests.map((request) => `${request.method} ${request.path.replace(/\/\d+(?=\/|$)/, "/N")}`));
    for (const route of ["GET /settings", "GET /settings/revisions/N", "POST /settings/monitors/probe", "POST /settings/revisions", "POST /settings/revisions/N/restore", "GET /monitors"]) {
      expect(seen, route).toContain(route);
    }
    for (const request of alert.requests) expect(request.init.signal, `${request.method} ${request.path}`).toBeInstanceOf(AbortSignal);
  });
});
