/** "알림 설정" 화면(/alert-settings) — 실제 렌더(서버 컴포넌트 → HTML) · 화면 데이터 GET /api/alert-settings. 명세 ⑦ "A2 의 계약" — 화면 절.
 * 진입 함수와 전역 fetch(가짜 알림 서버 — 설정 두 경로)를 거쳐 본다.
 * - 보이는 것: 감시 대상(이름 · 가린 주소 · 정상의 기준) · 채널 셋(종류 · 설정됨/안 됨 · 순서) · 규칙(연속 실패 수 · 다시 알림 간격 · 묶는 시간 · 바퀴 간격 ·
 *   요약 시각과 시간대) · 이 자리가 감시를 맡고 있는가 · "시험 발송" 단추(스크립트 없는 POST 폼). 메뉴의 "알림 설정".
 * - 알림 서버가 준 글은 HTML 로 무력화 · 모르는 칸은 무시 · 아는 칸이 빠지거나 꼴이 다르면 그 칸만 "알 수 없음".
 * - 볼 수 없을 때 화면은 뜨고 까닭을 한 줄로(비밀값이 어드민에 없음이면 알림 서버를 부르지 않는다 · 401 · 닿지 않음 / 기한 넘김 · 그 밖) — 주소 · 비밀값은 문구에 없다.
 * - 로그인 필요(세션이 없으면 알림 서버를 부르지 않는다). 읽기의 기한은 다른 호출과 같은 5초. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cookieValue: undefined as string | undefined }));

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/temporary-restriction-status", () => ({ isTemporaryRestrictionActive: () => false }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.cookieValue !== undefined && name === "admin_session" ? { name, value: state.cookieValue } : undefined),
    has: () => state.cookieValue !== undefined,
    getAll: () => [],
  }),
  headers: async () => new Headers({ "x-request-id": "alert_settings_page_trace_03" }),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import { ADMIN_SCREENS } from "@/features/admin-shell/ui/admin-screens";
import { issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import {
  ALERT_SETTINGS_FORBIDDEN_IN_RESULTS, ALERT_SETTINGS_HEADER, FAKE_ALERT_SETTINGS_SECRET, alertSettingsData, createFakeAlertSettingsServer,
  type FakeAlertSettingsServer,
} from "@/features/alert-settings/lib/alert-settings-test-fakes";
import { UPSTREAM_FAILURE_MESSAGES } from "@/shared/lib/upstream-result";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, expectNoForbiddenText, jsonBody, leakyErrorBody, leakyNetworkError, textResponse,
} from "@/shared/lib/upstream-test-fakes";

let alert: FakeAlertSettingsServer;
const otherCalls: string[] = [];
const consoleLines: string[] = [];

async function render(): Promise<string> {
  const page = (await import("@/app/alert-settings/page")) as { default: () => Promise<unknown> };
  const element = await page.default();
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

async function screenData(): Promise<Response> {
  const route = (await import("@/app/api/alert-settings/route")) as { GET: (request: Request) => Promise<Response> };
  return route.GET(new Request(new URL("/api/alert-settings", FAKE_ORIGIN)));
}

function textOf(fragment: string): string {
  return fragment.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

type SectionKey = "monitors" | "channels" | "rules" | "test-send";

/** 한 칸(section) — aria-labelledby="alert-settings-<칸>-title" 의 section 안(제목 h2 의 id 가 그 이름). */
function section(html: string, key: SectionKey): string {
  const match = new RegExp(`<section[^>]*aria-labelledby="alert-settings-${key}-title"[^>]*>([\\s\\S]*?)</section>`).exec(html);
  expect(match, `${key} 칸이 없다`).not.toBeNull();
  expect(match![1], `${key} 칸의 제목`).toMatch(new RegExp(`<h2[^>]*id="alert-settings-${key}-title"`));
  return match![1];
}

/** 표의 줄 — 줄 머리(th scope=row)의 글 → 그 줄의 td 글들. */
function rowsOf(fragment: string): Record<string, string[]> {
  const rows: Record<string, string[]> = {};
  for (const [, row] of fragment.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const head = /<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>/.exec(row);
    if (head === null) continue;
    rows[textOf(head[1]).trim()] = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => textOf(cell[1]).trim());
  }
  return rows;
}

function forms(fragment: string): { action: string; method: string; button: string; inputs: string[] }[] {
  return [...fragment.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, attributes, body]) => ({
    action: /action="([^"]*)"/.exec(attributes)?.[1] ?? "",
    method: (/method="([^"]*)"/.exec(attributes)?.[1] ?? "").toLowerCase(),
    button: textOf(/<button[^>]*type="submit"[^>]*>([\s\S]*?)<\/button>/.exec(body)?.[1] ?? "").trim(),
    inputs: [...body.matchAll(/<input[^>]*>/g)].map((match) => match[0]),
  }));
}

/** role="alert" 인 요소의 글. */
function alerts(fragment: string): string[] {
  return [...fragment.matchAll(/<(p|div)[^>]*role="alert"[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => textOf(match[2]).trim());
}

const RULE_ROWS = ["연속 실패 수", "다시 알림 간격", "묶는 시간", "바퀴 간격", "요약 시각", "이 자리가 감시를 맡음"] as const;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("LOG_REDIS_URL", "");
  vi.stubEnv("ALERT_URL", FAKE_ALERT_URL);
  vi.stubEnv("ALERT_SECRET", FAKE_ALERT_SECRET);
  vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
  state.cookieValue = issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000);
  alert = createFakeAlertSettingsServer();
  otherCalls.length = 0;
  consoleLines.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin === new URL(FAKE_ALERT_URL).origin) return alert.fetch(String(input), init);
    otherCalls.push(`${url.origin}${url.pathname}`);
    throw new Error(`unexpected upstream ${url.hostname}`);
  }));
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

describe("화면 — 제목 · 메뉴 · 네 칸", () => {
  it("화면 목록과 메뉴에 든다 — key alert-settings · '알림 설정' · /alert-settings · 지금 화면 표시", async () => {
    expect(ADMIN_SCREENS.find((screen) => (screen.key as string) === "alert-settings")).toMatchObject({ title: "알림 설정", path: "/alert-settings" });
    const html = await render();
    expect(html).toContain(">알림 설정</h1>");
    expect(html).toMatch(/<a[^>]*href="\/alert-settings"[^>]*aria-current="page"[^>]*>알림 설정<\/a>/);
    for (const key of ["monitors", "channels", "rules", "test-send"] as const) section(html, key);
  });

  it("감시 대상 — 이름(줄 머리) · 가린 주소 · 정상의 기준", async () => {
    const rows = rowsOf(section(await render(), "monitors"));
    expect(Object.keys(rows)).toEqual(["backend", "backend-deps"]);
    expect(rows.backend.join(" ")).toContain("${MONITOR_BACKEND_URL}/actuator/health");
    expect(rows.backend.join(" ")).toContain("status");
    expect(rows["backend-deps"].join(" ")).toContain("${MONITOR_BACKEND_URL}/api/health/dependencies");
    expect(rows["backend-deps"].join(" ")).toContain("components");
  });

  it("채널 셋 — 종류(줄 머리 · 알림 서버의 차례) · 설정됨 / 설정 안 됨 · 순서(설정 안 됨이면 —)", async () => {
    const rows = rowsOf(section(await render(), "channels"));
    expect(Object.keys(rows)).toEqual(["discord", "slack", "mail"]);
    expect(rows.discord[0]).toContain("설정됨");
    expect(rows.discord[1]).toContain("1");
    expect(rows.slack[0]).toContain("설정됨");
    expect(rows.slack[1]).toContain("2");
    expect(rows.mail[0]).toContain("안 됨");
    expect(rows.mail[0]).not.toContain("설정됨");
    expect(rows.mail[1]).toBe("—");
  });

  it("규칙 — 연속 실패 수 · 다시 알림 간격 · 묶는 시간 · 바퀴 간격(초) · 요약 시각과 시간대 · 이 자리가 감시를 맡음", async () => {
    const rows = rowsOf(section(await render(), "rules"));
    for (const title of RULE_ROWS) expect(rows, `${title} 줄`).toHaveProperty([title]);
    expect(rows["연속 실패 수"].join(" ")).toContain("3");
    expect(rows["다시 알림 간격"].join(" ")).toContain("3600초");
    expect(rows["묶는 시간"].join(" ")).toContain("600초");
    expect(rows["바퀴 간격"].join(" ")).toContain("30초");
    expect(rows["요약 시각"].join(" ")).toContain("0 0 9 * * *");
    expect(rows["요약 시각"].join(" ")).toContain("Asia/Seoul");
    expect(rows["이 자리가 감시를 맡음"].join(" ")).toBe("예");
    for (const title of RULE_ROWS) expect(rows[title].join(" "), title).not.toContain("알 수 없음");
  });

  it("이 자리가 감시를 맡지 않으면 '아니오'", async () => {
    alert.settingsData = alertSettingsData({ active: false });
    expect(rowsOf(section(await render(), "rules"))["이 자리가 감시를 맡음"].join(" ")).toBe("아니오");
  });

  it("'시험 발송' 단추 — 스크립트 없는 POST 폼 → /api/alert-settings/test-send · 숨은 칸 · 비밀번호 칸 없음(확인 값 · 비밀번호를 묻지 않는다)", async () => {
    const html = await render();
    expect(forms(section(html, "test-send"))).toEqual([{ action: "/api/alert-settings/test-send", method: "post", button: "시험 발송", inputs: [] }]);
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/type="password"/);
  });

  it("알림 서버를 한 번 부른다 — GET /settings · X-Alert-Settings-Secret 만(X-Alert-Secret 없음) · 호출자 · 그 요청의 요청 ID · 기한 5초", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    await render();
    expect(alert.requests.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /settings"]);
    const [call] = alert.requests;
    expect(call.headers.get(ALERT_SETTINGS_HEADER)).toBe(FAKE_ALERT_SETTINGS_SECRET);
    expect(call.headers.get("x-alert-secret")).toBeNull();
    expect(call.headers.get("x-caller-service")).toBe("admin");
    expect(call.headers.get("x-request-id")).toBe("alert_settings_page_trace_03");
    expect(timeoutSpy.mock.calls.map((each) => each[0])).toEqual([5_000]);
    expect(otherCalls).toEqual([]);
  });

  it("화면 · 로그에 비밀값 · 알림 서버의 주소가 없다", async () => {
    const html = await render();
    expectNoForbiddenText(html, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    expectNoForbiddenText(consoleLines.join("\n"), ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  });
});

describe("알림 서버가 준 글 — HTML 로 무력화 · 모르는 칸은 무시 · 아는 칸만 '알 수 없음'", () => {
  it("이름 · 주소 · 기준 · 채널 종류 · 요약 시각에 <script> 류가 와도 글로 그린다(태그가 되지 않는다)", async () => {
    alert.settingsData = alertSettingsData({
      monitors: [{ name: "<script>alert('name')</script>", expect: "<b>status</b>", address: "${MONITOR_X_URL}/\"><img src=x onerror=alert(1)>" }],
      channels: [{ kind: "<script>alert('kind')</script>", configured: true, order: 1 }],
      rules: { ...(alertSettingsData().rules as object), summary_cron: "<script>alert('cron')</script>", summary_zone: "<i>Asia/Seoul</i>" },
    });
    const html = await render();
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>status</b>");
    expect(html).not.toContain("<i>Asia/Seoul</i>");
    const text = textOf(html);
    for (const shown of ["<script>alert('name')</script>", "${MONITOR_X_URL}/\"><img src=x onerror=alert(1)>", "<b>status</b>", "<script>alert('kind')</script>", "<script>alert('cron')</script>"]) {
      expect(text).toContain(shown);
    }
  });

  it("응답에 모르는 칸이 있어도 그대로 그린다(모르는 칸은 화면에 없다)", async () => {
    alert.settingsData = { ...alertSettingsData(), revision: 4, emergency: true, brand_new_field: "unknown-field-marker-u19" };
    const html = await render();
    expect(Object.keys(rowsOf(section(html, "monitors")))).toEqual(["backend", "backend-deps"]);
    expect(rowsOf(section(html, "rules"))["연속 실패 수"].join(" ")).toContain("3");
    expect(html).not.toContain("unknown-field-marker-u19");
    expect(alerts(html)).toEqual([]);
  });

  it("규칙의 한 칸이 빠지면(remind_every_seconds) 그 줄만 '알 수 없음' · 다른 줄은 그대로", async () => {
    const rules = { ...(alertSettingsData().rules as Record<string, unknown>) };
    delete rules.remind_every_seconds;
    alert.settingsData = alertSettingsData({ rules });
    const rows = rowsOf(section(await render(), "rules"));
    expect(rows["다시 알림 간격"].join(" ")).toContain("알 수 없음");
    expect(rows["연속 실패 수"].join(" ")).toContain("3");
    expect(rows["묶는 시간"].join(" ")).toContain("600초");
    expect(rows["바퀴 간격"].join(" ")).toContain("30초");
  });

  it("규칙의 한 칸이 꼴이 다르면(failure_threshold: \"셋\") 그 줄만 '알 수 없음'", async () => {
    alert.settingsData = alertSettingsData({ rules: { ...(alertSettingsData().rules as object), failure_threshold: "셋" } });
    const rows = rowsOf(section(await render(), "rules"));
    expect(rows["연속 실패 수"].join(" ")).toContain("알 수 없음");
    expect(rows["연속 실패 수"].join(" ")).not.toContain("셋");
    expect(rows["다시 알림 간격"].join(" ")).toContain("3600초");
  });

  it("바퀴 간격이 null(알림 서버가 읽지 못함)이면 그 줄만 '알 수 없음'", async () => {
    alert.settingsData = alertSettingsData({ rules: { ...(alertSettingsData().rules as object), round_interval_seconds: null } });
    const rows = rowsOf(section(await render(), "rules"));
    expect(rows["바퀴 간격"].join(" ")).toContain("알 수 없음");
    expect(rows["묶는 시간"].join(" ")).toContain("600초");
  });

  it("이 자리가 감시를 맡는가가 꼴이 다르면 그 줄만 '알 수 없음'", async () => {
    alert.settingsData = alertSettingsData({ active: "yes" });
    const rows = rowsOf(section(await render(), "rules"));
    expect(rows["이 자리가 감시를 맡음"].join(" ")).toContain("알 수 없음");
    expect(rows["연속 실패 수"].join(" ")).toContain("3");
  });

  it("감시 대상이 목록이 아니면 감시 대상 칸만 '알 수 없음' · 채널 · 규칙은 그대로", async () => {
    alert.settingsData = alertSettingsData({ monitors: { backend: "x" } });
    const html = await render();
    expect(textOf(section(html, "monitors"))).toContain("알 수 없음");
    expect(Object.keys(rowsOf(section(html, "channels")))).toEqual(["discord", "slack", "mail"]);
    expect(rowsOf(section(html, "rules"))["연속 실패 수"].join(" ")).toContain("3");
  });

  it("감시 대상 한 줄의 주소가 빠지면 그 칸만 '알 수 없음'", async () => {
    alert.settingsData = alertSettingsData({ monitors: [{ name: "backend", expect: "status" }, { name: "front", expect: "status", address: "${MONITOR_FRONT_URL}/" }] });
    const rows = rowsOf(section(await render(), "monitors"));
    expect(rows.backend.join(" ")).toContain("알 수 없음");
    expect(rows.backend.join(" ")).toContain("status");
    expect(rows.front.join(" ")).toContain("${MONITOR_FRONT_URL}/");
    expect(rows.front.join(" ")).not.toContain("알 수 없음");
  });

  it("채널이 빠지면 채널 칸만 '알 수 없음' · 감시 대상은 그대로", async () => {
    const data = alertSettingsData();
    delete data.channels;
    alert.settingsData = data;
    const html = await render();
    expect(textOf(section(html, "channels"))).toContain("알 수 없음");
    expect(Object.keys(rowsOf(section(html, "monitors")))).toEqual(["backend", "backend-deps"]);
  });
});

describe("볼 수 없을 때 — 화면은 뜨고 까닭을 한 줄로(주소 · 비밀값은 문구에 없다)", () => {
  it("비밀값이 어드민에 없음(ALERT_SETTINGS_SECRET 이 비었다) → 알림 서버를 부르지 않는다 · 'ALERT_SETTINGS_SECRET' · ALERT_SECRET 으로 대신하지 않는다", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    const html = await render();
    expect(html).toContain(">알림 설정</h1>");
    expect(alert.requests).toHaveLength(0);
    const [reason] = alerts(html);
    expect(reason).toContain(`알림 설정을 읽지 못했습니다 — ${UPSTREAM_FAILURE_MESSAGES.not_configured}`);
    expect(reason).toContain("ALERT_SETTINGS_SECRET");
    expect(html).not.toContain(FAKE_ALERT_SECRET);
    expectNoForbiddenText(html, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  });

  it("비밀값이 공백뿐이어도 없는 것과 같다 — 부르지 않는다", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "   ");
    const html = await render();
    expect(alert.requests).toHaveLength(0);
    expect(alerts(html)[0]).toContain("ALERT_SETTINGS_SECRET");
  });

  // 기한 넘김은 여기서 fetch 가 TimeoutError 로 거부한 꼴만 본다 — 닿지 않음 · 닿지 않음(5초 초과) 둘 다 "닿지 않음"으로 시작한다(실제 5초 기한은 클라이언트 테스트가 본다)
  const failures: [string, () => Response | Promise<Response>, string][] = [
    ["알림 서버가 401(비밀값이 다름)", () => jsonBody({ success: false, error: { code: "unauthorized" } }, 401), UPSTREAM_FAILURE_MESSAGES.unauthorized],
    ["닿지 않음", () => Promise.reject(leakyNetworkError()), UPSTREAM_FAILURE_MESSAGES.unreachable],
    ["기한 넘김", () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")), UPSTREAM_FAILURE_MESSAGES.unreachable],
    ["그 밖 — 503", () => textResponse(leakyErrorBody(), 503), UPSTREAM_FAILURE_MESSAGES.unavailable],
    ["그 밖 — 500", () => textResponse(leakyErrorBody(), 500), UPSTREAM_FAILURE_MESSAGES.bad_status],
    ["그 밖 — 봉투가 아님", () => jsonBody({ monitors: [] }), UPSTREAM_FAILURE_MESSAGES.unparseable],
  ];
  for (const [label, respond, message] of failures) {
    it(`${label} → 화면은 뜨고 role=alert '알림 설정을 읽지 못했습니다 — ${message}' · 원문 · 주소 · 비밀값 없음`, async () => {
      alert.override["GET /settings"] = () => respond();
      const html = await render();
      expect(html).toContain(">알림 설정</h1>");
      const [shown] = alerts(html);
      expect(shown).toContain(`알림 설정을 읽지 못했습니다 — ${message}`);
      expectNoForbiddenText(html, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
      expectNoForbiddenText(consoleLines.join("\n"), ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    });
  }
});

describe("로그인 필요 · 화면 데이터(GET /api/alert-settings)", () => {
  it("세션이 없으면 로그인으로 · 알림 서버를 부르지 않는다", async () => {
    state.cookieValue = undefined;
    await expect(render()).rejects.toThrow("redirect:/login");
    expect(alert.requests).toHaveLength(0);
  });

  it("GET /api/alert-settings — 세션이 없으면 401 · 알림 서버를 부르지 않는다", async () => {
    state.cookieValue = undefined;
    const response = await screenData();
    expect(response.status).toBe(401);
    expect(alert.requests).toHaveLength(0);
  });

  it("GET /api/alert-settings — 200 · no-store · {settings: 읽은 결과} · 비밀값 · 주소 없음", async () => {
    const response = await screenData();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control") ?? "").toContain("no-store");
    const text = await response.text();
    expectNoForbiddenText(text, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    const body = JSON.parse(text) as { success: boolean; data: { settings: { ok: boolean; value: { monitors: { name: string }[]; active: boolean } } } };
    expect(body.success).toBe(true);
    expect(body.data.settings.ok).toBe(true);
    expect(body.data.settings.value.monitors.map((monitor) => monitor.name)).toEqual(["backend", "backend-deps"]);
    expect(body.data.settings.value.active).toBe(true);
  });

  it("GET /api/alert-settings — 비밀값이 없으면 부르지 않고 settings 는 not_configured 의 실패", async () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    const body = await (await screenData()).json() as { data: { settings: { ok: boolean; reason: string } } };
    expect(body.data.settings).toMatchObject({ ok: false, reason: "not_configured" });
    expect(alert.requests).toHaveLength(0);
  });
});
