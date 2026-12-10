/** "알림 설정" 화면(/alert-settings)에 더해지는 편집 칸 — 실제 렌더(서버 컴포넌트 → HTML). 명세 ⑦ "A3 의 계약" — 화면 절.
 * 가짜 알림 서버(alert-monitor-test-fakes — 판 셋 · 도는 판 = 최신 = 3)를 전역 fetch 로 거쳐 본다.
 * - 감시 대상 칸: 도는 판의 목록 + "판 N" · 최신이 더 크면 "판 M … 곧 적용됩니다(다음 감시 바퀴)" · 비상이면 까닭 한 줄 · 줄마다 "고치기" · "빼기"(스크립트 없는 POST 폼).
 * - 더하기 칸(alert-settings-monitor-add): 이름 · 주소 설정(알림 서버가 준 address_variables 에서만 고르는 select — 자유 입력 없음) · 경로 · 정상의 기준(select).
 * - 판의 기록 칸(alert-settings-revisions): 최근 판(번호 · 시각 · 누가 · 대상 수 · 더함 · 뺌 · 고침 · 적용됨) · 줄마다 "이 판으로 되돌리기"(저장된 최신 판 · 읽을 수 없는 판에만 없다 — "최신 판" · "읽을 수 없음". 도는 판이 최신 판이 아니면 도는 판에도 있다).
 * - 판 기능을 못 쓰면(503 · 판이 없음) 편집 칸은 까닭 한 줄만 · 폼 없음 · A2 의 읽기 칸(감시 대상 · 채널 · 규칙 · 시험 발송)은 그대로.
 * - 알림 서버가 준 글은 무력화 · 화면 · 로그에 비밀값 · 주소 없음. 읽기만(쓰기 · 불러 보기 0) · 기한 5초.
 * 칸의 표식은 A2 와 같은 꼴: <section aria-labelledby="alert-settings-<칸>-title"> + <h2 id="alert-settings-<칸>-title">. */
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
  headers: async () => new Headers({ "x-request-id": "alert_settings_edit_trace_04" }),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import { issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { ALERT_SETTINGS_FORBIDDEN_IN_RESULTS, ALERT_SETTINGS_HEADER, FAKE_ALERT_SETTINGS_SECRET } from "@/features/alert-settings/lib/alert-settings-test-fakes";
import {
  BACKEND_DEPS_LINE, BACKEND_LINE, FAKE_ADDRESS_VARIABLES, FRONT_LINE, createFakeAlertMonitorServer, monitorLine, type FakeAlertMonitorServer,
} from "@/features/alert-settings/lib/alert-monitor-test-fakes";
import { FAKE_ALERT_SECRET, FAKE_ALERT_URL, expectNoForbiddenText, jsonBody } from "@/shared/lib/upstream-test-fakes";

let alert: FakeAlertMonitorServer;
const otherCalls: string[] = [];
const consoleLines: string[] = [];

async function render(): Promise<string> {
  const page = (await import("@/app/alert-settings/page")) as { default: () => Promise<unknown> };
  const element = await page.default();
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

function textOf(fragment: string): string {
  return fragment.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

type SectionKey = "monitors" | "channels" | "rules" | "test-send" | "monitor-add" | "revisions";

function section(html: string, key: SectionKey): string {
  const match = new RegExp(`<section[^>]*aria-labelledby="alert-settings-${key}-title"[^>]*>([\\s\\S]*?)</section>`).exec(html);
  expect(match, `${key} 칸이 없다`).not.toBeNull();
  expect(match![1], `${key} 칸의 제목`).toMatch(new RegExp(`<h2[^>]*id="alert-settings-${key}-title"`));
  return match![1];
}

/** 표의 줄 — 줄 머리(th scope=row)의 글 → 그 줄의 html(폼까지). */
function rowHtml(fragment: string): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const [, row] of fragment.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const head = /<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>/.exec(row);
    if (head === null) continue;
    rows[textOf(head[1]).trim()] = row;
  }
  return rows;
}

interface ParsedForm { action: string; method: string; button: string; hidden: Record<string, string>; inputs: string[]; selects: Record<string, string[]> }

function forms(fragment: string): ParsedForm[] {
  return [...fragment.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, attributes, body]) => {
    const inputs = [...body.matchAll(/<input[^>]*>/g)].map((match) => match[0]);
    const hidden: Record<string, string> = {};
    for (const input of inputs) {
      if (!/type="hidden"/.test(input)) continue;
      const name = /name="([^"]*)"/.exec(input)?.[1];
      if (name !== undefined) hidden[name] = /value="([^"]*)"/.exec(input)?.[1] ?? "";
    }
    const selects: Record<string, string[]> = {};
    for (const [, selectAttributes, options] of body.matchAll(/<select([^>]*)>([\s\S]*?)<\/select>/g)) {
      const name = /name="([^"]*)"/.exec(selectAttributes)?.[1] ?? "";
      selects[name] = [...options.matchAll(/<option[^>]*value="([^"]*)"/g)].map((option) => option[1]).filter((value) => value !== "");
    }
    return {
      action: /action="([^"]*)"/.exec(attributes)?.[1] ?? "",
      method: (/method="([^"]*)"/.exec(attributes)?.[1] ?? "").toLowerCase(),
      button: textOf(/<button[^>]*type="submit"[^>]*>([\s\S]*?)<\/button>/.exec(body)?.[1] ?? "").trim(),
      hidden,
      inputs,
      selects,
    };
  });
}

function inputNames(form: ParsedForm): string[] {
  return form.inputs.map((input) => /name="([^"]*)"/.exec(input)?.[1] ?? "").filter((name) => name !== "");
}

/** 편집 칸이 꺼진 꼴 — 감시 대상의 줄 · 더하기 · 판의 기록에 폼이 없다. */
function expectNoEditForms(html: string) {
  expect(forms(section(html, "monitors")), "감시 대상 칸의 폼").toEqual([]);
  expect(forms(section(html, "monitor-add")), "더하기 칸의 폼").toEqual([]);
  expect(html).not.toContain("/api/alert-settings/monitors/");
  expect(html).not.toContain("/api/alert-settings/revisions/restore");
}

const ADD_ACTION = "/api/alert-settings/monitors/add";
const EDIT_ACTION = "/api/alert-settings/monitors/edit";
const REMOVE_ACTION = "/api/alert-settings/monitors/remove";
const RESTORE_ACTION = "/api/alert-settings/revisions/restore";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", "https://admin.example.test");
  vi.stubEnv("LOG_REDIS_URL", "");
  vi.stubEnv("ALERT_URL", FAKE_ALERT_URL);
  vi.stubEnv("ALERT_SECRET", FAKE_ALERT_SECRET);
  vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
  state.cookieValue = issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000);
  alert = createFakeAlertMonitorServer();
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

describe("감시 대상 칸 — 도는 판 · 곧 적용 · 비상의 까닭", () => {
  it("도는 판의 목록(backend · backend-deps · front) · 머리에 '판 3' · 최신과 같으면 '곧 적용'이 없다", async () => {
    const monitors = section(await render(), "monitors");
    expect(Object.keys(rowHtml(monitors))).toEqual(["backend", "backend-deps", "front"]);
    expect(textOf(monitors)).toContain("판 3");
    expect(textOf(monitors)).not.toContain("곧 적용");
    expect(textOf(monitors)).not.toContain("비상");
  });

  it("저장된 최신(4)이 도는 판(3)보다 크면 '판 4' … '곧 적용됩니다' · '다음 감시 바퀴' — 목록은 도는 판 그대로", async () => {
    alert.addRevision([BACKEND_LINE, monitorLine("docs", "MONITOR_FRONT_URL", "/docs")]);
    const text = textOf(section(await render(), "monitors"));
    expect(text).toContain("판 3");
    expect(text).toMatch(/판 4[^.]*곧 적용됩니다/);
    expect(text).toContain("다음 감시 바퀴");
    expect(Object.keys(rowHtml(section(await render(), "monitors")))).toEqual(["backend", "backend-deps", "front"]);
  });

  const reasons: [string, string][] = [
    ["store_unavailable", "설정 저장소를 쓸 수 없어 감시 파일(monitors.yml)로 도는 중입니다"],
    ["revision_unresolvable", "최신 판을 이 자리에서 풀 수 없어 앞 판으로 도는 중입니다"],
    ["seed_unconvertible", "감시 파일을 판으로 옮길 수 없어 감시 파일로 도는 중입니다"],
  ];
  for (const [reason, words] of reasons) {
    it(`비상(${reason}) → '비상 설정으로 도는 중' · '${words}'`, async () => {
      alert.emergencyReason = reason;
      const text = textOf(section(await render(), "monitors"));
      expect(text).toContain("비상 설정으로 도는 중");
      expect(text).toContain(words);
    });
  }

  it("모르는 까닭은 무력화해 그대로 보인다(태그가 되지 않는다)", async () => {
    alert.emergencyReason = "<b>brand_new_reason</b>";
    const html = await render();
    expect(html).not.toContain("<b>brand_new_reason</b>");
    expect(textOf(section(html, "monitors"))).toContain("비상 설정으로 도는 중");
  });

  it("파일로 돌면(revision null) '판' 번호 대신 비상의 까닭", async () => {
    alert.runningRevision = null;
    alert.emergencyReason = "store_unavailable";
    const text = textOf(section(await render(), "monitors"));
    expect(text).toContain("비상 설정으로 도는 중");
    expect(text).not.toMatch(/판 null/);
  });
});

describe("감시 대상 칸 — 줄마다 '고치기' · '빼기'(스크립트 없는 POST 폼 · 비밀번호는 확인 화면에서)", () => {
  it("줄마다 고치기 폼: action /api/alert-settings/monitors/edit · 숨은 칸 target=<이름> · 주소 설정 select(address_variables 만) · 경로 · 기준 select · 이름 칸 · 자유 주소 칸 없음", async () => {
    const rows = rowHtml(section(await render(), "monitors"));
    for (const name of ["backend", "backend-deps", "front"]) {
      const edit = forms(rows[name]).find((form) => form.action === EDIT_ACTION);
      expect(edit, `${name} 의 고치기 폼`).toBeDefined();
      expect(edit!.method).toBe("post");
      expect(edit!.hidden).toEqual({ target: name });
      expect(edit!.selects.address_variable).toEqual([...FAKE_ADDRESS_VARIABLES]);
      expect(edit!.selects.expect).toEqual(["status", "components"]);
      // 고치기는 이름을 바꾸지 않는다(사용자가 정한 것 — 12-10 16:14) — 이름 칸이 없고 대상의 이름은 줄의 머리에 글로 보인다
      expect(inputNames(edit!).sort()).toEqual(["path", "target"]);
      expect(Object.keys(edit!.selects).sort()).toEqual(["address_variable", "expect"]);
      expect(edit!.inputs.some((input) => /type="password"/.test(input))).toBe(false);
      expect(edit!.button).toContain("고치기");
    }
  });

  it("줄마다 빼기 폼: action /api/alert-settings/monitors/remove · 숨은 칸 target=<이름> 하나 · 비밀번호 칸 없음(확인 화면에서 묻는다)", async () => {
    const rows = rowHtml(section(await render(), "monitors"));
    for (const name of ["backend", "backend-deps", "front"]) {
      const remove = forms(rows[name]).find((form) => form.action === REMOVE_ACTION);
      expect(remove, `${name} 의 빼기 폼`).toBeDefined();
      expect(remove!.method).toBe("post");
      expect(remove!.hidden).toEqual({ target: name });
      expect(inputNames(remove!)).toEqual(["target"]);
      expect(remove!.button).toContain("빼기");
    }
  });
});

describe("더하기 칸 — 이름 · 주소 설정 고르기 · 경로 · 정상의 기준", () => {
  it("POST /api/alert-settings/monitors/add · 칸 넷 · 주소 설정은 알림 서버가 준 이름에서만 고른다(자유 입력 칸 없음) · 숨은 칸 · 비밀번호 칸 없음", async () => {
    const add = section(await render(), "monitor-add");
    const [form, ...rest] = forms(add);
    expect(rest).toEqual([]);
    expect(form.action).toBe(ADD_ACTION);
    expect(form.method).toBe("post");
    expect(form.hidden).toEqual({});
    expect(form.selects.address_variable).toEqual([...FAKE_ADDRESS_VARIABLES]);
    expect(form.selects.expect).toEqual(["status", "components"]);
    expect(inputNames(form).sort()).toEqual(["name", "path"]);
    expect(form.inputs.some((input) => /type="password"/.test(input))).toBe(false);
    expect(form.inputs.some((input) => /name="(address|url|address_variable)"/.test(input))).toBe(false);
    expect(add).not.toMatch(/<textarea/i);
  });

  it("알림 서버가 준 이름이 바뀌면 고르기도 그 이름들 — 넷째 MONITOR_DOCS_URL", async () => {
    alert.addressVariables = [...FAKE_ADDRESS_VARIABLES, "MONITOR_DOCS_URL"];
    const [form] = forms(section(await render(), "monitor-add"));
    expect(form.selects.address_variable).toEqual(["MONITOR_BACKEND_URL", "MONITOR_DOCS_URL", "MONITOR_FRONT_URL", "MONITOR_LLM_URL"]);
  });

  it("새 서비스의 주소가 필요하면 서버의 설정에 먼저 더해야 한다는 안내", async () => {
    expect(textOf(section(await render(), "monitor-add"))).toContain("서버의 설정에 먼저");
  });
});

describe("판의 기록 칸 — 최근 판 · 누가 · 차이 · 적용됨 · 되돌리기", () => {
  it("줄(번호 내림차순 — 판 3 · 판 2 · 판 1) · 누가 · 대상 수 · 더함 · 뺌 · 고침 · 적용됨", async () => {
    const rows = rowHtml(section(await render(), "revisions"));
    expect(Object.keys(rows)).toEqual(["판 3", "판 2", "판 1"]);
    const second = textOf(rows["판 2"]);
    expect(second).toContain("admin·fake-admin-id-zq");
    expect(second).toContain("3");
    expect(second).toContain("front");   // 더함
    expect(second).toContain("llm");   // 뺌
    expect(second).toContain("적용됨");
    expect(textOf(rows["판 3"])).toContain("front");   // 고침
    expect(textOf(rows["판 1"])).toContain("seed");
  });

  it("적용 전인 판은 '적용됨'이 아니다", async () => {
    alert.addRevision([BACKEND_LINE, BACKEND_DEPS_LINE]);
    const rows = rowHtml(section(await render(), "revisions"));
    expect(textOf(rows["판 4"])).not.toContain("적용됨");
  });

  it("되돌리기 — 저장된 최신 판(3 — 도는 판이기도 하다)에는 없고 앞 판(2 · 1)에는 '이 판으로 되돌리기' 폼(action /api/alert-settings/revisions/restore · 숨은 칸 revision 하나 · 비밀번호 칸 없음)", async () => {
    const rows = rowHtml(section(await render(), "revisions"));
    expect(forms(rows["판 3"])).toEqual([]);
    for (const [title, id] of [["판 2", "2"], ["판 1", "1"]] as const) {
      const [form, ...rest] = forms(rows[title]);
      expect(rest).toEqual([]);
      expect(form.action).toBe(RESTORE_ACTION);
      expect(form.method).toBe("post");
      expect(form.hidden).toEqual({ revision: id });
      expect(inputNames(form)).toEqual(["revision"]);
      expect(form.button).toBe("이 판으로 되돌리기");
    }
  });

  it("읽을 수 없는 판 → '읽을 수 없음' · 되돌리기 없음 · 다른 줄은 그대로", async () => {
    alert.revisions[0].monitors = null;
    const rows = rowHtml(section(await render(), "revisions"));
    expect(textOf(rows["판 1"])).toContain("읽을 수 없음");
    expect(forms(rows["판 1"])).toEqual([]);
    expect(forms(rows["판 2"])).toHaveLength(1);
  });

  it("알림 서버가 준 글(누가 · 이름)은 무력화해 그린다", async () => {
    alert.revisions[1].created_by = "<script>alert('by')</script>";
    alert.revisions[1].monitors = [BACKEND_LINE, BACKEND_DEPS_LINE, monitorLine("<img src=x onerror=alert(1)>", "MONITOR_FRONT_URL", "/")];
    const html = await render();
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(textOf(section(html, "revisions"))).toContain("<script>alert('by')</script>");
  });
});

describe("판 기능을 못 쓸 때 — 편집 칸은 까닭 한 줄만 · 폼 없음 · 읽기 칸(A2)은 그대로", () => {
  it("판 경로가 503(store_unavailable) → '판 기능을 쓸 수 없' · 편집 폼 없음 · 감시 대상 · 채널 · 규칙 · 시험 발송은 그대로", async () => {
    alert.override["GET /settings/revisions"] = () => jsonBody({ success: false, error: { code: "store_unavailable" } }, 503);
    const html = await render();
    expectNoEditForms(html);
    expect(forms(section(html, "revisions"))).toEqual([]);
    expect(textOf(section(html, "monitor-add"))).toContain("판 기능을 쓸 수 없");
    expect(textOf(section(html, "revisions"))).toContain("판 기능을 쓸 수 없");
    expect(Object.keys(rowHtml(section(html, "monitors")))).toEqual(["backend", "backend-deps", "front"]);
    expect(Object.keys(rowHtml(section(html, "channels")))).toEqual(["discord", "slack", "mail"]);
    expect(forms(section(html, "test-send"))).toHaveLength(1);
  });

  it("알림 서버에 판이 없으면(latest_revision null — 판 표를 쓸 수 없는 자리) 판의 기록을 부르지 않고 편집 칸은 까닭 한 줄", async () => {
    alert.revisionsAvailable = false;
    alert.runningRevision = null;
    alert.emergencyReason = "store_unavailable";
    const html = await render();
    expectNoEditForms(html);
    expect(alert.calls("GET", "/settings/revisions")).toHaveLength(0);
    expect(textOf(section(html, "monitor-add"))).toContain("판 기능을 쓸 수 없");
    expect(forms(section(html, "test-send"))).toHaveLength(1);
  });

  it("판의 기록을 읽지 못하면(닿지 않음) 편집 폼 없음 · 읽기 칸은 그대로", async () => {
    alert.override["GET /settings/revisions"] = () => Promise.reject(new TypeError("fetch failed"));
    const html = await render();
    expectNoEditForms(html);
    expect(Object.keys(rowHtml(section(html, "monitors")))).toEqual(["backend", "backend-deps", "front"]);
  });
});

describe("읽기만 · 머리글 · 기한 · 새지 않음", () => {
  it("화면은 읽기만 한다 — GET /settings · GET /settings/revisions(설정용 비밀값 · 호출자 · 그 요청의 ID) · 쓰기 · 불러 보기 0 · 기한 5초", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    await render();
    expect(alert.requests.every((request) => request.method === "GET"), alert.requests.map((request) => `${request.method} ${request.path}`).join(", ")).toBe(true);
    expect(alert.calls("GET", "/settings")).toHaveLength(1);
    expect(alert.calls("GET", "/settings/revisions")).toHaveLength(1);
    expect(alert.writes()).toHaveLength(0);
    expect(alert.probes()).toHaveLength(0);
    for (const call of alert.requests.filter((request) => request.path.startsWith("/settings"))) {
      expect(call.headers.get(ALERT_SETTINGS_HEADER)).toBe(FAKE_ALERT_SETTINGS_SECRET);
      expect(call.headers.get("x-alert-secret")).toBeNull();
      expect(call.headers.get("x-caller-service")).toBe("admin");
      expect(call.headers.get("x-request-id")).toBe("alert_settings_edit_trace_04");
    }
    expect(new Set(timeoutSpy.mock.calls.map((call) => call[0]))).toEqual(new Set([5_000]));
    expect(otherCalls).toEqual([]);
  });

  it("화면 · 로그에 비밀값 · 알림 서버의 주소가 없다 · 스크립트 없음", async () => {
    const html = await render();
    expect(html).not.toContain("<script");
    expectNoForbiddenText(html, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    expectNoForbiddenText(consoleLines.join("\n"), ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  });

  it("세션이 없으면 로그인으로 · 알림 서버를 부르지 않는다", async () => {
    state.cookieValue = undefined;
    await expect(render()).rejects.toThrow("redirect:/login");
    expect(alert.requests).toHaveLength(0);
  });

  it("도는 판의 목록 — 칸 넷의 줄(가린 주소)이 그대로 보인다(FRONT_LINE)", async () => {
    const rows = rowHtml(section(await render(), "monitors"));
    expect(textOf(rows.front)).toContain(`\${${FRONT_LINE.address_variable}}${FRONT_LINE.path}`);
  });
});

// ================================================================ 리뷰 뒤에 더한 계약(명세 「A3 — 리뷰 뒤에 더한 계약」 12-10 15:38)

/** 줄의 마지막 칸(되돌리기 칸)의 글. */
function lastCellText(row: string): string {
  const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)];
  return textOf(cells.at(-1)?.[1] ?? "").trim();
}

function ariaLabels(fragment: string, tag: "button" | "summary"): string[] {
  return [...fragment.matchAll(new RegExp(`<${tag}[^>]*aria-label="([^"]*)"`, "g"))].map((match) => match[1]);
}

// 숨기는 기준은 "저장된 최신 판"과 "읽을 수 없는 판" 둘뿐이다(명세 「A3 — 재점검 뒤 바로잡은 계약」 12-10 16:25) — 도는 판이 최신 판이 아니면 도는 판에도 단추가 있다
describe("되돌리기 단추 — 저장된 최신 판과 읽을 수 없는 판에만 없고 그 칸에 까닭", () => {
  it("도는 판 3 · 최신 판 4(적용 전) → 판 4 에는 폼이 없고 칸에 '최신 판' · 판 3(도는 판)에는 되돌리기 폼(revision=3 · aria-label '판 3 로 되돌리기') · 판 2 · 판 1 에도 폼", async () => {
    alert.addRevision([BACKEND_LINE, BACKEND_DEPS_LINE]);
    const rows = rowHtml(section(await render(), "revisions"));
    expect(forms(rows["판 4"])).toEqual([]);
    expect(lastCellText(rows["판 4"])).toContain("최신 판");
    expect(forms(rows["판 3"]), "도는 판 3 의 되돌리기 폼").toHaveLength(1);
    const [running, ...rest] = forms(rows["판 3"]);
    expect(rest).toEqual([]);
    expect(running.action).toBe(RESTORE_ACTION);
    expect(running.hidden).toEqual({ revision: "3" });
    expect(running.button).toBe("이 판으로 되돌리기");
    expect(ariaLabels(rows["판 3"], "button")).toEqual(["판 3 로 되돌리기"]);
    expect(forms(rows["판 2"])).toHaveLength(1);
    expect(forms(rows["판 1"])).toHaveLength(1);
  });

  it("도는 판 = 최신 판(3)이면 폼이 없고 칸의 까닭은 '최신 판'", async () => {
    const rows = rowHtml(section(await render(), "revisions"));
    expect(forms(rows["판 3"])).toEqual([]);
    expect(lastCellText(rows["판 3"])).toContain("최신 판");
  });

  it("판이 씨앗 1(적용됨 · 도는 판)과 깨진 2(저장된 최신 · 읽을 수 없음) 둘뿐 → 판 1 에 되돌리기 폼이 있다(막다른 길이 없다) · 판 2 에는 없고 '읽을 수 없음'", async () => {
    alert.revisions = [
      { id: 1, created_at: "2026-12-10T00:00:00Z", created_by: "seed", monitors: [BACKEND_LINE, BACKEND_DEPS_LINE], applied: true },
      { id: 2, created_at: "2026-12-10T01:00:00Z", created_by: "admin·fake-admin-id-zq", monitors: null, applied: false },
    ];
    alert.runningRevision = 1;
    const rows = rowHtml(section(await render(), "revisions"));
    expect(Object.keys(rows)).toEqual(["판 2", "판 1"]);
    expect(forms(rows["판 1"]), "씨앗 판 1 의 되돌리기 폼").toHaveLength(1);
    const [seed, ...rest] = forms(rows["판 1"]);
    expect(rest).toEqual([]);
    expect(seed.action).toBe(RESTORE_ACTION);
    expect(seed.hidden).toEqual({ revision: "1" });
    expect(forms(rows["판 2"])).toEqual([]);
    expect(lastCellText(rows["판 2"])).toContain("읽을 수 없음");
  });

  it("읽을 수 없는 판의 되돌리기 칸 → '읽을 수 없음'", async () => {
    alert.revisions[0].monitors = null;
    const rows = rowHtml(section(await render(), "revisions"));
    expect(forms(rows["판 1"])).toEqual([]);
    expect(lastCellText(rows["판 1"])).toContain("읽을 수 없음");
  });
});

describe("판의 기록 — 앞 판을 읽을 수 없어 차이를 세지 못한 판은 '앞 판을 읽을 수 없어 셀 수 없음'", () => {
  it("판 1 이 읽을 수 없는 판 → 판 2 의 더함 · 뺌 · 고침 칸은 '앞 판을 읽을 수 없어 셀 수 없음' · '알 수 없음'이 아니다", async () => {
    alert.revisions[0].monitors = null;
    const row = textOf(rowHtml(section(await render(), "revisions"))["판 2"]);
    expect(row).toContain("앞 판을 읽을 수 없어 셀 수 없음");
    expect(row).not.toContain("알 수 없음");
  });

  it("알림 서버가 준 차이의 꼴이 맞지 않을 때만 '알 수 없음' — '셀 수 없음'이 아니다", async () => {
    alert.override["GET /settings/revisions"] = () => jsonBody({ success: true, data: { revisions: [
      { id: 3, created_at: "2026-12-10T02:00:00Z", created_by: "admin·fake-admin-id-zq", monitor_count: 3, applied: true, readable: true, summary: { added: "front", removed: 7, changed: null } },
      { id: 2, created_at: "2026-12-10T01:00:00Z", created_by: "admin·fake-admin-id-zq", monitor_count: 3, applied: true, readable: true, summary: { added: ["front"], removed: ["llm"], changed: [] } },
    ] } });
    const row = textOf(rowHtml(section(await render(), "revisions"))["판 3"]);
    expect(row).toContain("알 수 없음");
    expect(row).not.toContain("셀 수 없음");
  });
});

describe("줄마다 단추의 이름(aria-label)에 대상이 든다 — 보이는 글은 그대로", () => {
  it("빼기 단추 aria-label '<이름> 빼기' · 접힌 고치기 aria-label '<이름> 고치기' · 줄마다 다르다 · 보이는 글은 '빼기' 그대로", async () => {
    const monitors = section(await render(), "monitors");
    const rows = rowHtml(monitors);
    for (const name of ["backend", "backend-deps", "front"]) {
      expect(ariaLabels(rows[name], "button")).toContain(`${name} 빼기`);
      expect(ariaLabels(rows[name], "summary")).toContain(`${name} 고치기`);
      expect(forms(rows[name]).find((form) => form.action === REMOVE_ACTION)!.button).toBe("빼기");
    }
    const removeLabels = ariaLabels(monitors, "button").filter((label) => label.endsWith(" 빼기"));
    expect(new Set(removeLabels).size).toBe(3);
  });

  it("되돌리기 단추 aria-label '판 N 로 되돌리기' · 판마다 다르다 · 보이는 글은 '이 판으로 되돌리기'", async () => {
    const rows = rowHtml(section(await render(), "revisions"));
    expect(ariaLabels(rows["판 2"], "button")).toEqual(["판 2 로 되돌리기"]);
    expect(ariaLabels(rows["판 1"], "button")).toEqual(["판 1 로 되돌리기"]);
    expect(forms(rows["판 1"])[0].button).toBe("이 판으로 되돌리기");
  });
});

describe("고치기 폼의 처음 값 — 그 줄의 지금 값(테스트의 빈 곳)", () => {
  function editForm(row: string): string {
    return /<form[^>]*action="\/api\/alert-settings\/monitors\/edit"[^>]*>([\s\S]*?)<\/form>/.exec(row)?.[1] ?? "";
  }
  function inputValue(form: string, name: string): string | null {
    const input = new RegExp(`<input[^>]*name="${name}"[^>]*>`).exec(form)?.[0];
    return input === undefined ? null : (/value="([^"]*)"/.exec(input)?.[1] ?? null);
  }
  function selectedOption(form: string, name: string): string[] {
    const select = new RegExp(`<select[^>]*name="${name}"[^>]*>([\\s\\S]*?)</select>`).exec(form)?.[1] ?? "";
    return [...select.matchAll(/<option([^>]*)>/g)].filter((option) => /\bselected\b/.test(option[1])).map((option) => /value="([^"]*)"/.exec(option[1])?.[1] ?? "");
  }

  it.each([
    ["front", "/healthz", "MONITOR_FRONT_URL", "status"],
    ["backend-deps", "/api/health/dependencies", "MONITOR_BACKEND_URL", "components"],
  ])("%s → 경로 %s · 주소 설정 %s · 기준 %s 이 미리 채워진다(이름 칸은 없다)", async (name, path, addressVariable, expect_) => {
    const form = editForm(rowHtml(section(await render(), "monitors"))[name]);
    expect(inputValue(form, "name")).toBeNull();   // 이름 칸이 없다 — 고치기는 이름을 바꾸지 않는다
    expect(inputValue(form, "target")).toBe(name);
    expect(inputValue(form, "path")).toBe(path);
    expect(selectedOption(form, "address_variable")).toEqual([addressVariable]);
    expect(selectedOption(form, "expect")).toEqual([expect_]);
  });
});

describe("고를 수 있는 주소 설정이 없으면(address_variables null) 편집 폼이 없다(테스트의 빈 곳)", () => {
  it("address_variables: null → 줄의 고치기 · 빼기 · 더하기 폼 없음 · 읽기 칸은 그대로", async () => {
    alert.settingsExtra = { address_variables: null };
    const html = await render();
    expectNoEditForms(html);
    expect(Object.keys(rowHtml(section(html, "monitors")))).toEqual(["backend", "backend-deps", "front"]);
  });
});

describe("기한 신호 — 화면의 호출(GET /settings · GET /settings/revisions)마다 AbortSignal 이 넘어간다(테스트의 빈 곳)", () => {
  it("init.signal 이 AbortSignal", async () => {
    await render();
    expect(alert.requests.map((request) => request.path).sort()).toEqual(["/settings", "/settings/revisions"]);
    for (const request of alert.requests) expect(request.init.signal, request.path).toBeInstanceOf(AbortSignal);
  });
});

// ================================================================ 사용자가 정한 것(명세 「A3 — 사용자가 정한 것」 12-10 16:14)

describe("고치기는 이름을 바꾸지 않는다 — 폼 안에 이름을 바꾸는 법의 안내", () => {
  it("줄마다 고치기 폼 안에 '빼'와 '더하'가 든 안내 한 줄(이름을 바꾸려면 빼고 다시 더한다)", async () => {
    const rows = rowHtml(section(await render(), "monitors"));
    for (const name of ["backend", "backend-deps", "front"]) {
      const form = /<form[^>]*action="\/api\/alert-settings\/monitors\/edit"[^>]*>([\s\S]*?)<\/form>/.exec(rows[name])?.[1] ?? "";
      const hints = [...form.matchAll(/<(p|span|small|div)[^>]*>([^<]*)<\/\1>/g)].map((match) => match[2]).filter((text) => text.includes("이름") && text.includes("빼") && text.includes("더하"));
      expect(hints, `${name} 의 고치기 폼 안내`).toHaveLength(1);
    }
  });
});

describe("위험한 단추 — '빼기' · '이 판으로 되돌리기'는 같은 class 이고 다른 단추와 다르다 · 보이는 글은 그대로", () => {
  function buttonClass(fragment: string, text: string): string | null {
    for (const [, attributes, inner] of fragment.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) {
      if (textOf(inner).trim() === text) return /class="([^"]*)"/.exec(attributes)?.[1] ?? "";
    }
    return null;
  }

  it("빼기 class == 되돌리기 class(비어 있지 않다) ≠ 고치기 제출 · 더하기 · 시험 발송의 class", async () => {
    const html = await render();
    const remove = buttonClass(section(html, "monitors"), "빼기");
    const restore = buttonClass(section(html, "revisions"), "이 판으로 되돌리기");
    expect(remove, "빼기 단추").not.toBeNull();
    expect(restore, "되돌리기 단추").not.toBeNull();
    expect(remove).not.toBe("");
    expect(restore).toBe(remove);
    const others = [
      buttonClass(section(html, "monitors"), "고치기 — 확인 화면으로"),
      buttonClass(section(html, "monitor-add"), "더하기 — 확인 화면으로"),
      buttonClass(section(html, "test-send"), "시험 발송"),
    ];
    for (const other of others) {
      expect(other, "비교할 단추").not.toBeNull();
      expect(other).not.toBe(remove);
    }
  });
});
