/** POST /api/accounts/change — 실제 route · 실제 loginService(argon2 · 잠금 판정) · 실제 설정 읽기 + 가짜 fetch(backend · 관측 서버).
 * 앞 단계가 거절하면 뒤 단계의 호출이 0 임을 가짜의 기록으로 본다. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined) }),
  headers: async () => new Headers({ "x-request-id": "trace_accounts_01" }),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import { hash } from "@node-rs/argon2";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/accounts/change/route";
import {
  ACCOUNT_SECRET_HEADER, APPROVED, CONFIGURED, FAKE_ACCOUNT_ADMIN_SECRET, PENDING, REJECTED, SUSPENDED, accountRow, createFakeAccountBackend, turnLoginOff,
  type FakeAccountBackend,
} from "@/features/accounts/lib/accounts-test-fakes";
import { SESSION_COOKIE_NAME, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_PASSWORD, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { middleware } from "@/middleware";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_BACKEND_URL, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, expectNoForbiddenText, jsonBody, leakyErrorBody, leakyNetworkError, textResponse,
} from "@/shared/lib/upstream-test-fakes";

const WRONG_PASSWORD = "fake-wrong-password-marker-pw7";
type Fields = Record<string, string | string[]>;

let passwordHash = "";
let baseTime = Date.UTC(2026, 11, 26, 0, 0, 0);
let backend: FakeAccountBackend;
let observeVerdict: ((credentialOk: boolean) => Record<string, unknown>) | null;
const attempts: Record<string, unknown>[] = [];
const consoleLines: string[] = [];

beforeAll(async () => {
  passwordHash = await hash(FAKE_PASSWORD, { algorithm: 2 });
});

beforeEach(() => {
  baseTime += 3_600_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(baseTime);
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("study-note-admin.login-service")];
  attempts.length = 0;
  consoleLines.length = 0;
  observeVerdict = null;
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000));
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries({
    ADMIN_USER: FAKE_ADMIN_ID, ADMIN_PASSWORD_HASH: passwordHash, SESSION_SECRET: FAKE_SIGNING_KEY, ADMIN_ORIGIN: FAKE_ORIGIN,
    OBSERVE_URL: FAKE_OBSERVE_URL, OBSERVE_SECRET: FAKE_OBSERVE_SECRET, ALERT_URL: FAKE_ALERT_URL, ALERT_SECRET: FAKE_ALERT_SECRET,
    BACKEND_URL: FAKE_BACKEND_URL, ACCOUNT_ADMIN_SECRET: FAKE_ACCOUNT_ADMIN_SECRET, LOG_REDIS_URL: "",
  })) vi.stubEnv(name, value);
  backend = createFakeAccountBackend();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== new URL(FAKE_OBSERVE_URL).origin) return backend.fetch(input, init);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    attempts.push(body);
    const credentialOk = body.credential_ok === true;
    const verdict = observeVerdict?.(credentialOk) ?? { allowed: credentialOk, outcome: credentialOk ? "success" : "failure" };
    return jsonBody({ success: true, data: { locked_until: null, lock_started: false, failures: 0, ...verdict } });
  }));
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const fieldsOf = (accountId: number, from: string, action: string, more: Fields = {}): Fields => ({ account_id: String(accountId), from, action, ...more });

function changeRequest(fields: Fields, options: { origin?: string | null; contentType?: string } = {}): Request {
  const headers = new Headers({ "x-real-ip": "198.51.100.77", "user-agent": "FakeBrowser/1.0", "content-type": options.contentType ?? "application/x-www-form-urlencoded" });
  if (options.origin !== null) headers.set("origin", options.origin ?? FAKE_ORIGIN);
  const body = new URLSearchParams(Object.entries(fields).flatMap(([name, value]) => [value].flat().map((each) => [name, each])));
  return new Request(`${FAKE_ORIGIN}/api/accounts/change`, { method: "POST", headers, body: body.toString() });
}

async function send(fields: Fields, options: Parameters<typeof changeRequest>[1] = {}) {
  const response = await POST(changeRequest(fields, options));
  const html = await response.text();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  for (const text of [html, consoleLines.join("\n")]) expectNoForbiddenText(text, [FAKE_ACCOUNT_ADMIN_SECRET, WRONG_PASSWORD, FAKE_PASSWORD, "backend.example.test"]);
  return { status: response.status, html };
}

const confirmationIn = (html: string) => /name="confirmation" value="([^"]+)"/.exec(html)?.[1] ?? "";

async function confirmationFor(fields: Fields): Promise<string> {
  const { status, html } = await send(fields);
  expect(status).toBe(200);
  expect(confirmationIn(html)).toMatch(/^ac1\./);
  return confirmationIn(html);
}

function expectNothingHappened() {
  expect(attempts, "비밀번호 확인").toHaveLength(0);
  expect(backend.changes(), "바꾸는 요청").toHaveLength(0);
}

const PASSWORD_CASES: [string, Fields, { method: string; path: string; body: unknown }][] = [
  ["승인", fieldsOf(PENDING, "pending", "approve"), { method: "POST", path: `/internal/accounts/${PENDING}/status`, body: { from: "pending", to: "approved" } }],
  ["거절한 사람의 승인", fieldsOf(REJECTED, "rejected", "approve"), { method: "POST", path: `/internal/accounts/${REJECTED}/status`, body: { from: "rejected", to: "approved" } }],
  ["정지 풀기", fieldsOf(SUSPENDED, "suspended", "resume"), { method: "POST", path: `/internal/accounts/${SUSPENDED}/status`, body: { from: "suspended", to: "approved" } }],
  ["삭제(신청)", fieldsOf(PENDING, "pending", "delete"), { method: "DELETE", path: `/internal/accounts/${PENDING}?from=pending`, body: null }],
  ["삭제(이용 중)", fieldsOf(APPROVED, "approved", "delete"), { method: "DELETE", path: `/internal/accounts/${APPROVED}?from=approved`, body: null }],
];
const DIRECT_CASES: [string, Fields, string][] = [
  ["거절", fieldsOf(PENDING, "pending", "reject"), "rejected"],
  ["정지", fieldsOf(APPROVED, "approved", "suspend"), "suspended"],
];

describe("출처 · 세션 — 어느 일이든 먼저 본다", () => {
  for (const [label, fields] of [...PASSWORD_CASES, ...DIRECT_CASES]) {
    it.each([[null], ["https://evil.example.test"], [`${FAKE_ORIGIN}/`]])(`${label} · 출처 %j → 403 · 아무것도 부르지 않는다`, async (origin) => {
      const { status, html } = await send(fields, { origin });
      expect(status).toBe(403);
      expect(JSON.parse(html)).toEqual({ success: false, error: { code: "origin_rejected" } });
      expect(backend.calls).toHaveLength(0);
    });

    it(`${label} · 세션 없음 → 401 · 아무것도 부르지 않는다`, async () => {
      cookieJar.clear();
      expect((await send(fields)).status).toBe(401);
      expect(backend.calls).toHaveLength(0);
    });
  }

  it.each(["/accounts", "/api/accounts", "/api/accounts/change"])("middleware 도 세션 없는 %s 를 막는다", (path) => {
    vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
    const response = middleware(new NextRequest(`${FAKE_ORIGIN}${path}`, { method: "POST" }));
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(response.status).toBe(path.startsWith("/api/") ? 401 : 307);
  });
});

describe("본문의 꼴 · 설정", () => {
  it.each([
    ["모르는 칸", { ...fieldsOf(PENDING, "pending", "reject"), github_login: "x" }],
    ["칸이 둘", { ...fieldsOf(PENDING, "pending", "reject"), action: ["reject", "delete"] }],
    ["번호 0", { ...fieldsOf(PENDING, "pending", "reject"), account_id: "0" }],
    ["번호에 경로", { ...fieldsOf(PENDING, "pending", "reject"), account_id: "11/status" }],
    ["모르는 일", fieldsOf(PENDING, "pending", "promote")],
    ["물려받은 이름", fieldsOf(PENDING, "pending", "constructor")],
    ["모르는 상태", fieldsOf(PENDING, "banned", "reject")],
    ["칸 없음", {}],
  ] as [string, Fields][])("%s → 400 · 아무것도 부르지 않는다", async (_label, fields) => {
    expect((await send(fields)).status).toBe(400);
    expect(backend.calls).toHaveLength(0);
  });

  it("폼이 아닌 본문 → 400", async () => {
    expect((await send(fieldsOf(PENDING, "pending", "reject"), { contentType: "text/plain" })).status).toBe(400);
  });

  it.each([["approved", "approve"], ["rejected", "suspend"], ["suspended", "reject"], ["pending", "resume"]])("%s 에 %s → 422 · 아무것도 부르지 않는다", async (from, action) => {
    expect((await send(fieldsOf(PENDING, from, action))).status).toBe(422);
    expect(backend.calls).toHaveLength(0);
  });

  it("비밀값이 없으면 503 '설정 없음' · 아무것도 부르지 않는다", async () => {
    vi.stubEnv("ACCOUNT_ADMIN_SECRET", "");
    const { status, html } = await send(fieldsOf(PENDING, "pending", "reject"));
    expect(status).toBe(503);
    expect(html).toContain("설정 없음");
    expect(backend.calls).toHaveLength(0);
  });
});

describe("바꾸기 직전에 다시 읽는다", () => {
  for (const [label, fields] of [PASSWORD_CASES[0], PASSWORD_CASES[4], ...DIRECT_CASES]) {
    const accountId = Number(fields.account_id);
    it(`${label} · 그사이 상태가 바뀜 → 409 · 바꾸지 않는다`, async () => {
      backend.rows.find((row) => row.id === accountId)!.status = "rejected";
      const { status, html } = await send(fields);
      expect(status).toBe(409);
      expect(html).toContain("방금 누른 것이 이미 처리됐을 수 있습니다");
      expectNothingHappened();
    });

    it(`${label} · 설정으로 허용한 계정 → 409 · 바꾸지 않는다`, async () => {
      backend.rows.find((row) => row.id === accountId)!.allowed_by_configuration = true;
      const { status, html } = await send(fields);
      expect(status).toBe(409);
      expect(html).toContain("설정으로 허용한 계정입니다");
      expectNothingHappened();
    });

    it(`${label} · 없는 계정 → 404 · 읽지 못함 → 503`, async () => {
      backend.rows = [];
      expect((await send(fields)).status).toBe(404);
      backend.respond = () => { throw leakyNetworkError(); };
      expect((await send(fields)).status).toBe(503);
      expectNothingHappened();
    });
  }

  it.each([
    ["거절을", fieldsOf(PENDING, "pending", "reject"), 409], ["삭제를", fieldsOf(PENDING, "pending", "delete"), 404],
  ])("%s 두 번 누르면 둘째는 '이미 처리됐을 수 있다'고 말하고 다시 바꾸지 않는다", async (_label, fields, status) => {
    const sent = fields.action === "delete" ? { ...fields, confirmation: await confirmationFor(fields), password: FAKE_PASSWORD } : fields;
    expect((await send(sent)).status).toBe(200);
    const second = await send(sent);
    expect(second.status).toBe(status);
    expect(second.html).toContain("이 요청으로는 바꾸지 않았습니다. 방금 누른 것이 이미 처리됐을 수 있습니다. 화면을 다시 열어 확인하세요.");
    expect(second.html).not.toContain("그사이");
    expect(backend.changes()).toHaveLength(1);
  });

  it.each([
    ["다시 읽은 목록에서", "list"], ["backend 가 거절해서", "backend"],
  ])("설정으로 허용한 계정(%s) — 승인된 계정은 '뺀 뒤 정지', 아니면 '뺍니다'", async (_label, source) => {
    for (const [accountId, from, action, text] of [[APPROVED, "approved", "suspend", "허용 목록에서 뺀 뒤 이 화면에서 정지합니다"], [PENDING, "pending", "reject", "허용 목록에서 뺍니다"]] as const) {
      if (source === "list") backend.rows.find((row) => row.id === accountId)!.allowed_by_configuration = true;
      else backend.respond = (method) => (method === "GET" ? null : jsonBody({ success: false, error: { code: "allowed_by_configuration" } }, 409));
      const { status, html } = await send(fieldsOf(accountId, from, action));
      expect(status).toBe(409);
      expect(html).toContain(text);
    }
  });

  it("확인 화면을 본 뒤 바뀌어도 비밀번호를 보지 않고 409", async () => {
    const fields = fieldsOf(PENDING, "pending", "approve");
    const confirmation = await confirmationFor(fields);
    backend.rows[0].status = "rejected";
    expect((await send({ ...fields, confirmation, password: FAKE_PASSWORD })).status).toBe(409);
    expectNothingHappened();
  });
});

describe("거절 · 정지 — 비밀번호 없이 한 번에", () => {
  it.each(DIRECT_CASES)("%s → 200 · 한 번 보낸다 · 로그인 흐름 0", async (_label, fields, to) => {
    const { status } = await send(fields);
    expect(status).toBe(200);
    expect(attempts).toHaveLength(0);
    const changes = backend.changes();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ method: "POST", path: `/internal/accounts/${fields.account_id}/status`, body: { from: fields.from, to } });
    for (const call of backend.calls) {
      expect(call.headers.get(ACCOUNT_SECRET_HEADER)).toBe(FAKE_ACCOUNT_ADMIN_SECRET);
      expect(call.headers.get("x-caller-service")).toBe("admin");
      expect(call.headers.get("x-request-id")).toBe("trace_accounts_01");
    }
  });
});

describe("승인 · 정지 풀기 · 삭제 — 확인 화면과 비밀번호", () => {
  for (const [label, fields, expected] of PASSWORD_CASES) {
    it(`${label} · 확인 값이 없으면 비밀번호가 맞아도 확인 화면만`, async () => {
      const { status, html } = await send({ ...fields, password: FAKE_PASSWORD });
      expect(status).toBe(200);
      expect(html).toMatch(/<input[^>]*type="password"[^>]*required>/);
      expect(html).toContain(backend.rows.find((row) => String(row.id) === fields.account_id)!.github_login!);
      expect(html).not.toContain("<script");
      expectNothingHappened();
    });

    it(`${label} · 빈 · 틀린 비밀번호 → 401(같은 확인 값) · 맞으면 한 번 보낸다`, async () => {
      const confirmation = await confirmationFor(fields);
      const empty = await send({ ...fields, confirmation, password: "" });
      expect(empty.status).toBe(401);
      expect(attempts).toHaveLength(0);
      const wrong = await send({ ...fields, confirmation, password: WRONG_PASSWORD });
      expect(wrong.status).toBe(401);
      expect(confirmationIn(wrong.html)).toBe(confirmation);
      expect(attempts.map((attempt) => attempt.credential_ok)).toEqual([false]);
      expect(backend.changes()).toHaveLength(0);
      expect((await send({ ...fields, confirmation, password: FAKE_PASSWORD })).status).toBe(200);
      expect(backend.changes()).toHaveLength(1);
      expect(backend.changes()[0]).toMatchObject(expected);
    });
  }

  it("잠겨 있으면 맞는 비밀번호도 423 · 보내지 않는다", async () => {
    observeVerdict = () => ({ allowed: false, outcome: "locked", locked_until: "2026-12-27T00:00:00Z", failures: 5 });
    const fields = fieldsOf(PENDING, "pending", "approve");
    const confirmation = await confirmationFor(fields);
    expect((await send({ ...fields, confirmation, password: FAKE_PASSWORD })).status).toBe(423);
    expect(backend.changes()).toHaveLength(0);
  });

  it.each([
    ["다른 사람의 승인", fieldsOf(21, "pending", "approve")],
    ["같은 사람의 삭제", fieldsOf(PENDING, "pending", "delete")],
  ])("승인의 확인 값을 %s 에 쓰면 409 · 비밀번호를 보지 않는다 · 새 확인 값", async (_label, other) => {
    backend.rows.push(accountRow({ id: 21, github_id: 900021, github_login: "octo-second" }));
    const confirmation = await confirmationFor(fieldsOf(PENDING, "pending", "approve"));
    const { status, html } = await send({ ...other, confirmation, password: FAKE_PASSWORD });
    expect(status).toBe(409);
    expect(confirmationIn(html)).not.toBe(confirmation);
    expectNothingHappened();
  });

  it("본 상태가 다르면 — 거절했다 다시 연 신청의 앞 확인 값 · 정지를 풀었다 다시 정지한 뒤의 앞 확인 값은 통하지 않는다", async () => {
    const approve = await confirmationFor(fieldsOf(PENDING, "pending", "approve"));
    backend.rows[0].status = "rejected";
    expect((await send(fieldsOf(PENDING, "rejected", "approve", { confirmation: approve, password: FAKE_PASSWORD }))).status).toBe(409);
    const resume = await confirmationFor(fieldsOf(SUSPENDED, "suspended", "resume"));
    backend.rows.find((row) => row.id === SUSPENDED)!.status_changed_at = "2026-12-26T09:00:00Z";
    expect((await send(fieldsOf(SUSPENDED, "suspended", "resume", { confirmation: resume, password: FAKE_PASSWORD }))).status).toBe(409);
    expectNothingHappened();
  });

  it("다른 주인 계정으로 만든 확인 값은 통하지 않는다", async () => {
    const fields = fieldsOf(PENDING, "pending", "approve");
    vi.stubEnv("ADMIN_USER", "fake-other-admin");
    const confirmation = await confirmationFor(fields);
    vi.stubEnv("ADMIN_USER", FAKE_ADMIN_ID);
    expect((await send({ ...fields, confirmation, password: FAKE_PASSWORD })).status).toBe(409);
    expectNothingHappened();
  });

  it("5분이 지나면 410 · 꼴이 아니면 400 · 비밀번호를 보지 않는다", async () => {
    const fields = fieldsOf(PENDING, "pending", "approve");
    const confirmation = await confirmationFor(fields);
    expect((await send({ ...fields, confirmation: "ac1.x.y", password: FAKE_PASSWORD })).status).toBe(400);
    vi.setSystemTime(baseTime + 5 * 60_000);
    expect((await send({ ...fields, confirmation, password: FAKE_PASSWORD })).status).toBe(410);
    expectNothingHappened();
  });
});

describe("backend 의 답", () => {
  const reject = fieldsOf(PENDING, "pending", "reject");
  const answerChange = (respond: () => Response) => { backend.respond = (method) => (method === "GET" ? null : respond()); };

  it.each([
    ["끊김", () => { throw leakyNetworkError(); }],
    ["503", () => textResponse(leakyErrorBody(), 503)],
    ["읽을 수 없는 200", () => textResponse("<html>")],
  ] as [string, () => Response][])("%s → 504 '바뀌었는지 모릅니다' · 다시 보내지 않는다", async (_label, respond) => {
    answerChange(respond);
    const { status, html } = await send(reject);
    expect(status).toBe(504);
    expect(html).toContain("바뀌었는지 모릅니다 — 다시 읽어 확인하세요");
    expectNoForbiddenText(html);
    expect(backend.changes()).toHaveLength(1);
  });

  it.each([
    [404, "account_not_found", 404], [409, "status_changed", 409], [409, "allowed_by_configuration", 409], [422, "transition_not_allowed", 422],
    [401, "unauthorized", 502], [400, "invalid_request", 502],
  ])("거절 %i %s → %i · 다시 보내지 않는다", async (upstream, code, expected) => {
    answerChange(() => jsonBody({ success: false, error: { code } }, upstream));
    expect((await send(reject)).status).toBe(expected);
    expect(backend.changes()).toHaveLength(1);
  });
});

it("비밀값이 맞지 않으면(읽기의 401) 그렇게 말하고 바꾸지 않는다", async () => {
  backend.respond = () => textResponse(leakyErrorBody(), 401);
  const { status, html } = await send(fieldsOf(PENDING, "pending", "reject"));
  expect(status).toBe(503);
  expect(html).toContain("비밀값이 맞지 않습니다");
  expectNothingHappened();
});

describe("로그인이 꺼져 있으면 바꾸지 않고 그 까닭을 말한다", () => {
  function expectLoginOffPage({ status, html }: { status: number; html: string }) {
    expect(status).toBe(409);
    expect(html).toContain("로그인이 꺼져 있어 바꿀 수 없습니다");
    expect(html).not.toMatch(/설정으로 허용한 계정|허용 목록에서 뺍|허용 목록에서 뺀/);
  }

  for (const [label, fields] of [...PASSWORD_CASES, ...DIRECT_CASES]) {
    it(`${label} — 폼을 직접 보내도 409 · 비밀번호도 바꾸기도 없다`, async () => {
      turnLoginOff(backend);
      expectLoginOffPage(await send(fields));
      expectNothingHappened();
    });
  }

  it("허용 표시가 거짓이어도 보내지 않는다", async () => {
    backend.list.login_available = false;
    expectLoginOffPage(await send(fieldsOf(PENDING, "pending", "reject")));
    expectNothingHappened();
  });

  it.each(PASSWORD_CASES)("%s — 열어 둔 확인 화면에서 눌러도 409", async (_label, fields) => {
    const confirmation = await confirmationFor(fields);
    turnLoginOff(backend);
    expectLoginOffPage(await send({ ...fields, confirmation, password: FAKE_PASSWORD }));
    expectNothingHappened();
  });

  it("다시 읽은 뒤 꺼져 backend 가 거절하면 한 번 더 읽어 까닭을 가른다 · 바꾸기는 다시 보내지 않는다", async () => {
    backend.respond = (method) => {
      if (method === "GET") return null;
      turnLoginOff(backend);
      return jsonBody({ success: false, error: { code: "allowed_by_configuration" } }, 409);
    };
    expectLoginOffPage(await send(fieldsOf(PENDING, "pending", "reject")));
    expect(backend.calls.map((call) => call.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("그때 읽지 못하면 둘 가운데 하나로 단정하지 않는다", async () => {
    let refused = false;
    backend.respond = (method) => {
      if (method === "GET") return refused ? textResponse(leakyErrorBody(), 503) : null;
      refused = true;
      return jsonBody({ success: false, error: { code: "allowed_by_configuration" } }, 409);
    };
    const { status, html } = await send(fieldsOf(PENDING, "pending", "reject"));
    expect(status).toBe(409);
    expect(html).toContain("설정으로 허용한 계정이거나 로그인이 꺼져 있습니다");
    expect(backend.changes()).toHaveLength(1);
  });
});

describe("이름과 로그", () => {
  it("이름은 확인 · 결과 화면에서 이스케이프하고 로그에는 없다", async () => {
    backend.rows[0].github_login = "<img src=x>\u202Ename-marker";
    const fields = fieldsOf(PENDING, "pending", "approve");
    const confirmationPage = await send(fields);
    const done = await send({ ...fields, confirmation: confirmationIn(confirmationPage.html), password: FAKE_PASSWORD });
    expect(done.status).toBe(200);
    for (const { html } of [confirmationPage, done]) {
      expect(html).toContain("&lt;img src=x&gt;\uFFFDname-marker");
      expect(html).not.toContain("<img");
    }
    expect(consoleLines.join("\n")).not.toContain("name-marker");
  });

  it("한 요청에 결과 한 줄 — 누가 · 무엇을 · 계정 번호 · 본 상태 · 그 요청의 추적 ID", async () => {
    await send(fieldsOf(PENDING, "pending", "reject"));
    expect(consoleLines.filter((line) => line.includes("account-change:")))
      .toEqual([`trace_accounts_01:admin:account-change:done account=${FAKE_ADMIN_ID} action=reject target=${PENDING} from=pending`]);
  });
});
