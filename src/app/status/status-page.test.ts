/** 상태 한눈에 화면 — 실제 렌더(서버 컴포넌트 → HTML). 진입 함수와 전역 fetch(가짜 알림 · 관측 · backend · master)를 거쳐
 * 한 줄 요약(문제 · 확인 못 함 · 확인 중의 구분과 건수) · 칸마다 카드 · 한 칸 실패 시 나머지 · 감시 대상 정렬과 링크 · 글자 그대로 ·
 * 세션 없음 · 임시 제한 표시 · 내비게이션을 본다. 비밀값 · 다른 서버 주소 · 원문은 HTML 에 없다. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ restricted: false, cookieValue: undefined as string | undefined }));

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/temporary-restriction-status", () => ({ isTemporaryRestrictionActive: () => state.restricted }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.cookieValue !== undefined && name === "admin_session" ? { name, value: state.cookieValue } : undefined),
    has: () => state.cookieValue !== undefined,
    getAll: () => [],
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import StatusPage from "@/app/status/page";
import { GET as statusDataRoute } from "@/app/api/status/route";
import { issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import type { StatusCheckName } from "@/features/status/lib/status-overview";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_BACKEND_URL, FAKE_DEPLOY_MASTER_URL, FAKE_DEPLOY_SECRET, FAKE_OBSERVE_URL,
  UPSTREAM_RAW_MARKER, createRoutedFetch, expectNoForbiddenText, jsonBody, leakyErrorBody, leakyNetworkError, textResponse,
} from "@/shared/lib/upstream-test-fakes";

type Monitor = { name: string; status: "UP" | "DOWN" | "UNKNOWN"; down_since: string; reason: string };

/** 감시 대상 — alert monitors.yml 의 실제 이름들. 기본은 전부 정상. */
const HEALTHY_MONITORS: Monitor[] = ["front", "backend", "backend-deps", "llm", "deploy-master", "deploy-agent-front", "observe"]
  .map((name) => ({ name, status: "UP", down_since: "", reason: "" }));

function monitorsBody(monitors: Monitor[] = HEALTHY_MONITORS, undelivered = 0) {
  return jsonBody({ success: true, data: { monitors, last_round_at: "2026-11-22T10:00:00Z", undelivered } });
}

/** 칸 → 정상 응답(실제 계약 꼴). */
const HEALTHY: Record<StatusCheckName, () => Response> = {
  alertMonitors: () => monitorsBody(),
  alertHealth: () => jsonBody({ status: "ok", last_round_at: "2026-11-22T10:00:00Z", active: true }),
  observeHealth: () => jsonBody({ status: "ok", last_loop_at: "2026-11-22T10:00:00Z", last_stored_at: "2026-11-22T09:59:58Z", failure: "", unacknowledged: 0, lag: 0 }),
  backendDependencies: () => jsonBody({ status: "UP", components: { elasticsearch: { status: "UP" }, embedding: { status: "UP" }, redis: { status: "UP" } } }),
  deployMasterHealth: () => jsonBody({ success: true, data: { mode: "master" } }),
};

const CELL_NAMES = Object.keys(HEALTHY) as StatusCheckName[];

function cellOf(url: URL): StatusCheckName {
  const key = `${url.origin}${url.pathname}`;
  if (key === `${new URL(FAKE_ALERT_URL).origin}/monitors`) return "alertMonitors";
  if (key === `${new URL(FAKE_ALERT_URL).origin}/health`) return "alertHealth";
  if (key === `${new URL(FAKE_OBSERVE_URL).origin}/health`) return "observeHealth";
  if (key === `${new URL(FAKE_BACKEND_URL).origin}/api/health/dependencies`) return "backendDependencies";
  if (key === `${new URL(FAKE_DEPLOY_MASTER_URL).origin}/health`) return "deployMasterHealth";
  throw new Error(`unexpected url ${url.pathname}`);
}

let overrides: Partial<Record<StatusCheckName, () => Promise<Response> | Response>> = {};
const upstreamFetch = createRoutedFetch((url) => {
  const cell = cellOf(url);
  return (overrides[cell] ?? HEALTHY[cell])();
});

async function render(): Promise<string> {
  const element = await StatusPage();
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

/** 한 줄 요약(role="status" 인 div) — 임시 제한 표시(p)와 가른다. */
function summaryOf(html: string): string {
  const match = /<div[^>]*role="status"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  expect(match, "요약이 없다").not.toBeNull();
  return match![1].replace(/<[^>]+>/g, "");
}

function cardOf(html: string, name: StatusCheckName): string {
  const match = new RegExp(`<section[^>]*aria-labelledby="status-card-${name}"[^>]*>([\\s\\S]*?)</section>`).exec(html);
  expect(match, `${name} 카드가 없다`).not.toBeNull();
  return match![1];
}

function textOf(fragment: string): string {
  return fragment.replace(/<[^>]+>/g, "");
}

/** 감시 대상 표의 줄 순서(대상 이름). */
function monitorRowNames(html: string): string[] {
  const card = cardOf(html, "alertMonitors");
  return [...card.matchAll(/<tr[^>]*><td[^>]*>([^<]*)<\/td>/g)].map((match) => match[1]);
}

const CARD_TITLES: Record<StatusCheckName, string> = {
  alertMonitors: "감시 대상", alertHealth: "알림 서버", observeHealth: "관측 서버", backendDependencies: "backend 의존성", deployMasterHealth: "배포 서버(master)",
};
const CARD_SOURCES: Record<StatusCheckName, string> = {
  alertMonitors: "알림 서버", alertHealth: "알림 서버", observeHealth: "관측 서버", backendDependencies: "backend", deployMasterHealth: "배포 서버",
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("ALERT_URL", FAKE_ALERT_URL);
  vi.stubEnv("ALERT_SECRET", FAKE_ALERT_SECRET);
  vi.stubEnv("OBSERVE_URL", FAKE_OBSERVE_URL);
  vi.stubEnv("BACKEND_URL", FAKE_BACKEND_URL);
  vi.stubEnv("DEPLOY_MASTER_URL", FAKE_DEPLOY_MASTER_URL);
  vi.stubEnv("DEPLOY_SECRET", FAKE_DEPLOY_SECRET);
  state.restricted = false;
  state.cookieValue = issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000);
  overrides = {};
  upstreamFetch.mockClear();
  vi.stubGlobal("fetch", upstreamFetch);
  for (const method of ["log", "warn", "error", "info"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("상태 한눈에 — 전부 정상", () => {
  it("요약 '전부 정상' · 다섯 칸 각각 제목이 있는 카드 · 조회 시각(KST) · 새로 고침 링크", async () => {
    const html = await render();
    expect(summaryOf(html)).toContain("전부 정상");
    expect(summaryOf(html)).not.toMatch(/문제|확인 못 함|확인 중/);
    for (const name of CELL_NAMES) {
      expect(html).toMatch(new RegExp(`<h2 id="status-card-${name}"[^>]*>${CARD_TITLES[name].replace(/[()]/g, "\\$&")}</h2>`));
      expect(textOf(cardOf(html, name))).toContain("정상");
    }
    expect(summaryOf(html)).toMatch(/조회 시각\(KST\) \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    expect(html).toMatch(/<a[^>]*href="\/status"[^>]*>새로 고침</);
    expect(upstreamFetch).toHaveBeenCalledTimes(5);
  });

  it("자동 새로 고침 · 스크립트 · innerHTML 이 없다", async () => {
    const html = await render();
    expect(html).not.toMatch(/<meta[^>]*refresh/i);
    expect(html).not.toContain("<script");
    expectNoForbiddenText(html);
  });

  it("헬스 낱말은 한국어 설명과 함께 · 감시 마지막 바퀴는 KST · 의존성 이름과 설명", async () => {
    const html = await render();
    expect(textOf(cardOf(html, "alertHealth"))).toContain("ok 정상 — 활성 자리이고 마지막 감시 바퀴가 2분 안에 돌았음");
    expect(textOf(cardOf(html, "observeHealth"))).toContain("ok 정상 — 마지막으로 성공한 수집 바퀴가 60초 안");
    expect(textOf(cardOf(html, "alertMonitors"))).toContain("마지막 감시 바퀴(KST) 2026-11-22 19:00:00");
    expect(textOf(cardOf(html, "alertMonitors"))).toContain("대상 7개");
    expect(textOf(cardOf(html, "alertMonitors"))).toContain("못 보낸 알림 없음");
    for (const name of ["elasticsearch", "embedding", "redis"]) expect(textOf(cardOf(html, "backendDependencies"))).toContain(name);
  });
});

describe("상태 한눈에 — 감시 대상", () => {
  it("하나가 DOWN → 요약 '문제 1건 — 감시 대상 backend', 그 줄이 맨 위 · 문제 시작 시각(KST) · 가린 사유", async () => {
    overrides.alertMonitors = () => monitorsBody(HEALTHY_MONITORS.map((monitor) => (monitor.name === "backend"
      ? { ...monitor, status: "DOWN", down_since: "2026-11-22T09:00:00Z", reason: `연결 실패 ${FAKE_BACKEND_URL}/actuator/health` } : monitor)));
    const html = await render();
    const summary = summaryOf(html);
    expect(summary).toContain("문제 1건 — 감시 대상 backend");
    expect(summary).not.toContain("확인 못 함");
    expect(summary).not.toContain("전부 정상");
    expect(monitorRowNames(html)[0]).toBe("backend");
    const card = textOf(cardOf(html, "alertMonitors"));
    expect(card).toContain("2026-11-22 18:00:00");
    expect(card).toContain("연결 실패 (주소)/actuator/health");
    expect(card).toContain("중 문제 1개");
    expectNoForbiddenText(html);
  });

  it("정렬 — 문제 → 확인 중 → 최근 실패(정상) → 정상, 같은 갈래는 받은 순서", async () => {
    overrides.alertMonitors = () => monitorsBody([
      { name: "front", status: "UP", down_since: "", reason: "" },
      { name: "llm", status: "UNKNOWN", down_since: "", reason: "" },
      { name: "observe", status: "UP", down_since: "", reason: "응답 느림" },
      { name: "backend", status: "DOWN", down_since: "2026-11-22T09:00:00Z", reason: "꺼짐" },
      { name: "deploy-master", status: "UP", down_since: "", reason: "" },
      { name: "backend-deps", status: "DOWN", down_since: "2026-11-22T09:30:00Z", reason: "embedding" },
    ]);
    const html = await render();
    expect(monitorRowNames(html)).toEqual(["backend", "backend-deps", "llm", "observe", "front", "deploy-master"]);
    const summary = summaryOf(html);
    expect(summary).toContain("문제 2건 — 감시 대상 backend · 감시 대상 backend-deps");
    expect(summary).toContain("확인 중 1건 — 감시 대상 llm");
    const card = textOf(cardOf(html, "alertMonitors"));
    expect(card).toContain("정상(최근 실패)");
    expect(card).toContain("확인 중");
  });

  it("이름이 배포 서비스와 같은 대상에만 '로그 보기'(오류만) · '배포 이력' 링크", async () => {
    const html = await render();
    const card = cardOf(html, "alertMonitors");
    for (const service of ["front", "backend", "llm", "observe"]) {
      expect(card).toContain(`href="/logs?service=${service}&amp;level=error"`);
      expect(card).toContain(`href="/deploys?service=${service}"`);
    }
  });

  it("이름 대응이 없는 대상(backend-deps · deploy-master · deploy-agent-front · 모르는 이름)엔 링크가 없다", async () => {
    overrides.alertMonitors = () => monitorsBody([...HEALTHY_MONITORS, { name: "mystery", status: "UP", down_since: "", reason: "" }]);
    const html = await render();
    const card = cardOf(html, "alertMonitors");
    for (const name of ["backend-deps", "deploy-master", "deploy-agent-front", "mystery"]) {
      expect(card).not.toContain(`service=${name}`);
      expect(card).not.toContain(`${name} 의 오류 로그 보기`);
    }
  });

  it("감시 대상 0개 → 빈 안내(표 없음)", async () => {
    overrides.alertMonitors = () => monitorsBody([]);
    const html = await render();
    const card = cardOf(html, "alertMonitors");
    expect(textOf(card)).toContain("감시 대상이 없습니다.");
    expect(card).not.toContain("<table");
    expect(summaryOf(html)).toContain("전부 정상");
  });

  it("<script> 가 든 대상 이름 · 사유는 글자로 보인다", async () => {
    overrides.alertMonitors = () => monitorsBody([{ name: "<script>alert('x')</script>", status: "DOWN", down_since: "2026-11-22T09:00:00Z", reason: "<b>굵게</b>" }]);
    const html = await render();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;굵게&lt;/b&gt;");
  });

  it("못 보낸 알림이 있으면 문제로 센다", async () => {
    overrides.alertMonitors = () => monitorsBody(HEALTHY_MONITORS, 3);
    const html = await render();
    expect(summaryOf(html)).toContain("문제 1건 — 못 보낸 알림 3건");
    expect(textOf(cardOf(html, "alertMonitors"))).toContain("못 보낸 알림 3건");
  });
});

/** 관측 서버의 미발송 감시 — 알림 서버의 /monitors 에 다른 감시와 같은 네 칸으로 나온다(alert monitor/ObserveUndeliveredWatch.kt · MonitorRound.kt).
 * 정상이면 건수 · 나이를 주지 않으므로 화면도 수치를 짓지 않는다. 판정하지 못하면 UNKNOWN + 까닭 → "확인 못 함"(정상 · 0 으로 보이지 않는다). */
describe("상태 한눈에 — 관측 서버의 미발송 감시", () => {
  const WATCH = "observe-undelivered";
  const DOWN_REASON = "미발송: 32건 · 가장 오래된 것: 15분 0초 전 · 마지막 실패: ConnectException";

  function withWatch(watch: Partial<Monitor>): Monitor[] {
    return [...HEALTHY_MONITORS, { name: WATCH, status: "UP", down_since: "", reason: "", ...watch }];
  }

  /** 감시 대상 표에서 이 감시의 줄(<tr> 안). */
  function watchRowOf(html: string): string {
    const rows = [...cardOf(html, "alertMonitors").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
    const row = rows.find((candidate) => candidate.includes(WATCH));
    expect(row, "미발송 감시의 줄이 없다").toBeDefined();
    return row!;
  }

  /** 배지의 갈래 class(toneHealthy · toneProblem · …)와 글자. */
  function badgeOf(row: string): { toneClass: string; text: string } {
    const match = /<span class="[^"]*badge[^"]*_(tone[A-Za-z]+)_[^"]*">([\s\S]*?)<\/span><span[^>]*>/.exec(row);
    expect(match, "배지가 없다").not.toBeNull();
    return { toneClass: match![1], text: textOf(match![2]) };
  }

  /** 감시 대상 카드 머리(제목 옆)의 배지 — 표 안 줄의 배지는 보지 않는다. */
  function cardHeadingBadgeOf(html: string): { toneClass: string; text: string } {
    const heading = /<div class="[^"]*cardHeading[^"]*">([\s\S]*?)<\/div>/.exec(cardOf(html, "alertMonitors"));
    expect(heading, "카드 머리가 없다").not.toBeNull();
    const match = /<span class="[^"]*badge[^"]*_(tone[A-Za-z]+)_[^"]*">([\s\S]*?)<\/span>$/.exec(heading![1]);
    expect(match, "카드 머리의 배지가 없다").not.toBeNull();
    return { toneClass: match![1], text: textOf(match![2]) };
  }

  it("관측 서버의 미발송을 상태 화면에 보인다", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "DOWN", down_since: "2026-11-22T09:45:00Z", reason: DOWN_REASON }));
    const html = await render();
    const row = watchRowOf(html);
    const text = textOf(row);
    expect(text).toContain("관측 서버의 알림 발송");
    expect(badgeOf(row)).toEqual({ toneClass: "toneProblem", text: "✕문제" });
    expect(text).toContain("관측 서버의 알림이 10분 넘게 나가지 못하고 있음");
    expect(row).toContain("미발송: 32건<br/>가장 오래된 것: 15분 0초 전<br/>마지막 실패: ConnectException");
    expect(text).toContain("2026-11-22 18:45:00");
    expect(row).toContain(`href="/incidents?incident=`);
    expect(monitorRowNames(html)).not.toContain(WATCH);   // 이름 칸이 우리말 + 원래 이름 두 줄이라 단순 칸 꼴이 아니다
    expect(summaryOf(html)).toContain("문제 1건 — 감시 대상 관측 서버의 알림 발송");
    expect(rowIndexOf(html, WATCH)).toBe(0);   // 문제는 맨 위
  });

  it("정상이면 '10분 넘게 못 나간 알림 없음' — 건수 · 나이를 짓지 않는다", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({}));
    const html = await render();
    const row = watchRowOf(html);
    expect(badgeOf(row)).toEqual({ toneClass: "toneHealthy", text: "✓정상" });
    expect(textOf(row)).toContain("10분 넘게 못 나간 알림 없음");
    expect(textOf(row)).not.toMatch(/\d+건|0건|가장 오래된 것/);
    expect(summaryOf(html)).toContain("전부 정상");
  });

  it("읽지 못하면 확인 못 함으로 보인다", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "UNKNOWN", reason: "관측 서버가 미발송의 나이를 읽지 못했다" }));
    const html = await render();
    const row = watchRowOf(html);
    expect(badgeOf(row)).toEqual({ toneClass: "toneUnknown", text: "?확인 못 함" });
    expect(textOf(row)).toContain("관측 서버가 아직 세지 못함");
    expect(textOf(row)).not.toMatch(/0건|10분 넘게 못 나간 알림 없음/);
    const summary = summaryOf(html);
    expect(summary).toContain("확인 못 함 1건 — 감시 대상 관측 서버의 알림 발송");
    expect(summary).not.toContain("전부 정상");
    expect(cardHeadingBadgeOf(html)).toEqual({ toneClass: "toneUnknown", text: "?확인 못 함" });   // 카드의 갈래도 정상이 아니다
  });

  it.each([
    ["unreachable", "관측 서버에 닿지 못함"],
    ["oldest_undelivered_alert_age_seconds 칸이 없다", "관측 서버가 옛 버전이라 값을 주지 않음"],
    ["oldest_undelivered_alert_age_seconds 가 수가 아니다", "관측 서버가 준 값이 수가 아님"],
    ["status 503 (stalled)", "관측 서버가 정상이 아닌 응답을 줌(HTTP 503)"],
    ["본문을 JSON 으로 읽을 수 없다", "관측 서버의 응답을 읽을 수 없음"],
    ["5초 안에 응답이 끝나지 않았다", "관측 서버가 5초 안에 답하지 않음"],
    ["failed", "관측 서버를 확인하다 뜻밖의 오류가 남"],
    ["20초 안에 확인을 끝내지 못했다", "알림 서버의 감시 바퀴가 20초 안에 끝나지 않아 확인하지 못함"],
  ])("판정하지 못한 까닭 '%s' → 확인 못 함 · '%s'", async (reason, meaning) => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "UNKNOWN", reason }));
    const row = watchRowOf(await render());
    expect(badgeOf(row).text).toBe("?확인 못 함");
    expect(textOf(row)).toContain(meaning);
  });

  it("모르는 까닭은 원문 그대로 — 그래도 확인 못 함", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "UNKNOWN", reason: "새로운 까닭 xyz" }));
    const row = watchRowOf(await render());
    expect(badgeOf(row)).toEqual({ toneClass: "toneUnknown", text: "?확인 못 함" });
    expect(row).toMatch(/<span class="[^"]*meaning[^"]*">새로운 까닭 xyz<\/span>/);
  });

  it("사유의 칸이 일부만(마지막 실패 없음 · 건수 알 수 없음) — 받은 칸만 줄로", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "DOWN", down_since: "2026-11-22T09:45:00Z", reason: "미발송: 알 수 없음 · 가장 오래된 것: 11분 3초 전" }));
    const row = watchRowOf(await render());
    expect(row).toContain("미발송: 알 수 없음<br/>가장 오래된 것: 11분 3초 전</span></td>");
    expect(textOf(row)).not.toContain("마지막 실패");
  });

  it("마지막 실패의 글 안의 ' · ' 는 나누지 않는다", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "DOWN", down_since: "2026-11-22T09:45:00Z", reason: "미발송: 2건 · 가장 오래된 것: 10분 0초 전 · 마지막 실패: a · b" }));
    const row = watchRowOf(await render());
    expect(row).toContain("<br/>마지막 실패: a · b");
  });

  it("10분이 안 된 실패가 쌓이는 중(UP + 미발송 사유) → 정상(최근 실패) · 확인 못 함이 아니다", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "UP", reason: "미발송: 3건 · 가장 오래된 것: 10분 30초 전" }));
    const html = await render();
    const row = watchRowOf(html);
    expect(badgeOf(row).toneClass).toBe("toneCaution");
    expect(textOf(row)).toContain("10분 넘게 못 나간 알림이 있음 — 3번 연속이면 문제로 바뀜");
  });

  it("뜬 뒤 아직 판정 전(UNKNOWN + 사유 없음) → 확인 중(일반 감시와 같다)", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "UNKNOWN" }));
    const html = await render();
    expect(badgeOf(watchRowOf(html)).toneClass).toBe("tonePending");
    expect(summaryOf(html)).toContain("확인 중 1건 — 감시 대상 관측 서버의 알림 발송");
  });

  it("줄이 없으면(옛 알림 서버 · 주소 설정 없음) 그리지 않는다 — 수치도 '확인 못 함'도 없다", async () => {
    const html = await render();
    expect(cardOf(html, "alertMonitors")).not.toContain("관측 서버의 알림 발송");
    expect(html).not.toContain(WATCH);
    expect(cardOf(html, "alertMonitors")).not.toContain("확인 못 함");
  });

  it("기존 감시 대상의 줄은 그대로다 — 이름 · 배지 · 설명이 바뀌지 않는다", async () => {
    overrides.alertMonitors = () => monitorsBody(withWatch({ status: "UNKNOWN", reason: "unreachable" }).map((monitor) => (monitor.name === "observe"
      ? { ...monitor, status: "UNKNOWN", reason: "unreachable" } : monitor)));
    const html = await render();
    expect(monitorRowNames(html)).toEqual(["observe", "front", "backend", "backend-deps", "llm", "deploy-master", "deploy-agent-front"]);
    const card = cardOf(html, "alertMonitors");
    const observeRow = [...card.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((match) => match[1]).find((row) => row.includes(">observe</td>"))!;
    expect(badgeOf(observeRow)).toEqual({ toneClass: "tonePending", text: "…확인 중" });
    expect(textOf(observeRow)).toContain("확인에 실패하고 있으나 아직 3번 연속은 아님");
    expect(textOf(observeRow)).not.toContain("관측 서버에 닿지 못함");
    expect(summaryOf(html)).toContain("확인 중 1건 — 감시 대상 observe");
  });
});

/** 감시 대상 표에서 그 이름이 든 줄의 순서(0 부터). */
function rowIndexOf(html: string, name: string): number {
  return [...cardOf(html, "alertMonitors").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].slice(1).findIndex((match) => match[1].includes(name));
}

describe("상태 한눈에 — 한 칸이 실패해도 나머지는 보인다", () => {
  it.each(CELL_NAMES)("%s 만 닿지 않음 → 그 카드에만 '<출처>: 닿지 않음', 요약 '확인 못 함 1건', 나머지 카드는 값", async (failed) => {
    overrides[failed] = () => Promise.reject(leakyNetworkError());
    const html = await render();
    expect(textOf(cardOf(html, failed))).toContain(`${CARD_SOURCES[failed]}: 닿지 않음`);
    expect(textOf(cardOf(html, failed))).toContain("확인 못 함");
    for (const other of CELL_NAMES.filter((name) => name !== failed)) {
      expect(textOf(cardOf(html, other))).not.toContain("닿지 않음");
      expect(textOf(cardOf(html, other))).toContain("정상");
    }
    const summary = summaryOf(html);
    expect(summary).toContain(`확인 못 함 1건 — ${CARD_TITLES[failed]}`);
    expect(summary).toContain("문제 없음");
    expect(summary).not.toContain("전부 정상");
    expectNoForbiddenText(html);
  });

  it("전부 실패 → 확인 못 함 5건, 카드 다섯 모두 가린 이유만(원문 · 주소 · 비밀값 없음)", async () => {
    overrides = {
      alertMonitors: () => textResponse(leakyErrorBody(), 401),
      alertHealth: () => Promise.reject(leakyNetworkError()),
      observeHealth: () => textResponse(leakyErrorBody(), 503),
      backendDependencies: () => textResponse(`<html>${UPSTREAM_RAW_MARKER}</html>`, 200, "text/html"),
      deployMasterHealth: () => textResponse(leakyErrorBody(), 500),
    };
    const html = await render();
    expect(summaryOf(html)).toContain("확인 못 함 5건 — 감시 대상 · 알림 서버 · 관측 서버 · backend 의존성 · 배포 서버(master)");
    expect(textOf(cardOf(html, "alertMonitors"))).toContain("알림 서버: 비밀값 거절됨 · HTTP 401");
    expect(textOf(cardOf(html, "alertHealth"))).toContain("알림 서버: 닿지 않음");
    expect(textOf(cardOf(html, "observeHealth"))).toContain("관측 서버: 서버 일시 장애 · HTTP 503");
    expect(textOf(cardOf(html, "backendDependencies"))).toContain("backend: 해석 불가");
    expect(textOf(cardOf(html, "deployMasterHealth"))).toContain("배포 서버: 예상하지 못한 응답 · HTTP 500");
    expectNoForbiddenText(html);
  });
});

describe("상태 한눈에 — '문제'(비정상이라고 답함)와 '확인 못 함'(닿지 못함)을 가른다", () => {
  it("관측 서버가 503 + unreachable 로 답함 = 문제 · backend 에 닿지 못함 = 확인 못 함 · 의존성 DOWN = 문제", async () => {
    overrides.observeHealth = () => jsonBody({ status: "unreachable", failure: "database SQLException", last_loop_at: "" }, 503);
    overrides.backendDependencies = () => Promise.reject(leakyNetworkError());
    overrides.alertMonitors = () => monitorsBody(HEALTHY_MONITORS.map((monitor) => (monitor.name === "llm"
      ? { ...monitor, status: "DOWN", down_since: "2026-11-22T09:00:00Z", reason: "status 502" } : monitor)));
    const html = await render();
    const summary = summaryOf(html);
    expect(summary).toContain("문제 2건 — 감시 대상 llm · 관측 서버(저장소에 닿지 못함)");
    expect(summary).toContain("확인 못 함 1건 — backend 의존성");
    const observe = textOf(cardOf(html, "observeHealth"));
    expect(observe).toContain("unreachable 저장소에 닿지 못함 — 관측 서버가 지금 Redis 나 DB 에 닿지 못함");
    expect(observe).toContain("사유: database SQLException");
    expect(observe).not.toContain("관측 서버: ");
  });

  it("backend 의존성 하나 DOWN → 문제(그 이름) · 가린 사유", async () => {
    overrides.backendDependencies = () => jsonBody({ status: "DOWN", components: {
      elasticsearch: { status: "UP" }, embedding: { status: "DOWN", detail: `Connection refused ${FAKE_BACKEND_URL}/health` }, redis: { status: "UP" },
    } });
    const html = await render();
    expect(summaryOf(html)).toContain("문제 1건 — backend 의존성 embedding");
    expect(textOf(cardOf(html, "backendDependencies"))).toContain("사유: Connection refused (주소)/health");
    expectNoForbiddenText(html);
  });

  it("알림 서버 stalled(503) = 문제 '멈춤' · 관측 서버 starting = 확인 중", async () => {
    overrides.alertHealth = () => jsonBody({ status: "stalled", last_round_at: "2026-11-22T09:00:00Z", active: true }, 503);
    overrides.observeHealth = () => jsonBody({ status: "starting", failure: "" }, 503);
    const html = await render();
    const summary = summaryOf(html);
    expect(summary).toContain("문제 1건 — 알림 서버(멈춤)");
    expect(summary).toContain("확인 중 1건 — 관측 서버(시작 중)");
    expect(summary).not.toContain("확인 못 함");
    expect(textOf(cardOf(html, "alertHealth"))).toContain("stalled 멈춤 — 활성인데 2분 넘게 감시 바퀴가 돌지 않음");
  });
});

/** 관측 서버 카드의 밀린 건수 · 최근 로그 시각 — observe /health 의 lag · last_stored_at(CollectorHealth.kt:60,63). 값이 없으면 "—"(감시 대상 표의 빈 칸 관례).
 * 판정(문제 · 확인 중 · 정상)은 상태 낱말로만 — 밀린 건수는 판정에 넣지 않는다(관측 서버도 넣지 않는다). */
describe("상태 한눈에 — 관측 서버 카드의 밀린 건수 · 최근 로그 시각", () => {
  /** "(<걸린 시간> 전)" — formatDuration 의 꼴(초 · 분 초 · 시간 분). */
  const AGO = String.raw`\s*\((?:[\d.]+초|\d+분 \d+초|\d+시간 \d+분) 전\)`;

  it("전부 정상 — '밀린 건수 0건' · '최근 로그 시각(KST) <KST 시각> (… 전)', 다른 카드에는 없다", async () => {
    const html = await render();
    const observe = textOf(cardOf(html, "observeHealth"));
    expect(observe).toContain("밀린 건수 0건");
    expect(observe).toMatch(new RegExp(String.raw`최근 로그 시각\(KST\) 2026-11-22 18:59:58${AGO}`));
    for (const other of CELL_NAMES.filter((name) => name !== "observeHealth")) {
      expect(textOf(cardOf(html, other))).not.toContain("밀린 건수");
      expect(textOf(cardOf(html, other))).not.toContain("최근 로그 시각");
    }
  });

  it("판정 고정 — ok + lag 9000 이어도 요약은 '전부 정상', 관측 카드도 정상(카드에는 '밀린 건수 9000건')", async () => {
    overrides.observeHealth = () => jsonBody({ status: "ok", last_loop_at: "2026-11-22T10:00:00Z", last_stored_at: "2026-11-22T09:59:58Z", failure: "", unacknowledged: 0, lag: 9_000 });
    const html = await render();
    const summary = summaryOf(html);
    expect(summary).toContain("전부 정상");
    expect(summary).not.toMatch(/문제|확인 못 함|확인 중|밀린/);
    const observe = textOf(cardOf(html, "observeHealth"));
    expect(observe).toContain("밀린 건수 9000건");
    expect(observe).toContain("ok 정상");
    expect(observe).not.toContain("문제");
  });

  it("관측 서버가 '모름'으로 답함(lag -1 · last_stored_at \"\") → 두 줄 모두 '—'", async () => {
    overrides.observeHealth = () => jsonBody({ status: "ok", last_loop_at: "2026-11-22T10:00:00Z", last_stored_at: "", failure: "", unacknowledged: 0, lag: -1 });
    const observe = textOf(cardOf(await render(), "observeHealth"));
    expect(observe).toContain("밀린 건수 —");
    expect(observe).toContain("최근 로그 시각(KST) —");
    expect(observe).not.toContain("-1");
  });

  it("두 칸이 없는 응답({status} 만) → 두 줄 모두 '—', 카드는 정상", async () => {
    overrides.observeHealth = () => jsonBody({ status: "ok" });
    const html = await render();
    const observe = textOf(cardOf(html, "observeHealth"));
    expect(observe).toContain("밀린 건수 —");
    expect(observe).toContain("최근 로그 시각(KST) —");
    expect(summaryOf(html)).toContain("전부 정상");
  });

  it("비정상 낱말(failing, 503)에서도 두 줄을 보인다 — 판정은 여전히 '관측 서버(수집 실패)'", async () => {
    overrides.observeHealth = () => jsonBody({ status: "failing", failure: "database SQLException", last_stored_at: "2026-11-22T09:00:00Z", lag: 5 }, 503);
    const html = await render();
    const observe = textOf(cardOf(html, "observeHealth"));
    expect(observe).toContain("밀린 건수 5건");
    expect(observe).toMatch(new RegExp(String.raw`최근 로그 시각\(KST\) 2026-11-22 18:00:00${AGO}`));
    expect(summaryOf(html)).toContain("문제 1건 — 관측 서버(수집 실패)");
  });

  it("최근 로그 시각이 조회 시각보다 뒤면 '… 전'을 붙이지 않는다(시각만)", async () => {
    overrides.observeHealth = () => jsonBody({ status: "ok", failure: "", last_stored_at: "2999-01-01T00:00:00Z", lag: 0 });
    const observe = textOf(cardOf(await render(), "observeHealth"));
    expect(observe).toContain("최근 로그 시각(KST) 2999-01-01 09:00:00");
    expect(observe).not.toMatch(/2999-01-01 09:00:00\s*\([^)]*전\)/);
  });

  it("관측 서버에 닿지 못하면 기존대로 '확인 못 함' + '관측 서버: 닿지 않음' — 두 줄은 없다", async () => {
    overrides.observeHealth = () => Promise.reject(leakyNetworkError());
    const html = await render();
    const observe = textOf(cardOf(html, "observeHealth"));
    expect(observe).toContain("확인 못 함");
    expect(observe).toContain("관측 서버: 닿지 않음");
    expect(observe).not.toContain("밀린 건수");
    expect(observe).not.toContain("최근 로그 시각");
  });

  it("데이터 경로(GET /api/status) 응답에 backlog · lastLogAt 이 실린다", async () => {
    overrides.observeHealth = () => jsonBody({ status: "ok", failure: "", last_stored_at: "2026-11-22T09:59:58Z", lag: 42 });
    const response = await statusDataRoute(new Request(new URL("/api/status", FAKE_ORIGIN), { method: "GET", headers: { origin: FAKE_ORIGIN } }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.observeHealth.ok).toBe(true);
    expect(body.data.observeHealth.value.backlog).toBe(42);
    expect(body.data.observeHealth.value.lastLogAt).toBe("2026-11-22T09:59:58Z");
  });
});

describe("상태 한눈에 — 세션 · 공통 틀", () => {
  it("세션이 없으면 로그인으로 — 다른 서버를 부르지 않는다", async () => {
    state.cookieValue = undefined;
    await expect(render()).rejects.toThrow(/^redirect:.*\/login$/);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it("내비게이션 — 상태 한눈에가 현재 화면, 배포 이력 · 로그 조회는 링크", async () => {
    const html = await render();
    expect(html).toMatch(/href="\/status" aria-current="page"[^>]*>상태 한눈에</);
    expect(html).toMatch(/href="\/deploys"[^>]*>배포 이력</);
    expect(html).toMatch(/href="\/logs"[^>]*>로그 조회</);
  });

  it("임시 제한 중이면 상태 한눈에 화면에도 표시", async () => {
    state.restricted = true;
    expect(await render()).toContain("임시 제한 중");
    state.restricted = false;
    expect(await render()).not.toContain("임시 제한 중");
  });
});
