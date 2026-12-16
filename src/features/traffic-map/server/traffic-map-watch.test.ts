/** 통신 지도의 바퀴가 함께 받는 감시의 출처 셋(관측 서버 `/watch/rules` · `/logs/stats` · 알림 서버 `/monitors`) — 서버 쪽 진입(허브의 조회)을 거친다.
 * 명세 traffic-map-flow 2절 task 03b 의 "기본으로 정한 것": `/monitors` 와 관측 서버의 조회들은 통신 지도와 같은 30초 흐름에 · 로그의 시 단위 통계만 5분 주기.
 * - 바퀴마다 `/watch/rules` · `/monitors` 한 번씩 · `/logs/stats` 는 5분에 한 번(가짜 시계 — 4분 59초 뒤에는 부르지 않고 5분 뒤에는 부른다).
 * - 조회마다 추적 ID 가 다르다 · 하나가 실패 · 시간 초과여도 나머지와 지도는 뜨고 다음 바퀴에 다시 부른다 · 실패하면 로그 한 줄.
 * 로그 통계의 마지막 조회는 모듈에 하나라 테스트 사이에 남는다 — 사례마다 가짜 시계를 1시간씩 앞으로 옮겨(5분보다 멀리) 앞 사례의 값에 기대지 않는다(차례와 무관). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ cookieValues: new Map<string, string>() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (navigation.cookieValues.has(name) ? { name, value: navigation.cookieValues.get(name)! } : undefined),
    has: (name: string) => navigation.cookieValues.has(name),
    getAll: () => [...navigation.cookieValues].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({ redirect: (location: string) => { throw new Error(`redirect:${location}`); } }));

import { SESSION_COOKIE_NAME, issueSessionToken } from "@/features/auth/lib/session";
import { FAKE_ORIGIN, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { observeContainer, observeLatestBody, observeLatestServer } from "@/features/resources/lib/resource-metrics-test-fakes";
import type { TrafficMapEvent } from "@/features/traffic-map/lib/traffic-map-hub";
import { chatMapEdges, createFakeObserveMap, fakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import type { TrafficMapRange } from "@/features/traffic-map/lib/traffic-map-query";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import { PRODUCTION_CONTAINERS } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import { alertMonitorsData, envelope, observeLogStatsData, observeWatchRulesData } from "@/features/traffic-map/lib/traffic-watch-test-fakes";
import { LOG_HOURS_REFRESH_MILLISECONDS, defaultTrafficMapHub } from "@/features/traffic-map/server/traffic-map";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, createRoutedFetch, hangUntilAborted, headersOf, jsonBody, type RoutedFetchHandler,
} from "@/shared/lib/upstream-test-fakes";

const WATCH_PATHS = ["/watch/rules", "/monitors", "/logs/stats"] as const;
type WatchPath = (typeof WATCH_PATHS)[number];

const handlers: Record<WatchPath, RoutedFetchHandler> = {} as Record<WatchPath, RoutedFetchHandler>;
const observe = createFakeObserveMap({ edges: chatMapEdges(), servers: [fakeMapServer()] });
const upstreamFetch = createRoutedFetch((url, init) => {
  if (url.origin === new URL(FAKE_ALERT_URL).origin) {
    if (url.pathname === "/monitors") return handlers["/monitors"](url, init);
    throw new Error(`unexpected alert path ${url.pathname}`);
  }
  if (url.origin !== new URL(FAKE_OBSERVE_URL).origin) throw new Error(`unexpected upstream ${url.hostname}`);
  if (url.pathname === "/metrics/latest") {
    return observeLatestBody(PRODUCTION_CONTAINERS.map((entry) => observeLatestServer(entry.server, {
      containers: entry.containers.map((container) => observeContainer({ name: container.name, series_name: container.name, project: container.project, state: container.state })),
    })));
  }
  if (url.pathname === "/watch/rules") return handlers["/watch/rules"](url, init);
  if (url.pathname === "/logs/stats") return handlers["/logs/stats"](url, init);
  return observe.handler(url, init);
});

const logged: string[] = [];
/** 가짜 시계 — 사례마다 1시간씩 앞으로(로그 통계의 마지막 조회가 5분보다 멀어진다). */
let clock = Date.UTC(2026, 10, 25, 4, 10, 5);

function pathsCalled(): string[] {
  return upstreamFetch.mock.calls.map(([input]) => new URL(String(input)).pathname);
}

function countOf(path: string): number {
  return pathsCalled().filter((called) => called === path).length;
}

/** 허브의 한 바퀴(앞 지도를 비우고 새로 받는다) — 그 기간의 지도. */
async function round(range: TrafficMapRange = "5m"): Promise<TrafficMapView> {
  defaultTrafficMapHub().clear();
  const event: TrafficMapEvent = await defaultTrafficMapHub().snapshot(range);
  expect(event.map.ok, "통신 지도 자체는 읽혀야 한다").toBe(true);
  return (event.map as { ok: true; value: TrafficMapView }).value;
}

function linesWith(cell: string): string[] {
  return logged.filter((line) => line.includes(`cell=${cell} `));
}

beforeEach(() => {
  clock += 60 * 60_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("OBSERVE_URL", FAKE_OBSERVE_URL);
  vi.stubEnv("OBSERVE_SECRET", FAKE_OBSERVE_SECRET);
  vi.stubEnv("ALERT_URL", FAKE_ALERT_URL);
  vi.stubEnv("ALERT_SECRET", FAKE_ALERT_SECRET);
  vi.stubEnv("LOG_REDIS_URL", "");
  navigation.cookieValues.clear();
  navigation.cookieValues.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000));
  handlers["/watch/rules"] = () => envelope(observeWatchRulesData());
  handlers["/monitors"] = () => envelope(alertMonitorsData());
  handlers["/logs/stats"] = () => envelope(observeLogStatsData());
  upstreamFetch.mockClear();
  vi.stubGlobal("fetch", upstreamFetch);
  defaultTrafficMapHub().clear();
  logged.length = 0;
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
  }
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { logged.push(String(chunk)); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { logged.push(String(chunk)); return true; });
});

afterEach(() => {
  defaultTrafficMapHub().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("받아 오기 — 감시의 출처 셋은 지도의 바퀴에", () => {
  it("한 바퀴에 /watch/rules · /monitors · /logs/stats 가 한 번씩 · 받은 값이 지도의 사건에 실린다", async () => {
    const view = await round();
    expect(WATCH_PATHS.map(countOf)).toEqual([1, 1, 1]);
    expect(view.watch.rules.ok && view.watch.monitors.ok && view.watch.logHours.ok).toBe(true);
    expect(view.watch.monitors.ok && view.watch.monitors.value).toHaveLength(13);
    expect([...WATCH_PATHS.map(linesWith), linesWith("log_hours"), linesWith("watch_rules")].flat()).toEqual([]);
  });

  it("조회마다 추적 ID 가 다르다 · 비밀 머리글은 그 서버의 것만", async () => {
    await round();
    const calls = upstreamFetch.mock.calls.map(([input, init]) => ({ path: new URL(String(input)).pathname, origin: new URL(String(input)).origin, headers: headersOf(init) }));
    const watchCalls = calls.filter((call) => (WATCH_PATHS as readonly string[]).includes(call.path));
    expect(watchCalls).toHaveLength(3);
    const ids = calls.map((call) => call.headers.get("x-request-id"));
    for (const id of ids) expect(id, "추적 ID 가 없다").toMatch(/\S/);
    expect(new Set(ids).size).toBe(calls.length);
    for (const call of watchCalls) {
      if (call.origin === new URL(FAKE_ALERT_URL).origin) {
        expect(call.headers.get("x-alert-secret")).toBe(FAKE_ALERT_SECRET);
        expect(call.headers.get("x-observe-secret")).toBeNull();
      } else {
        expect(call.headers.get("x-observe-secret")).toBe(FAKE_OBSERVE_SECRET);
        expect(call.headers.get("x-alert-secret")).toBeNull();
      }
    }
  });

  it("30초 바퀴마다 /watch/rules · /monitors 는 다시 · /logs/stats 는 5분에 한 번(4분 59초 뒤에는 부르지 않고 5분 뒤에는 부른다)", async () => {
    expect(LOG_HOURS_REFRESH_MILLISECONDS).toBe(5 * 60_000);
    const first = await round();
    vi.setSystemTime(clock + 30_000);
    const second = await round();
    expect(WATCH_PATHS.map(countOf)).toEqual([2, 2, 1]);
    // 그 사이의 바퀴는 마지막으로 받은 값을 싣는다(받지 못함이 아니다)
    expect(second.watch.logHours).toEqual(first.watch.logHours);
    vi.setSystemTime(clock + 4 * 60_000 + 59_000);
    await round();
    expect(WATCH_PATHS.map(countOf)).toEqual([3, 3, 1]);
    vi.setSystemTime(clock + 5 * 60_000);
    await round();
    expect(WATCH_PATHS.map(countOf)).toEqual([4, 4, 2]);
  });

  it("여러 기간의 구독 — 같은 5분 안에서는 로그 통계를 한 번만 부르고 기간마다 같은 값을 싣는다(나란히 받아도)", async () => {
    const [fiveMinutes, oneHour] = await Promise.all([round("5m"), (async () => { const view = await defaultTrafficMapHub().snapshot("1h"); return view; })()]);
    expect(countOf("/logs/stats")).toBe(1);
    expect(fiveMinutes.watch.logHours.ok).toBe(true);
    expect(oneHour.map.ok && oneHour.map.value.watch.logHours).toEqual(fiveMinutes.watch.logHours);
    vi.setSystemTime(clock + 60_000);
    const day = await round("24h");
    expect(countOf("/logs/stats")).toBe(1);
    expect(day.watch.logHours).toEqual(fiveMinutes.watch.logHours);
    expect(countOf("/watch/rules")).toBe(3);
    expect(countOf("/monitors")).toBe(3);
  });
});

describe("받아 오기 — 하나가 실패해도 나머지와 지도는 뜨고 다음 바퀴에 다시 부른다", () => {
  const failures: [string, WatchPath, string, RoutedFetchHandler, { reason: string; status: number | null }][] = [
    ["/watch/rules 500", "/watch/rules", "watch_rules", () => jsonBody({ success: false, error: { code: "boom" } }, 500), { reason: "bad_status", status: 500 }],
    ["/watch/rules 404(옛 관측 서버)", "/watch/rules", "watch_rules", () => jsonBody({ success: false, error: { code: "not_found" } }, 404), { reason: "bad_status", status: 404 }],
    ["/monitors 503", "/monitors", "monitors", () => jsonBody({ success: false, error: { code: "unavailable" } }, 503), { reason: "unavailable", status: 503 }],
    ["/monitors 연결 실패", "/monitors", "monitors", () => Promise.reject(new TypeError("fetch failed")), { reason: "unreachable", status: null }],
    ["/monitors 꼴 틀림", "/monitors", "monitors", () => envelope({ monitors: [{ name: "front", status: "DEGRADED", down_since: "", reason: "" }], last_round_at: "", undelivered: 0 }), { reason: "unparseable", status: null }],
    ["/logs/stats 503", "/logs/stats", "log_hours", () => jsonBody({ success: false, error: { code: "query_failed" } }, 503), { reason: "unavailable", status: 503 }],
  ];
  const sourceOf: Record<WatchPath, "rules" | "monitors" | "logHours"> = { "/watch/rules": "rules", "/monitors": "monitors", "/logs/stats": "logHours" };

  it.each(failures)("%s — 그것만 받지 못함 · 지도 · 선 · 컨테이너 · 다른 둘은 그대로 · 로그 한 줄 · 다음 바퀴(30초 뒤)에 다시 부른다", async (_label, path, cell, handler, expected) => {
    handlers[path] = handler;
    const view = await round();
    expect(view.watch[sourceOf[path]]).toEqual({ ok: false, ...expected });
    for (const other of WATCH_PATHS.filter((candidate) => candidate !== path)) expect(view.watch[sourceOf[other]].ok, other).toBe(true);
    expect(view.edges.length).toBe(chatMapEdges().length);
    expect(view.containers.ok).toBe(true);
    const lines = linesWith(cell);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`upstream=${expected.reason}`);
    if (expected.status !== null) expect(lines[0]).toContain(`status=${expected.status}`);
    for (const other of ["watch_rules", "monitors", "log_hours"].filter((candidate) => candidate !== cell)) expect(linesWith(other), other).toEqual([]);
    // 줄에는 비밀값 · 주소가 없다
    expect(lines[0]).not.toContain(FAKE_OBSERVE_SECRET);
    expect(lines[0]).not.toContain(FAKE_ALERT_SECRET);
    expect(lines[0]).not.toContain("example.test");
    // 다음 바퀴(30초 뒤) — 다시 부르고 이번에는 받는다(실패한 로그 통계도 5분을 기다리지 않는다)
    handlers[path] = { "/watch/rules": () => envelope(observeWatchRulesData()), "/monitors": () => envelope(alertMonitorsData()), "/logs/stats": () => envelope(observeLogStatsData()) }[path];
    vi.setSystemTime(clock + 30_000);
    const next = await round();
    expect(countOf(path)).toBe(2);
    expect(next.watch[sourceOf[path]].ok).toBe(true);
  });

  it("시간 초과(/monitors 가 답하지 않음) — 기한 안에 지도가 오고 그것만 timeout · 다음 바퀴에 다시 부른다", async () => {
    handlers["/monitors"] = (_url, init) => hangUntilAborted(init);
    const started = performance.now();
    const view = await round();
    expect(performance.now() - started).toBeLessThan(7_000);
    expect(view.watch.monitors).toEqual({ ok: false, reason: "timeout", status: null });
    expect(view.watch.rules.ok && view.watch.logHours.ok).toBe(true);
    expect(view.edges.length).toBe(chatMapEdges().length);
    expect(linesWith("monitors")).toHaveLength(1);
    handlers["/monitors"] = () => envelope(alertMonitorsData());
    vi.setSystemTime(clock + 30_000);
    expect((await round()).watch.monitors.ok).toBe(true);
  }, 15_000);

  it("셋 다 실패해도 지도는 뜬다 — 대조: 통신 지도가 실패하면 그 실패가 온다", async () => {
    for (const path of WATCH_PATHS) handlers[path] = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);
    const view = await round();
    expect([view.watch.rules.ok, view.watch.monitors.ok, view.watch.logHours.ok]).toEqual([false, false, false]);
    expect(view.edges.length).toBe(chatMapEdges().length);
    vi.stubEnv("OBSERVE_SECRET", "wrong-secret");
    defaultTrafficMapHub().clear();
    const failed = await defaultTrafficMapHub().snapshot("5m");
    expect(failed.map.ok).toBe(false);
  });

  it("알림 서버의 설정이 비면 /monitors 를 부르지 않고 그것만 설정 없음", async () => {
    vi.stubEnv("ALERT_SECRET", "");
    const view = await round();
    expect(countOf("/monitors")).toBe(0);
    expect(view.watch.monitors).toEqual({ ok: false, reason: "not_configured", status: null });
    expect(view.watch.rules.ok).toBe(true);
  });
});
