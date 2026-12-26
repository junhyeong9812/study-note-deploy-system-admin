/** 가입 신청 화면(/accounts) — 실제 렌더(서버 컴포넌트 → HTML)를 가짜 backend 의 답으로 본다.
 * 보이는 것(이름 · 번호 · 신청 시각 · 상태 · 단추 · 대기 수와 상한) · 보이지 않는 것(대기와 거절의 마지막 로그인 · 비밀값) · 설정으로 허용된 계정 · 이름의 이스케이프와 링크 ·
 * 읽지 못한 것을 빈 목록으로 보이지 않는 것. */
import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { ADMIN_SCREENS } from "@/features/admin-shell/ui/admin-screens";
import { SESSION_COOKIE_NAME, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { bodyCutResponse, undiciFetchFailure } from "@/features/deploy-redeploy/lib/redeploy-test-fakes";
import { FAKE_BACKEND_URL, FORBIDDEN_IN_RESULTS, expectNoForbiddenText, jsonBody, leakyNetworkError, textResponse } from "@/shared/lib/upstream-test-fakes";
import {
  ACCOUNTS_PAGE_FILE, ACCOUNT_ADMIN_SECRET_HEADER, APPROVED_ID, CONFIGURED_ID, FAKE_ACCOUNT_ADMIN_SECRET, PENDING_ID, PENDING_LATER_ID, REJECTED_ID, SUSPENDED_ID,
  accountRow, accountSubmissions, backendAccount, backendRefusal, byTag, createFakeAccountsBackend, findAll, htmlText, parseHtml, rowContextText, submissionFor,
  submissionsOf, textOf, type FakeAccountsBackend, type Operation,
} from "./accounts-contract-test-fakes";

const FORBIDDEN = [...FORBIDDEN_IN_RESULTS, FAKE_ACCOUNT_ADMIN_SECRET, "X-Account-Admin-Secret", ACCOUNT_ADMIN_SECRET_HEADER];

let backend: FakeAccountsBackend;
const consoleLines: string[] = [];

/** 화면을 그린다 — 그릴 때마다 비밀값 · backend 의 주소 · 원문이 HTML 과 로그에 없는지 함께 본다 */
async function render(): Promise<string> {
  expect(existsSync(ACCOUNTS_PAGE_FILE), "가입 신청 화면이 없다").toBe(true);
  const { default: AccountsPage } = await import(/* @vite-ignore */ ACCOUNTS_PAGE_FILE);
  const element = await AccountsPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  const html = renderer.renderToStaticMarkup(element);
  expectNoForbiddenText(html, FORBIDDEN);
  expectNoForbiddenText(consoleLines.join("\n"), FORBIDDEN);
  return html;
}
const mainText = (html: string) => textOf(byTag(parseHtml(html), "main")[0] ?? parseHtml(html));
const alerts = (html: string) => findAll(parseHtml(html), (element) => element.attributes.role === "alert").map((element) => textOf(element));

beforeEach(() => {
  cookieJar.clear();
  consoleLines.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("LOG_REDIS_URL", "");
  vi.stubEnv("BACKEND_URL", FAKE_BACKEND_URL);
  vi.stubEnv("ACCOUNT_ADMIN_SECRET", FAKE_ACCOUNT_ADMIN_SECRET);
  cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000));
  backend = createFakeAccountsBackend();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== new URL(FAKE_BACKEND_URL).origin) throw new Error(`unexpected upstream ${url.hostname}`);
    return backend.fetch(url, init);
  }));
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

describe("여는 길", () => {
  it("제목은 '가입 신청'이고 내비게이션에 이 화면이 있다", async () => {
    expect(ADMIN_SCREENS.filter((screen) => screen.path === "/accounts").map((screen) => screen.title)).toEqual(["가입 신청"]);
    const page = parseHtml(await render());
    expect(byTag(page, "h1").map((heading) => textOf(heading))).toEqual(["가입 신청"]);
    expect(byTag(page, "a").filter((link) => link.attributes["aria-current"] === "page").map((link) => link.attributes.href)).toEqual(["/accounts"]);
  });

  it("세션이 없으면 로그인으로 보내고 backend 를 부르지 않는다", async () => {
    cookieJar.clear();
    await expect(render()).rejects.toThrow("redirect:/login");
    expect(backend.requests).toHaveLength(0);
  });

  it("backend 의 GET /internal/accounts 를 비밀값 머리글과 호출자 이름으로 한 번 부르고, 바꾸는 요청은 없다", async () => {
    await render();
    expect(backend.requests.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /internal/accounts"]);
    expect(backend.requests[0].headers.get(ACCOUNT_ADMIN_SECRET_HEADER)).toBe(FAKE_ACCOUNT_ADMIN_SECRET);
    expect(backend.requests[0].headers.get("x-caller-service")).toBe("admin");
  });

  it("비밀값의 설정이 비면 '설정 없음'이고 backend 를 부르지 않는다 · 폼이 없다", async () => {
    vi.stubEnv("ACCOUNT_ADMIN_SECRET", "");
    const html = await render();
    expect(mainText(html)).toContain("설정 없음");
    expect(backend.requests).toHaveLength(0);
    expect(submissionsOf(html)).toEqual([]);
  });
});

describe("사람마다의 줄", () => {
  it("GitHub 이름(프로필 링크) · 번호 · 신청 시각(한국 시간)", async () => {
    const row = accountRow(await render(), PENDING_ID);
    const profile = byTag(row, "a").filter((link) => link.attributes.href === `https://github.com/user-${PENDING_ID}`);
    expect(profile.map((link) => textOf(link))).toEqual([`user-${PENDING_ID}`]);
    expect(textOf(row)).toContain(String(90_000_000 + PENDING_ID));
    expect(textOf(row)).toMatch(/12-20 10:02/);
  });

  it.each([
    ["신청", PENDING_ID, /신청|대기/], ["이용 중", APPROVED_ID, /이용 중/], ["거절", REJECTED_ID, /거절/], ["정지", SUSPENDED_ID, /정지/],
  ])("상태가 글로 보인다: %s", async (_label, id, words) => {
    expect(rowContextText(accountRow(await render(), id))).toMatch(words);
  });

  const BUTTONS: [string, number, Operation[]][] = [
    ["대기 — 승인 · 거절 · 삭제", PENDING_ID, ["approve", "reject", "delete"]],
    ["거절 — 승인 · 삭제", REJECTED_ID, ["approve", "delete"]],
    ["정지 — 풀기 · 삭제", SUSPENDED_ID, ["approve", "delete"]],
    ["이용 중 — 정지", APPROVED_ID, ["suspend"]],
  ];
  it.each(BUTTONS)("되는 바꿈의 단추만 있다: %s", async (_label, id, operations) => {
    const html = await render();
    for (const operation of operations) submissionFor(html, id, operation);
    const others = accountSubmissions(html, id).length - operations.length;
    // 이용 중인 사람의 삭제 단추는 있어도 없어도 된다
    expect(others).toBeLessThanOrEqual(id === APPROVED_ID ? 1 : 0);
  });

  it("승인과 삭제의 단추는 목록에서 비밀번호를 묻지 않는다 — 스크립트 없는 폼이고 확인 화면이 따로 있다", async () => {
    const page = parseHtml(await render());
    expect(findAll(page, (element) => element.attributes.type === "password")).toEqual([]);
    expect(byTag(page, "script")).toEqual([]);
  });

  it("설정으로 허용된 계정은 '설정으로 허용'이고 단추가 없다", async () => {
    const html = await render();
    const row = accountRow(html, CONFIGURED_ID);
    expect(textOf(row)).toContain("설정으로 허용");
    expect(byTag(row, "button", "form", "input")).toEqual([]);
    expect(accountSubmissions(html, CONFIGURED_ID)).toEqual([]);
    expect(textOf(accountRow(html, PENDING_ID))).not.toContain("설정으로 허용");
  });

  it.each([["대기", PENDING_ID], ["거절", REJECTED_ID]])("%s 인 사람의 마지막 로그인은 보이지 않는다(신청 시각일 뿐이다)", async (_label, id) => {
    backend.account(id)!.last_login_at = "2025-03-17T05:06:07Z";
    const row = accountRow(await render(), id);
    expect(textOf(row)).not.toMatch(/2025|03-17|3월 17일|14:06|05:06/);
    expect(textOf(row)).not.toContain("마지막 로그인");
  });

  it("먼저 신청한 사람이 앞이고, 대기인 사람이 나머지보다 앞이다", async () => {
    const text = mainText(await render());
    const positions = [PENDING_ID, PENDING_LATER_ID, APPROVED_ID].map((id) => text.indexOf(String(90_000_000 + id)));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });
});

describe("GitHub 이름 — 이스케이프와 링크의 조건", () => {
  it.each([["한 글자", "a"], ["붙임표", "octo-cat-9"], ["39자", "a".repeat(39)]])("꼴이 맞으면 프로필로 잇는다: %s", async (_label, login) => {
    backend.accounts = [backendAccount({ id: PENDING_ID, github_login: login })];
    expect(byTag(accountRow(await render(), PENDING_ID), "a").map((link) => link.attributes.href)).toEqual([`https://github.com/${login}`]);
  });

  it.each([
    ["40자", "a".repeat(40)], ["밑줄", "octo_cat"], ["빗금", "octocat/../../settings"], ["점", ".."], ["물음표", "octocat?tab=x"], ["공백", "octo cat"], ["한글", "준형"],
    ["끝의 줄바꿈", "octocat\n"], ["스크립트 주소", "javascript:alert(1)"], ["태그", "<script>alert(1)</script>"],
    ["속성에서 빠져나오기", "\"><img src=x onerror=alert(1)>"],
  ])("꼴이 틀리면 글로만 보이고 링크가 없다: %s", async (_label, login) => {
    backend.accounts = [backendAccount({ id: PENDING_ID, github_login: login })];
    const html = await render();
    const row = accountRow(html, PENDING_ID);
    expect(byTag(row, "a", "img", "script")).toEqual([]);
    expect(textOf(row)).toContain(login.trim());
    expect(html).not.toMatch(/<img|<script/);
  });

  it("이름을 모르면(null) 링크도 'null' 이라는 글도 없고 번호는 있다", async () => {
    backend.accounts = [backendAccount({ id: PENDING_ID, github_login: null })];
    const row = accountRow(await render(), PENDING_ID);
    expect(byTag(row, "a")).toEqual([]);
    expect(textOf(row)).not.toMatch(/null|undefined/);
  });
});

describe("대기 수와 상한", () => {
  it("backend 가 준 대기 수와 상한을 보인다(줄을 세지 않는다)", async () => {
    backend.listAnswer = () => jsonBody({ success: true, data: { ...backend.list(), pending_count: 38, pending_limit: 456 } });
    const text = mainText(await render());
    expect(text).toMatch(/(^|\D)38(\D|$)/);
    expect(text).toMatch(/(^|\D)456(\D|$)/);
    expect(text).not.toContain("신청을 받지 않는 중");
  });

  it("상한이 0 이면 '신청을 받지 않는 중'이고, 이미 있는 신청은 그대로 보인다", async () => {
    backend.pendingLimit = 0;
    const html = await render();
    expect(mainText(html)).toContain("신청을 받지 않는 중");
    submissionFor(html, PENDING_ID, "approve");
  });
});

describe("빈 목록 · 잘린 목록 · 읽지 못함은 서로 다르게 보인다", () => {
  it("아무도 없으면 없다고 말한다 — 오류로 보이지 않고 폼이 없다", async () => {
    backend.accounts = [];
    const html = await render();
    expect(mainText(html)).toMatch(/없습니다|없음/);
    expect(mainText(html)).not.toContain("설정 없음");
    expect(alerts(html)).toEqual([]);
    expect(submissionsOf(html)).toEqual([]);
  });

  it("잘렸으면(truncated) 다 보이지 않는다고 말한다", async () => {
    const whole = mainText(await render());
    backend.truncated = true;
    const cut = mainText(await render());
    expect(cut).not.toBe(whole);
    expect(cut).toMatch(/1,?000|일부|더 있|넘/);
  });

  it.each([
    ["401(비밀값이 틀림)", () => backendRefusal(401, "unauthorized")],
    ["503", () => backendRefusal(503, "storage_unavailable")],
    ["500(HTML)", () => textResponse("<html>raw-upstream-text-marker-zz9</html>", 500, "text/html")],
    ["닿지 못함", () => Promise.reject(leakyNetworkError())],
    ["도중에 끊김", () => Promise.reject(undiciFetchFailure("UND_ERR_SOCKET"))],
    ["본문을 읽다 끊김", () => bodyCutResponse(200)],
    ["깨진 JSON", () => textResponse("{\"success\":true,\"data\":{\"accounts\":[")],
    ["봉투의 success 가 거짓", () => jsonBody({ success: false, data: { accounts: [] } })],
    ["accounts 가 목록이 아님", () => jsonBody({ success: true, data: { accounts: {}, pending_count: 0, pending_limit: 0, login_available: true, truncated: false } })],
    ["다른 곳으로 보냄(302)", () => new Response(null, { status: 302, headers: { location: "http://elsewhere.example.test/" } })],
  ])("읽지 못하면 알리고, 신청이 없는 것처럼 보이지 않는다: %s", async (_label, answer) => {
    backend.accounts = [];
    const empty = mainText(await render());
    backend.listAnswer = answer;
    const html = await render();
    expect(alerts(html).join(" ")).not.toBe("");
    expect(mainText(html)).not.toBe(empty);
    expect(htmlText(html)).not.toContain("신청을 받지 않는 중");
    expect(submissionsOf(html)).toEqual([]);
  });
});
