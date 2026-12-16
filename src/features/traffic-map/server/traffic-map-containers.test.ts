/** 통신 지도의 바퀴가 함께 받는 컨테이너(관측 서버 `GET /metrics/latest`) — 명세 traffic-map-flow 2절 task 02 의 `자원 지표가 없어도 지도는 뜬다`.
 * 서버 쪽 진입(허브의 조회 · SSE 흐름)을 거친다: 자원 지표가 실패 · 시간 초과 · 꼴 틀림 · 연결 실패여도 통신 지도의 사건은 ok 이고 선이 그대로 실린다 ·
 * 받지 못한 까닭만 실린다 · 다음 바퀴에 받으면 다시 실린다(갱신이 막히지 않는다) · 받으면 compose 프로젝트까지 실려 그림의 묶음이 된다.
 * 전역 fetch 를 가짜 관측 서버로 바꾼다(`/traffic/map` 은 실제 규칙 흉내 · `/metrics/latest` 는 사례마다). */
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
import type { TrafficDependencyHub } from "@/features/traffic-map/lib/traffic-dependency-hub";
import type { TrafficMapEvent } from "@/features/traffic-map/lib/traffic-map-hub";
import { chatMapEdges, createFakeObserveMap, fakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import { buildTrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import { PRODUCTION_CONTAINERS } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import { defaultTrafficMapHub, trafficStreamResponse } from "@/features/traffic-map/server/traffic-map";
import {
  FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, createRoutedFetch, hangUntilAborted, jsonBody, textResponse, type RoutedFetchHandler,
} from "@/shared/lib/upstream-test-fakes";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";

let metricsHandler: RoutedFetchHandler;
const observe = createFakeObserveMap({ edges: chatMapEdges(), servers: [fakeMapServer()] });
const upstreamFetch = createRoutedFetch((url, init) => {
  if (url.origin !== new URL(FAKE_OBSERVE_URL).origin) throw new Error(`unexpected upstream ${url.hostname}`);
  if (url.pathname === "/metrics/latest") return metricsHandler(url, init);
  return observe.handler(url, init);
});

const logged: string[] = [];

/** 운영의 컨테이너 31(이름 · 프로젝트 · 상태)을 관측 서버 `/metrics/latest` 의 꼴로. */
function productionLatestBody(): Response {
  return observeLatestBody(PRODUCTION_CONTAINERS.map((entry) => observeLatestServer(entry.server, {
    containers: entry.containers.map((container) => observeContainer({ name: container.name, series_name: container.name, project: container.project, state: container.state })),
  })));
}

async function freshSnapshot(): Promise<TrafficMapEvent> {
  defaultTrafficMapHub().clear();
  return defaultTrafficMapHub().snapshot("5m");
}

function mapOf(event: TrafficMapEvent): TrafficMapView {
  expect(event.map.ok, "통신 지도 자체는 읽혀야 한다").toBe(true);
  return (event.map as { ok: true; value: TrafficMapView }).value;
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("OBSERVE_URL", FAKE_OBSERVE_URL);
  vi.stubEnv("OBSERVE_SECRET", FAKE_OBSERVE_SECRET);
  vi.stubEnv("LOG_REDIS_URL", "");
  navigation.cookieValues.clear();
  navigation.cookieValues.set(SESSION_COOKIE_NAME, issueSessionToken(FAKE_SIGNING_KEY, Date.now() - 60_000));
  metricsHandler = () => productionLatestBody();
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("자원 지표를 받으면 — 컨테이너가 지도의 사건에 실린다", () => {
  it("운영의 31 — 서버 · 이름 · compose 프로젝트 · 상태가 실리고 그림의 묶음이 된다 · 받은 시각이 있다", async () => {
    const before = Date.now();
    const view = mapOf(await freshSnapshot());
    expect(view.containers.ok).toBe(true);
    if (!view.containers.ok) return;
    expect(Date.parse(view.containers.readAt)).toBeGreaterThanOrEqual(before - 1);
    const received = view.containers.servers.flatMap((server) => (server.containers ?? []).map((container) => `${server.server}|${container.name}|${container.project}|${container.state}`)).sort();
    const expected = PRODUCTION_CONTAINERS.flatMap((entry) => entry.containers.map((container) => `${entry.server}|${container.name}|${container.project}|${container.state}`)).sort();
    expect(received).toEqual(expected);
    expect(received).toHaveLength(31);
    // 프로젝트가 실렸기에 그 밖이 아닌 묶음으로 든다(프로젝트를 버리면 모두 그 밖)
    const groups = buildTrafficServerMap(view).boxes.find((box) => box.server === "ci-agent-158")!.groups.map((group) => group.service);
    expect(groups).toEqual(["backend", "observe", "ci-agent", null]);
    expect(view.edges.length).toBe(chatMapEdges().length);
    expect(logged.filter((line) => line.includes("cell=containers"))).toHaveLength(0);
  });

  it("자원 지표의 서버 · 컨테이너 이름 속 IPv4 는 가려져 실린다", async () => {
    metricsHandler = () => observeLatestBody([observeLatestServer("10.0.0.5", {
      containers: [observeContainer({ name: "proxy-192.168.0.7", series_name: "proxy", project: "study-note-deploy-system-front", state: "running" })],
    })]);
    const view = mapOf(await freshSnapshot());
    expect(JSON.stringify(view.containers)).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
    // 대조: 받은 서버 · 컨테이너는 하나씩 실려 있다(지워서 통과한 것이 아니다)
    expect(view.containers.ok && view.containers.servers.map((server) => [server.server, server.containers?.map((container) => container.name)])).toEqual([["(주소)", ["proxy-(주소)"]]]);
  });
});

describe("자원 지표가 없어도 지도는 뜬다", () => {
  const failures: [string, RoutedFetchHandler, string][] = [
    ["503", () => jsonBody({ success: false, error: { code: "query_failed" } }, 503), "unavailable"],
    ["500", () => textResponse("boom", 500), "bad_status"],
    ["JSON 이 아님", () => textResponse("<html>not json</html>"), "unparseable"],
    ["꼴 틀림(servers 가 배열이 아님)", () => jsonBody({ success: true, data: { servers: { server: "ci-agent-9" } } }), "unparseable"],
    ["연결 실패(던짐)", () => Promise.reject(new TypeError("fetch failed")), "unreachable"],
  ];
  it.each(failures)("%s — 통신 지도는 ok · 선이 모두 · 까닭만 실린다 · 로그 1줄(cell=containers)", async (_label, handler, reason) => {
    metricsHandler = handler;
    const view = mapOf(await freshSnapshot());
    expect(view.containers).toEqual({ ok: false, reason });
    expect(view.edges.map((edge) => `${edge.caller}→${edge.service}:${edge.trafficClass}`).sort())
      .toEqual(chatMapEdges().map((edge) => `${edge.caller}→${edge.service}:${edge.trafficClass}`).sort());
    const map = buildTrafficServerMap(view);
    expect(map.containersFailure).toBe(reason);
    expect(map.boxes.length).toBeGreaterThan(0);
    expect(logged.filter((line) => line.includes("cell=containers"))).toHaveLength(1);
  });

  it("시간 초과 — 자원 지표가 답하지 않아도 통신 지도의 사건은 기한(5초) 안에 온다 · 까닭은 timeout", async () => {
    metricsHandler = (_url, init) => hangUntilAborted(init);
    const started = Date.now();
    const view = mapOf(await freshSnapshot());
    const took = Date.now() - started;
    expect(view.containers).toEqual({ ok: false, reason: "timeout" });
    expect(view.edges.length).toBe(chatMapEdges().length);
    expect(took).toBeLessThan(7_000);
  }, 12_000);

  it("다음 바퀴에 받으면 다시 실린다 — 한 번의 실패가 갱신을 막지 않는다", async () => {
    metricsHandler = () => jsonBody({ success: false, error: { code: "query_failed" } }, 503);
    expect(mapOf(await freshSnapshot()).containers.ok).toBe(false);
    metricsHandler = () => productionLatestBody();
    const second = await freshSnapshot();
    expect(mapOf(second).containers.ok).toBe(true);
    expect(upstreamFetch.mock.calls.filter(([input]) => new URL(String(input)).pathname === "/metrics/latest")).toHaveLength(2);
  });

  it("SSE 흐름 — 자원 지표가 실패해도 event: map 이 ok 로 온다(대조: 통신 지도가 실패하면 그 실패가 온다)", async () => {
    metricsHandler = () => jsonBody({ success: false, error: { code: "query_failed" } }, 503);
    const quietDependencies: TrafficDependencyHub = { subscribe: () => () => {}, snapshot: () => null, stop: () => {} };
    const readEvent = async () => {
      const controller = new AbortController();
      const response = await trafficStreamResponse(new Request(new URL("/api/traffic/stream", FAKE_ORIGIN), {
        method: "GET", headers: { origin: FAKE_ORIGIN, accept: "text/event-stream" }, signal: controller.signal,
      }), { dependencyHub: quietDependencies });
      const stream = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const deadline = Date.now() + 2_000;
      while (!/^event: map\n.*\ndata: .*\n\n/ms.test(text) && Date.now() < deadline) {
        const chunk = await stream.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      await stream.cancel().catch(() => undefined);
      return JSON.parse(/^data: (.*)$/m.exec(text.slice(text.indexOf("event: map")))![1]) as TrafficMapEvent;
    };
    const event = await readEvent();
    expect(event.map.ok).toBe(true);
    expect(mapOf(event).containers).toEqual({ ok: false, reason: "unavailable" });
    // 대조: 같은 길에서 통신 지도가 실패하면 사건의 map 이 실패다(위의 ok 가 늘 ok 인 장치가 아니다)
    defaultTrafficMapHub().clear();
    vi.stubEnv("OBSERVE_SECRET", "wrong-secret");
    const failed = await readEvent();
    expect(failed.map.ok).toBe(false);
  });
});
