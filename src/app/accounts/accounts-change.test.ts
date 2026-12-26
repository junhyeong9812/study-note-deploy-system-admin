/** 가입 신청의 바꾸기 — 화면이 그린 폼을 그대로 보내 본다(라우트의 이름과 칸의 이름을 가정하지 않는다).
 * 차례: 출처 → 세션 → 본문의 꼴 → 설정 → 확인. 승인(정지 풀기 포함)과 삭제는 확인 화면과 비밀번호를 지나야 하고, 거절과 정지는 바로 된다.
 * 앞 단계가 거절하면 뒤 단계의 호출(backend · 관측 서버의 시도 기록)이 없음을 가짜의 기록으로 본다. */
import { existsSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    has: (name: string) => cookieJar.has(name),
    getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import { hash } from "@node-rs/argon2";
import { SESSION_COOKIE_NAME, SESSION_LIFETIME_MILLISECONDS, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_PASSWORD, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { bodyCutResponse, fetchFailureWithoutCause, undiciFetchFailure } from "@/features/deploy-redeploy/lib/redeploy-test-fakes";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_BACKEND_URL, FAKE_DEPLOY_MASTER_URL, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, FORBIDDEN_IN_RESULTS,
  expectNoForbiddenText, jsonBody, textResponse,
} from "@/shared/lib/upstream-test-fakes";
import {
  ACCOUNTS_PAGE_FILE, ACCOUNT_ADMIN_SECRET_HEADER, APPROVED_ID, CONFIGURED_ID, FAKE_ACCOUNT_ADMIN_SECRET, PENDING_ID, PENDING_LATER_ID, REJECTED_ID, SUSPENDED_ID,
  backendRefusal, byTag, confirmationField, confirmationIn, createFakeAccountsBackend, htmlText, parseHtml, send, submissionFor, withValue,
  type AccountStatus, type FakeAccountsBackend, type Operation, type SendOptions, type Submission,
} from "./accounts-contract-test-fakes";

const LOGIN_SERVICE_KEY = Symbol.for("study-note-admin.login-service");
const WRONG_PASSWORD = "fake-wrong-password-marker-pw7";
const FIVE_MINUTES = 5 * 60 * 1000;
const UNKNOWN_TEXT = "바뀌었는지 모릅니다 — 다시 읽어 확인하세요";
/** HTML · 응답 · 로그 어디에도 나오면 안 되는 글자 */
const FORBIDDEN = [
  ...FORBIDDEN_IN_RESULTS, FAKE_ACCOUNT_ADMIN_SECRET, "X-Account-Admin-Secret", ACCOUNT_ADMIN_SECRET_HEADER, FAKE_SIGNING_KEY, FAKE_PASSWORD, WRONG_PASSWORD,
];

/** 확인과 비밀번호가 있어야 하는 바꿈 — 승인으로 가는 것 전부와 삭제 */
const GUARDED: [string, number, Operation, AccountStatus, AccountStatus | null][] = [
  ["대기 → 승인", PENDING_ID, "approve", "pending", "approved"],
  ["거절 → 승인", REJECTED_ID, "approve", "rejected", "approved"],
  ["정지 → 풀기", SUSPENDED_ID, "approve", "suspended", "approved"],
  ["대기인 사람 삭제", PENDING_ID, "delete", "pending", null],
  ["정지된 사람 삭제", SUSPENDED_ID, "delete", "suspended", null],
];
/** 바로 되는 바꿈 — 거절과 정지 */
const DIRECT: [string, number, Operation, AccountStatus, AccountStatus][] = [
  ["대기 → 거절", PENDING_ID, "reject", "pending", "rejected"],
  ["이용 중 → 정지", APPROVED_ID, "suspend", "approved", "suspended"],
];

let passwordHash = "";
let baseTime = Date.UTC(2026, 11, 26, 0, 0, 0);
let backend: FakeAccountsBackend;
let respondAttempt: (body: Record<string, unknown>) => Response | Promise<Response>;
const attempts: Record<string, unknown>[] = [];
const callOrder: string[] = [];
const written: string[] = [];
const consoleLines: string[] = [];

const verdict = (overrides: Record<string, unknown> = {}) =>
  jsonBody({ success: true, data: { allowed: true, outcome: "success", locked_until: null, lock_started: false, failures: 0, ...overrides } });

beforeAll(async () => { passwordHash = await hash(FAKE_PASSWORD, { algorithm: 2 }); });

beforeEach(() => {
  baseTime += 3_600_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(baseTime);
  delete (globalThis as Record<symbol, unknown>)[LOGIN_SERVICE_KEY];
  for (const record of [attempts, callOrder, written, consoleLines]) record.length = 0;
  respondAttempt = (body) => (body.credential_ok ? verdict() : verdict({ allowed: false, outcome: "failure", failures: 1 }));
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries({
    ADMIN_USER: FAKE_ADMIN_ID, ADMIN_PASSWORD_HASH: passwordHash, SESSION_SECRET: FAKE_SIGNING_KEY, ADMIN_ORIGIN: FAKE_ORIGIN, OBSERVE_URL: FAKE_OBSERVE_URL,
    OBSERVE_SECRET: FAKE_OBSERVE_SECRET, ALERT_URL: FAKE_ALERT_URL, ALERT_SECRET: FAKE_ALERT_SECRET, DEPLOY_MASTER_URL: FAKE_DEPLOY_MASTER_URL,
    DEPLOY_SECRET: FAKE_DEPLOY_SECRET, BACKEND_URL: FAKE_BACKEND_URL, LOG_REDIS_URL: "", ACCOUNT_ADMIN_SECRET: FAKE_ACCOUNT_ADMIN_SECRET,
  })) vi.stubEnv(name, value);
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000));
  backend = createFakeAccountsBackend();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    callOrder.push(`${(init.method ?? "GET").toUpperCase()} ${url.origin}${url.pathname}`);
    if (url.origin === new URL(FAKE_BACKEND_URL).origin) return backend.fetch(url, init);
    if (url.origin === new URL(FAKE_OBSERVE_URL).origin) {
      if (url.pathname !== "/auth/attempts") return jsonBody({ success: true, data: {} });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      attempts.push(body);
      return respondAttempt(body);
    }
    if (url.origin === new URL(FAKE_ALERT_URL).origin) return jsonBody({ success: true, data: { sent: true } }, 202);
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
  expectNoForbiddenText(written.join("\n"), FORBIDDEN);
  expectNoForbiddenText(consoleLines.join("\n"), FORBIDDEN);
});

async function openPage(): Promise<string> {
  expect(existsSync(ACCOUNTS_PAGE_FILE), "가입 신청 화면이 없다").toBe(true);
  const { default: AccountsPage } = await import(/* @vite-ignore */ ACCOUNTS_PAGE_FILE);
  const element = await AccountsPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  const html = renderer.renderToStaticMarkup(element);
  written.push(html);
  return html;
}

/** 폼을 보내고 상태와 글을 받는다 — 받은 것은 모두 적어 두어 끝에 비밀값을 찾는다 */
async function submit(submission: Submission, options: SendOptions = {}) {
  const response = await send(submission, options);
  const html = await response.text();
  written.push(`${[...response.headers].map(([name, value]) => `${name}: ${value}`).join("\n")}\n${html}`);
  return { status: response.status, headers: response.headers, html, text: htmlText(html) };
}
type Answer = Awaited<ReturnType<typeof submit>>;

/** 화면을 열어 그 단추의 폼을 읽는다. 화면을 여는 데 쓴 요청은 세지 않는다 */
async function formFor(id: number, operation: Operation): Promise<Submission> {
  const submission = submissionFor(await openPage(), id, operation);
  resetCalls();
  return submission;
}
function resetCalls() {
  backend.requests.length = 0;
  callOrder.length = 0;
}

/** 첫 걸음까지 — 화면의 폼과 확인 화면의 폼 */
async function confirmationFor(id: number, operation: Operation) {
  const first = await formFor(id, operation);
  const answer = await submit(first);
  expect(answer.status, answer.text.slice(0, 200)).toBe(200);
  resetCalls();
  return { first, confirmation: confirmationIn(answer.html) };
}

function expectHtmlRefusal(answer: Answer) {
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(answer.headers.get("content-type") ?? "").toContain("text/html");
  expect(answer.headers.get("cache-control") ?? "").toContain("no-store");
  expect(answer.headers.get("set-cookie")).toBeNull();
}
function expectChanged(answer: Answer) {
  expect([200, 303], answer.text.slice(0, 200)).toContain(answer.status);
  expect(answer.headers.get("set-cookie")).toBeNull();
  expect(backend.applied).toBe(1);
  expect(backend.changes()).toHaveLength(1);
}
const expectNoChangeRequest = () => expect(backend.changes().map((request) => `${request.method} ${request.path}`), "backend 로 간 바꾸는 요청").toEqual([]);
const expectNothingCalled = () => expect(callOrder, "backend 와 관측 서버의 호출").toEqual([]);

describe("출처 → 세션 → 본문의 꼴 → 설정 — 앞에서 거절하면 backend 도 관측 서버도 부르지 않는다", () => {
  const ALL = [...DIRECT, ...GUARDED.filter(([label]) => label === "대기 → 승인" || label === "대기인 사람 삭제")].map(([label, id, operation]) => [label, id, operation] as const);

  for (const [label, id, operation] of ALL) {
    it.each([["없음", null], ["다른 사이트", "https://evil.example.test"], ["null", "null"], ["끝에 / 가 붙음", `${FAKE_ORIGIN}/`]])(
      `${label} — 출처가 틀리면(%s) 403 origin_rejected`, async (_origin, origin) => {
        const answer = await submit(await formFor(id, operation), { origin, password: FAKE_PASSWORD });
        expect(answer.status).toBe(403);
        expect(JSON.parse(answer.html)).toEqual({ success: false, error: { code: "origin_rejected" } });
        expectNothingCalled();
      });

    it.each([
      ["없음", () => null],
      ["다른 열쇠로 서명", () => issueSessionToken("fake-other-signing-key-for-tests-0000000000", Date.now())],
      ["만료", () => issueSessionToken(FAKE_SIGNING_KEY, Date.now() - SESSION_LIFETIME_MILLISECONDS - 1000)],
    ])(`${label} — 세션이 틀리면(%s) 401 unauthorized`, async (_session, token) => {
      const submission = await formFor(id, operation);
      cookieJar.clear();
      const value = token();
      if (value !== null) cookieJar.set(SESSION_COOKIE_NAME, value);
      const answer = await submit(submission, { password: FAKE_PASSWORD });
      expect(answer.status).toBe(401);
      expect(JSON.parse(answer.html)).toEqual({ success: false, error: { code: "unauthorized" } });
      expectNothingCalled();
    });

    it.each([
      ["JSON", (submission: Submission): SendOptions => ({ contentType: "application/json", rawBody: JSON.stringify(Object.fromEntries(submission.fields)) })],
      ["Content-Type 없음", (): SendOptions => ({ contentType: null })],
      ["앞만 같은 매체 종류", (): SendOptions => ({ contentType: "application/x-www-form-urlencodedevil" })],
      ["너무 큼", (submission: Submission): SendOptions => ({ rawBody: `${new URLSearchParams(submission.fields)}&password=${"p".repeat(100_000)}` })],
    ])(`${label} — 본문의 꼴이 틀리면(%s) 400`, async (_body, options) => {
      const submission = await formFor(id, operation);
      const answer = await submit(submission, options(submission));
      expect(answer.status).toBe(400);
      expectHtmlRefusal(answer);
      expectNothingCalled();
    });

    it(`${label} — 비밀값의 설정이 비면 503`, async () => {
      const submission = await formFor(id, operation);
      vi.stubEnv("ACCOUNT_ADMIN_SECRET", "");
      const answer = await submit(submission, { password: FAKE_PASSWORD });
      expect(answer.status).toBe(503);
      expectHtmlRefusal(answer);
      expectNothingCalled();
    });
  }

  it("확인 화면을 지난 뒤에도 출처와 세션을 다시 본다 — 비밀번호를 확인하지 않는다", async () => {
    const { confirmation } = await confirmationFor(PENDING_ID, "approve");
    expect((await submit(confirmation, { password: FAKE_PASSWORD, origin: "https://evil.example.test" })).status).toBe(403);
    cookieJar.clear();
    expect((await submit(confirmation, { password: FAKE_PASSWORD })).status).toBe(401);
    expectNothingCalled();
  });

  it.each([
    ["숫자가 아닌 번호", "abc"], ["음수", "-1"], ["지수", "7e5"], ["경로를 벗어나는 번호", "710001/../710002"], ["빈 번호", ""], ["없는 번호", "799999"],
  ])("번호를 꾸미면 바꾸는 요청이 없다: %s", async (_label, id) => {
    const submission = await formFor(PENDING_ID, "reject");
    const forged = { ...submission, fields: submission.fields.map(([name, value]): [string, string] => [name, value === String(PENDING_ID) ? id : value]) };
    expect(forged.fields, "번호가 든 칸").not.toEqual(submission.fields);
    expectHtmlRefusal(await submit(forged));
    expect(backend.applied).toBe(0);
    expectNoChangeRequest();
  });

  it("같은 칸을 둘 보내면 바꾸지 않는다", async () => {
    const submission = await formFor(PENDING_ID, "reject");
    expectHtmlRefusal(await submit({ ...submission, fields: [...submission.fields, ...submission.fields] }));
    expectNoChangeRequest();
  });
});

describe("거절과 정지 — 비밀번호 없이 바로", () => {
  it.each(DIRECT)("%s — 본 상태와 바꿀 상태를 한 번 보내고, 비밀번호를 묻거나 확인하지 않는다", async (_label, id, operation, from, to) => {
    const answer = await submit(await formFor(id, operation));
    expectChanged(answer);
    const [request] = backend.changes();
    expect([request.method, request.path, request.body]).toEqual(["POST", `/internal/accounts/${id}/status`, { from, to }]);
    expect(request.headers.get("content-type")).toMatch(/^application\/json/);
    expect(request.headers.get(ACCOUNT_ADMIN_SECRET_HEADER)).toBe(FAKE_ACCOUNT_ADMIN_SECRET);
    expect(request.headers.get("x-caller-service")).toBe("admin");
    expect(backend.account(id)!.status).toBe(to);
    expect(attempts).toEqual([]);
  });
});

describe("승인과 삭제 — 확인 화면과 비밀번호", () => {
  it.each(GUARDED)("%s — 첫 걸음은 확인 화면만 낸다. 비밀번호를 함께 보내도 보지 않고 바꾸지 않는다", async (_label, id, operation) => {
    const submission = await formFor(id, operation);
    for (const options of [{}, { password: FAKE_PASSWORD }]) {
      const answer = await submit(submission, options);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control") ?? "").toContain("no-store");
      confirmationIn(answer.html);
      expect(byTag(parseHtml(answer.html), "script")).toEqual([]);
      expect(answer.text, "누구의 일인지").toMatch(new RegExp(`user-${id}|${90_000_000 + id}`));
      expectNoChangeRequest();
      expect(attempts).toEqual([]);
    }
  });

  it.each(GUARDED)("%s — 맞는 비밀번호면 비밀번호를 확인한 뒤 한 번 바꾼다", async (_label, id, operation, from, to) => {
    const { confirmation } = await confirmationFor(id, operation);
    const answer = await submit(confirmation, { password: FAKE_PASSWORD });
    expectChanged(answer);
    const [request] = backend.changes();
    if (to === null) {
      expect([request.method, request.path, request.search]).toEqual(["DELETE", `/internal/accounts/${id}`, `?from=${from}`]);
      expect(backend.account(id)).toBeUndefined();
    } else {
      expect([request.method, request.path, request.body]).toEqual(["POST", `/internal/accounts/${id}/status`, { from, to }]);
      expect(backend.account(id)!.status).toBe(to);
    }
    expect(request.headers.get(ACCOUNT_ADMIN_SECRET_HEADER)).toBe(FAKE_ACCOUNT_ADMIN_SECRET);
    expect(attempts.map((attempt) => attempt.credential_ok)).toEqual([true]);
    const changeIndex = callOrder.findIndex((call) => /^(POST|DELETE) /.test(call) && call.includes("/internal/accounts/"));
    expect(callOrder.indexOf(`POST ${FAKE_OBSERVE_URL}/auth/attempts`)).toBeLessThan(changeIndex);
  });

  it.each(GUARDED)("%s — 빈 비밀번호와 틀린 비밀번호는 401 이고 바꾸는 요청이 없다. 틀린 것만 로그인의 잠금 횟수에 든다", async (_label, id, operation) => {
    const { confirmation } = await confirmationFor(id, operation);
    expect((await submit(confirmation, { password: "" })).status).toBe(401);
    expect(attempts).toEqual([]);
    expect((await submit(confirmation, { password: WRONG_PASSWORD })).status).toBe(401);
    expect(attempts.map((attempt) => attempt.credential_ok)).toEqual([false]);
    expectNoChangeRequest();
  });

  it.each(["approve", "delete"] as const)("%s — 잠겨 있으면 맞는 비밀번호도 423 이고 바꾸는 요청이 없다", async (operation) => {
    respondAttempt = () => verdict({ allowed: false, outcome: "locked", locked_until: "2026-12-26T09:15:00.000Z", failures: 5 });
    const { confirmation } = await confirmationFor(PENDING_ID, operation);
    expect((await submit(confirmation, { password: FAKE_PASSWORD })).status).toBe(423);
    expectNoChangeRequest();
  });

  it("이름에 HTML 이 섞여도 확인 화면과 결과에 태그로 들어가지 않는다", async () => {
    const login = "\"><img src=x onerror=alert(1)><script>alert(2)</script>";
    backend.account(PENDING_ID)!.github_login = login;
    const answer = await submit(await formFor(PENDING_ID, "approve"));
    expect(answer.html).not.toMatch(/<img|<script/);
    const result = await submit(confirmationIn(answer.html), { password: FAKE_PASSWORD });
    expect(result.html).not.toMatch(/<img|<script/);
    expectChanged(result);
  });
});

describe("확인 값은 그 사람 · 그 일 · 그때 본 상태 · 5분에만 통한다 — 어긋나면 비밀번호를 보지 않는다", () => {
  function expectRefusedBeforePassword(answer: Answer) {
    expectHtmlRefusal(answer);
    expect(answer.status).toBeLessThan(500);
    expect(attempts, "관측 서버의 시도 기록").toEqual([]);
    expectNoChangeRequest();
    expect(backend.applied).toBe(0);
  }

  it.each(["approve", "delete"] as const)("다른 사람에게 쓰면 거절한다: %s", async (operation) => {
    const { confirmation } = await confirmationFor(PENDING_ID, operation);
    expectRefusedBeforePassword(await submit(withValue(confirmation, String(PENDING_ID), String(PENDING_LATER_ID)), { password: FAKE_PASSWORD }));
  });

  it.each([["approve", "delete"], ["delete", "approve"]] as const)("%s 의 확인 값을 %s 에 쓰면 거절한다", async (confirmed, used) => {
    const source = await confirmationFor(PENDING_ID, confirmed);
    const target = await confirmationFor(PENDING_ID, used);
    const [, token] = confirmationField(source.first, source.confirmation);
    const [, replaced] = confirmationField(target.first, target.confirmation);
    expectRefusedBeforePassword(await submit(withValue(target.confirmation, replaced, token), { password: FAKE_PASSWORD }));
  });

  it("본 상태를 다른 상태로 고쳐 쓰면 거절한다", async () => {
    const { confirmation } = await confirmationFor(PENDING_ID, "delete");
    backend.account(PENDING_ID)!.status = "rejected";
    expectRefusedBeforePassword(await submit(withValue(confirmation, "pending", "rejected"), { password: FAKE_PASSWORD }));
  });

  it.each([["approve", "rejected"], ["delete", "approved"]] as const)("%s 를 확인하는 사이 상태가 %s 로 바뀌었으면 바뀌지 않는다", async (operation, now) => {
    const { confirmation } = await confirmationFor(PENDING_ID, operation);
    backend.account(PENDING_ID)!.status = now;
    expectHtmlRefusal(await submit(confirmation, { password: FAKE_PASSWORD }));
    expect(backend.applied).toBe(0);
    expect(backend.account(PENDING_ID)!.status).toBe(now);
  });

  it("5분이 되면 410 이고, 그 바로 앞까지는 통한다", async () => {
    const expired = await confirmationFor(PENDING_ID, "approve");
    vi.setSystemTime(baseTime + FIVE_MINUTES);
    const refused = await submit(expired.confirmation, { password: FAKE_PASSWORD });
    expect(refused.status).toBe(410);
    expectRefusedBeforePassword(refused);

    const fresh = await confirmationFor(PENDING_ID, "approve");
    vi.setSystemTime(baseTime + FIVE_MINUTES * 2 - 1);
    expectChanged(await submit(fresh.confirmation, { password: FAKE_PASSWORD }));
  });

  it.each([["꾸민 값", "not-a-token"], ["서명만 바꿈", null]])("꼴이 틀리거나 서명이 다르면 거절한다: %s", async (_label, forged) => {
    const { first, confirmation } = await confirmationFor(PENDING_ID, "approve");
    const [, token] = confirmationField(first, confirmation);
    const changed = forged ?? `${token.slice(0, -4)}${token.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    expectRefusedBeforePassword(await submit(withValue(confirmation, token, changed), { password: FAKE_PASSWORD }));
  });

  it("확인 값과 비밀번호가 로그에 없다", async () => {
    const { first, confirmation } = await confirmationFor(PENDING_ID, "approve");
    const [, token] = confirmationField(first, confirmation);
    await submit(confirmation, { password: WRONG_PASSWORD });
    await submit(confirmation, { password: FAKE_PASSWORD });
    expect(consoleLines.join("\n")).not.toContain(token);
  });
});

describe("설정으로 허용된 계정 — 폼을 꾸며 보내도 바꾸는 요청이 없다", () => {
  it.each(["approve", "reject", "delete"] as const)("다른 사람의 폼에 번호만 바꿔 보낸다: %s", async (operation) => {
    const forged = withValue(await formFor(PENDING_ID, operation), String(PENDING_ID), String(CONFIGURED_ID));
    for (const options of [{}, { password: FAKE_PASSWORD }]) expectHtmlRefusal(await submit(forged, options));
    expectNoChangeRequest();
    expect(attempts).toEqual([]);
  });

  it.each(["approve", "delete"] as const)("확인하는 사이 설정에 들었으면 바꾸는 요청이 없다: %s", async (operation) => {
    const { confirmation } = await confirmationFor(PENDING_ID, operation);
    backend.account(PENDING_ID)!.allowed_by_configuration = true;
    expectHtmlRefusal(await submit(confirmation, { password: FAKE_PASSWORD }));
    expectNoChangeRequest();
  });
});

describe("backend 의 답", () => {
  /** 바꾸는 요청이 나가는 데까지 — 거절은 한 걸음, 승인과 삭제는 두 걸음 */
  async function run(operation: "approve" | "reject" | "delete"): Promise<Answer> {
    if (operation === "reject") return submit(await formFor(PENDING_ID, "reject"));
    return submit((await confirmationFor(PENDING_ID, operation)).confirmation, { password: FAKE_PASSWORD });
  }
  const OPERATIONS = ["approve", "reject", "delete"] as const;

  for (const operation of OPERATIONS) {
    it.each([
      [401, "unauthorized"], [404, "account_not_found"], [409, "allowed_by_configuration"], [409, "status_changed"], [422, "transition_not_allowed"],
    ])(`${operation} — 거절 %i %s 는 바뀌지 않은 것이다: 모른다고 하지 않고, 다시 보내지 않는다`, async (status, code) => {
      backend.changeAnswer = () => backendRefusal(status, code);
      const answer = await run(operation);
      expectHtmlRefusal(answer);
      expect(answer.text).not.toContain("모릅니다");
      expect(backend.changes()).toHaveLength(1);
    });

    it.each([
      ["503 storage_unavailable", () => backendRefusal(503, "storage_unavailable")],
      ["연결을 맺지 못함", () => Promise.reject(undiciFetchFailure("ECONNREFUSED"))],
      ["다른 곳으로 보냄(302)", () => new Response(null, { status: 302, headers: { location: "http://elsewhere.example.test/" } })],
    ])(`${operation} — %s: 된 것으로 보이지 않고 다시 보내지 않는다`, async (_label, respond) => {
      backend.changeAnswer = respond;
      expectHtmlRefusal(await run(operation));
      expect(backend.changes()).toHaveLength(1);
    });

    it.each([
      ["기한이 참", () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"))],
      ["보낸 뒤 끊김", () => Promise.reject(undiciFetchFailure("UND_ERR_SOCKET"))],
      ["까닭을 모르는 실패", () => Promise.reject(fetchFailureWithoutCause())],
      ["본문을 읽다 끊김", () => bodyCutResponse(200)],
      ["200 인데 깨진 JSON", () => textResponse("{\"success\":true,\"data\":")],
    ])(`${operation} — 답을 받지 못하면(%s) 모른다고 말하고 다시 보내지 않는다. backend 는 이미 바꿨을 수 있다`, async (_label, respond) => {
      backend.changeAnswer = respond;
      backend.afterApplying = true;
      const answer = await run(operation);
      expectHtmlRefusal(answer);
      expect(answer.text).toContain(UNKNOWN_TEXT);
      expect(answer.text).not.toMatch(/바뀌지 않았습니다|바꾸지 않았습니다/);
      expect(byTag(parseHtml(answer.html), "a").map((link) => link.attributes.href), "다시 읽으러 가는 링크").toContain("/accounts");
      expect(backend.changes()).toHaveLength(1);
      expect(backend.applied).toBe(1);
    });
  }

  it("409 둘은 서로 다른 글이다 — 다시 읽을 일과 설정에서 뺄 일은 다르다", async () => {
    backend.changeAnswer = () => backendRefusal(409, "status_changed");
    const changed = await run("reject");
    resetCalls();
    backend.changeAnswer = () => backendRefusal(409, "allowed_by_configuration");
    const configured = await run("reject");
    expect(changed.text).not.toBe(configured.text);
    expect(configured.text).toContain("설정");
  });

  it("화면을 연 뒤 다른 곳에서 상태가 바뀌었으면 거절이 그 상태를 덮지 않는다", async () => {
    const submission = await formFor(PENDING_ID, "reject");
    backend.account(PENDING_ID)!.status = "approved";
    expectHtmlRefusal(await submit(submission));
    expect(backend.applied).toBe(0);
    expect(backend.account(PENDING_ID)!.status).toBe("approved");
  });

  it("화면을 연 뒤 그 사람이 탈퇴했으면 바꾸지 않고 알린다", async () => {
    const submission = await formFor(PENDING_ID, "reject");
    backend.accounts = backend.accounts.filter((account) => account.id !== PENDING_ID);
    expectHtmlRefusal(await submit(submission));
    expect(backend.applied).toBe(0);
  });
});
