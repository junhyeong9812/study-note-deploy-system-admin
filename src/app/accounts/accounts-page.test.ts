/** 가입 신청 화면(/accounts) — 실제 렌더(서버 컴포넌트 → HTML). 진입 함수와 전역 fetch(가짜 backend)를 거쳐 본다. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import AccountsPage from "@/app/accounts/page";
import { GET } from "@/app/api/accounts/route";
import {
  APPROVED, CONFIGURED, FAKE_ACCOUNT_ADMIN_SECRET, PENDING, REJECTED, SUSPENDED, accountRow, createFakeAccountBackend, turnLoginOff,
  type FakeAccountBackend,
} from "@/features/accounts/lib/accounts-test-fakes";
import { ADMIN_SCREENS } from "@/features/admin-shell/ui/admin-screens";
import { SESSION_COOKIE_NAME, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { FAKE_BACKEND_URL, expectNoForbiddenText, jsonBody, leakyErrorBody, leakyNetworkError, textResponse } from "@/shared/lib/upstream-test-fakes";

let backend: FakeAccountBackend;
const consoleLines: string[] = [];

beforeEach(() => {
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000));
  consoleLines.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("BACKEND_URL", FAKE_BACKEND_URL);
  vi.stubEnv("ACCOUNT_ADMIN_SECRET", FAKE_ACCOUNT_ADMIN_SECRET);
  vi.stubEnv("LOG_REDIS_URL", "");
  backend = createFakeAccountBackend();
  vi.stubGlobal("fetch", backend.fetch);
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function render(): Promise<string> {
  const element = await AccountsPage();
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

/** 그 상태의 묶음 */
function section(html: string, status: string): string {
  return new RegExp(`<section[^>]*accounts-${status}-title[\\s\\S]*?</section>`).exec(html)?.[0] ?? "";
}

/** 그 계정의 단추(action 값)들 — 폼이 없으면 null */
function buttonsOf(html: string, accountId: number): string[] | null {
  const form = [...html.matchAll(/<form[\s\S]*?<\/form>/g)].map((match) => match[0]).find((each) => each.includes(`name="account_id" value="${accountId}"`));
  return form === undefined ? null : [...form.matchAll(/<button[^>]*>/g)].map(([tag]) => (tag.includes('name="action"') ? /value="([a-z]+)"/.exec(tag)?.[1] ?? "" : ""));
}

describe("목록", () => {
  it("메뉴에 들고 지금 화면으로 표시된다", async () => {
    expect(ADMIN_SCREENS.find((screen) => screen.key === "accounts")).toMatchObject({ title: "가입 신청", path: "/accounts" });
    expect(await render()).toMatch(/<a[^>]*href="\/accounts"[^>]*aria-current="page"[^>]*>가입 신청<\/a>/);
  });

  it("상태마다 할 수 있는 일의 단추만 · 설정으로 허용한 계정은 이용 중에 단추 없이", async () => {
    const html = await render();
    expect(buttonsOf(html, PENDING)).toEqual(["approve", "reject", "delete"]);
    expect(buttonsOf(html, APPROVED)).toEqual(["suspend", "delete"]);
    expect(buttonsOf(html, REJECTED)).toEqual(["approve", "delete"]);
    expect(buttonsOf(html, SUSPENDED)).toEqual(["resume", "delete"]);
    expect(buttonsOf(html, CONFIGURED)).toBeNull();
    expect(section(html, "pending")).not.toContain("octo-owner");
    expect(section(html, "approved")).toContain("octo-owner");
    expect(section(html, "approved")).toContain("설정으로 허용");
  });

  it("이름(프로필 링크) · 번호 · 신청 시각(한국 시각) · 대기 수와 상한 · 마지막 로그인은 이용 중에만", async () => {
    const html = await render();
    const pending = section(html, "pending");
    expect(pending).toContain('<a href="https://github.com/octo-pending" rel="noreferrer">octo-pending</a>');
    expect(pending).toContain("900011");
    expect(pending).toContain("2026-12-25 10:00:00");
    expect(pending).not.toContain("마지막 로그인");
    expect(section(html, "approved")).toContain("마지막 로그인 2026-12-25 12:00:00");
    expect(html).toContain("대기 1명 · 상한 50명");
    expect(html).toContain("신청을 받는 중");
  });

  it.each(["approved", "suspended"])("%s 인데 마지막 로그인이 신청 시각과 같으면 '아직 로그인하지 않음'", async (status) => {
    backend.rows = [accountRow({ status })];
    const html = await render();
    expect(html).toContain("아직 로그인하지 않음");
    expect(html).not.toContain("마지막 로그인");
  });

  it.each(["pending", "rejected"])("%s 는 로그인에 대해 말하지 않는다", async (status) => {
    backend.rows = [accountRow({ status })];
    expect(await render()).not.toMatch(/마지막 로그인|아직 로그인하지 않음/);
  });

  it.each(["pending", "approved", "rejected", "suspended"])("설정으로 허용한 계정(%s)은 신청 시각과 같아도 마지막 로그인을 보인다 · 막는 법은 승인된 때만 '뺀 뒤 정지'", async (status) => {
    backend.rows = [accountRow({ status, allowed_by_configuration: true })];
    const html = await render();
    expect(html).toContain("마지막 로그인 2026-12-25 10:00:00");
    expect(html).not.toContain("아직 로그인하지 않음");
    expect(html.includes("허용 목록에서 뺀 뒤 이 화면에서 정지합니다")).toBe(status === "approved");
    expect(html.includes("허용 목록에서 뺍니다")).toBe(status !== "approved");
  });

  it("스크립트 · 비밀번호 칸 · 비밀값 · backend 의 주소가 없다", async () => {
    const html = await render();
    expect(html).not.toContain("type=\"password\"");
    expectNoForbiddenText(html, [FAKE_ACCOUNT_ADMIN_SECRET, "backend.example.test", "<script"]);
  });

  it.each([
    ["상한 0", { pending_limit: 0 }, "<strong>신청을 받지 않는 중</strong>"],
    ["가득 참", { pending_count: 50 }, "대기가 가득 차"],
    ["잘린 목록", { truncated: true }, "일부만 보입니다"],
  ])("%s → %s", async (_label, overrides, text) => {
    Object.assign(backend.list, overrides);
    const html = await render();
    expect(html).toContain(text);
    expect(buttonsOf(html, PENDING), "목록과 단추는 그대로").toEqual(["approve", "reject", "delete"]);
    if (!("truncated" in overrides)) expect(html).not.toContain("신청을 받는 중");
  });

  it("로그인이 꺼짐 → 실제 상태의 묶음에 그대로 · '설정으로 허용' 없음 · 단추 없음 · 바꿀 수 없다고 말한다", async () => {
    turnLoginOff(backend);
    const html = await render();
    for (const [status, login] of [["pending", "octo-pending"], ["approved", "octo-approved"], ["rejected", "octo-rejected"], ["suspended", "octo-suspended"], ["pending", "octo-owner"]]) {
      expect(section(html, status), login).toContain(login);
    }
    expect(section(html, "approved")).not.toMatch(/octo-(pending|rejected|suspended|owner)/);
    expect(html).not.toMatch(/설정으로 허용|허용 목록에서/);
    expect(html).not.toMatch(/<form[^>]*accounts|name="action"|비밀번호를 다시 확인합니다/);
    expect(html).toContain("로그인이 꺼져 있습니다");
    expect(html).toContain("로그인 설정을 고칠 때까지 승인 · 거절 · 정지 · 삭제를 할 수 없습니다");
    expect(html).not.toContain("신청을 받는 중");
  });

  it("로그인이 꺼짐 — 허용 표시가 거짓인 계정에도 단추가 없다", async () => {
    backend.list.login_available = false;
    const html = await render();
    for (const accountId of [PENDING, APPROVED, REJECTED, SUSPENDED, CONFIGURED]) expect(buttonsOf(html, accountId)).toBeNull();
  });

  it.each([["pending", null], ["rejected", null], ["approved", "아직 로그인하지 않음"], ["suspended", "아직 로그인하지 않음"]])("로그인이 꺼짐 · %s 의 마지막 로그인은 실제 상태의 규칙", async (status, text) => {
    backend.rows = [accountRow({ status })];
    turnLoginOff(backend);
    const html = await render();
    expect(html).not.toContain("마지막 로그인");
    expect(html.includes("아직 로그인하지 않음")).toBe(text !== null);
  });

  it("빈 목록 → '아직 신청이 없습니다'", async () => {
    backend.rows = [];
    expect(await render()).toContain("아직 신청이 없습니다.");
  });
});

describe("GitHub 이름은 바깥에서 온 글", () => {
  it.each([
    ["<img src=x onerror=alert(1)>", "&lt;img src=x onerror=alert(1)&gt;"],
    ["a/../evil", "a/../evil"], ["under_score", "under_score"], ["a".repeat(40), "a".repeat(40)], ["good\n", "good\uFFFD"], ["abc\u202Egnp", "abc\uFFFDgnp"],
  ])("%j → 이스케이프하고 링크를 만들지 않는다", async (login, shown) => {
    backend.rows = [accountRow({ github_login: login })];
    const html = await render();
    expect(html).toContain(`<bdi>${shown}</bdi>`);
    expect(html).not.toContain("https://github.com/");
  });

  it("39자까지는 링크 · 이름이 없으면 '(이름 없음)'", async () => {
    backend.rows = [accountRow({ github_login: "a".repeat(39) }), accountRow({ id: 2, github_login: null })];
    const html = await render();
    expect(html).toContain(`href="https://github.com/${"a".repeat(39)}"`);
    expect(html).toContain("(이름 없음)");
  });
});

describe("읽지 못함", () => {
  it("비밀값이 없으면 '설정 없음' · backend 를 부르지 않는다", async () => {
    vi.stubEnv("ACCOUNT_ADMIN_SECRET", "");
    const html = await render();
    expect(html).toContain("설정 없음");
    expect(html).not.toContain("<section");
    expect(backend.calls).toHaveLength(0);
  });

  it.each([
    ["닿지 않음", () => { throw leakyNetworkError(); }, "닿지 않음"],
    ["비밀값 거절", () => textResponse(leakyErrorBody(), 401), "backend 와 비밀값이 맞지 않습니다"],
    ["DB 오류", () => jsonBody({ success: false, error: { code: "storage_unavailable" } }, 503), "서버 일시 장애"],
  ])("%s → 고정 사유만 · 빈 목록으로 보이지 않는다 · 로그 1줄", async (_label, respond, text) => {
    backend.respond = respond;
    const html = await render();
    expect(html).toContain(`지금 읽지 못했습니다 — ${text}`);
    expect(html).not.toContain("아직 신청이 없습니다");
    expectNoForbiddenText(html);
    expect(consoleLines.filter((line) => line.includes("screen:accounts"))).toHaveLength(1);
    expectNoForbiddenText(consoleLines.join("\n"), [FAKE_ACCOUNT_ADMIN_SECRET, "backend.example.test"]);
  });
});

describe("세션", () => {
  it("화면은 /login 으로 · 데이터 경로는 401 · backend 를 부르지 않는다", async () => {
    cookieJar.clear();
    await expect(render()).rejects.toThrow("redirect:/login");
    expect((await GET(new Request(`${FAKE_ORIGIN}/api/accounts`))).status).toBe(401);
    expect(backend.calls).toHaveLength(0);
  });

  it("GET /api/accounts — 같은 데이터 · no-store · 비밀값 없음", async () => {
    const response = await GET(new Request(`${FAKE_ORIGIN}/api/accounts`));
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ success: true, data: { ok: true, value: { pendingCount: 1 } } });
    expect(text).not.toContain(FAKE_ACCOUNT_ADMIN_SECRET);
  });
});
