/** 감시의 표시 — 화면 모델(traffic-watch-coverage). 명세 traffic-map-flow 2절 task 03b 의 표에서 출발한다.
 * 기대값은 명세와 조사(log.md 12-13 20:37)에서 옮긴 것이다: 로그를 보내는 앱 = front-app · backend-app · llm-wrapper · admin-app · ci-cd-master · ci-cd-agent /
 * 통신을 읽는 것 = nginx 여섯 + ci-cd-master · ci-cd-agent(`.164` 의 llm-nginx · ci-cd-agent 는 못 읽음) / 헬스 감시 13 의 직접 · 간접 · 없음.
 * 명세 watch-gaps 2절 task 04 로 바뀐 기대값: 로그를 보내는 앱에 observe-app(경고 이상만) · alert-app · claude-runner · runner-app · backend-redis-aof-rewrite(실패할 때만) ·
 * 구성 요소로 보는 컨테이너(DB · Redis · 검색 엔진 · 임베딩 · ollama)는 간접이 아니라 구성 요소로 직접 · alert-app 은 엣지 감시자 · 판으로 더하는 alert-proxy 는 운영의 목록에 아직 없다.
 * 화면 모델은 실제 길로 만든다(가짜 응답 → 서버 쪽 해석 → buildTrafficMapView → buildTrafficServerMap → buildTrafficWatchCoverage). */
import { describe, expect, it } from "vitest";
import { formatBytes, formatPercent } from "@/features/resources/lib/resource-format";
import type { DependencyLine } from "@/features/traffic-map/lib/dependency-lines";
import { buildTrafficServerMap, type ServerBox, type TrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import { PRODUCTION_CONTAINERS } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import {
  HEALTH_MONITOR_CONTAINERS, LOG_SENDING_CONTAINERS, TRAFFIC_READ_CONTAINERS, buildTrafficWatchCoverage, containerWatchDetails, groupWatchDetails, serverRuleFiringText,
  type ContainerWatch, type TrafficWatchCoverage, type WatchDetails,
} from "@/features/traffic-map/lib/traffic-watch-coverage";
import {
  PRODUCTION_MONITOR_NAMES, WATCH_NOW_ISO, alertMonitorsData, envelope, observeLogStatsData, observeResourceRules, observeWatchRulesData, productionLogSilentServices,
  productionWatchContainers, productionWatchMapServers, productionWatchView, watchViewOf, readWatchSnapshot,
} from "@/features/traffic-map/lib/traffic-watch-test-fakes";
import type { FakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import { jsonBody } from "@/shared/lib/upstream-test-fakes";

interface Built {
  view: TrafficMapView;
  map: TrafficServerMap;
  coverage: TrafficWatchCoverage;
}

function built(view: TrafficMapView): Built {
  const map = buildTrafficServerMap(view);
  return { view, map, coverage: buildTrafficWatchCoverage(map, view, WATCH_NOW_ISO) };
}

function watchOf(coverage: TrafficWatchCoverage, key: string): ContainerWatch {
  const watch = coverage.containers.get(key);
  expect(watch, `${key} 의 감시가 없다`).toBeDefined();
  return watch!;
}

/** 칩 하나의 갈래 넷 + 헬스의 상태 + 자원뿐 — 표의 한 줄. */
function lineOf(watch: ContainerWatch): string {
  return [watch.resource.state, watch.log.state, watch.traffic.state, watch.health.relation, watch.health.status ?? "-", watch.onlyResource ? "자원뿐" : ""].join("|");
}

function boxOf(map: TrafficServerMap, server: string): ServerBox {
  const box = map.boxes.find((candidate) => candidate.server === server);
  expect(box, `${server} 상자`).toBeDefined();
  return box!;
}

function details({ view, map, coverage }: Built, server: string, name: string, dependencies: readonly DependencyLine[] | null = null): WatchDetails {
  const box = boxOf(map, server);
  const chip = box.groups.flatMap((group) => group.containers ?? []).find((candidate) => candidate.name === name);
  expect(chip, `${server}/${name} 칩`).toBeDefined();
  const result = containerWatchDetails({ view, box, chip: chip!, coverage, dependencies });
  expect(result).not.toBeNull();
  return result!;
}

/** 자세히 보기의 한 절의 줄들 — "이름: 값". */
function sectionRows(detail: WatchDetails, title: string): string[] {
  const section = detail.sections.find((candidate) => candidate.title === title);
  expect(section, `절 ${title} — 있는 절: ${detail.sections.map((candidate) => candidate.title).join(", ")}`).toBeDefined();
  return section!.rows.map((row) => `${row.label}: ${row.value}`);
}

function rowValue(detail: WatchDetails, title: string, label: string): string {
  const row = detail.sections.find((candidate) => candidate.title === title)?.rows.find((candidate) => candidate.label === label);
  expect(row, `${title} 의 ${label}`).toBeDefined();
  return row!.value;
}

/** 운영과 같은 모습에서 컨테이너마다 갈래 넷의 값(명세 · 조사에서 옮긴 기대값 — 구현에서 옮기지 않았다).
 * 자원|로그|통신|헬스의 관계|헬스의 상태|자원뿐. 쉬는 자리 여섯: admin-app-green · alert-app-blue · backend-app-green · front-app-green · llm-wrapper-green · observe-app-blue. */
const PRODUCTION_EXPECTED: Readonly<Record<string, string>> = {
  "ci-agent-158/backend-app-blue": "in|recent|not_target|direct|up|",
  "ci-agent-158/backend-app-green": "in|active_slot|not_target|active_slot|up|",
  "ci-agent-158/backend-embedding": "in|not_sending|not_target|component|up|",
  "ci-agent-158/backend-es": "in|not_sending|not_target|component|up|",
  "ci-agent-158/backend-nginx": "in|not_sending|read|indirect|up|",
  "ci-agent-158/backend-postgres": "in|not_sending|not_target|component|up|",
  "ci-agent-158/backend-redis": "in|not_sending|not_target|component|up|",
  "ci-agent-158/backend-redis-aof-rewrite": "in|rare_quiet|not_target|none|-|",
  "ci-agent-158/ci-cd-agent": "in|recent|read|direct|up|",
  "ci-agent-158/claude-runner": "in|quiet|not_target|direct|up|",
  "ci-agent-158/observe-app-blue": "in|active_slot|not_target|active_slot|up|",
  "ci-agent-158/observe-app-green": "in|rare_quiet|not_target|direct|up|",
  "ci-agent-158/observe-nginx": "in|not_sending|read|indirect|up|",
  "ci-agent-158/observe-postgres": "in|not_sending|not_target|component|up|",
  "ci-agent-158/runner-app": "in|quiet|not_target|direct|up|",
  "ci-agent-164/ci-cd-agent": "in|recent|unreadable|direct|up|",
  "ci-agent-164/llm-nginx": "in|not_sending|unreadable|indirect|up|",
  "ci-agent-164/llm-ollama": "in|not_sending|not_target|component|up|",
  "ci-agent-164/llm-wrapper-blue": "in|recent|not_target|direct|up|",
  "ci-agent-164/llm-wrapper-green": "in|active_slot|not_target|active_slot|up|",
  "ci-agent-9/admin-app-blue": "in|recent|not_target|direct|up|",
  "ci-agent-9/admin-app-green": "in|active_slot|not_target|active_slot|up|",
  "ci-agent-9/admin-nginx": "in|not_sending|read|indirect|up|",
  "ci-agent-9/alert-app-blue": "in|active_slot|not_target|active_slot|-|",
  "ci-agent-9/alert-app-green": "in|quiet|not_target|edge_watchdog|-|",
  "ci-agent-9/alert-nginx": "in|not_sending|read|none|-|",
  "ci-agent-9/ci-cd-agent": "in|recent|read|direct|up|",
  "ci-agent-9/ci-cd-master": "in|recent|read|direct|up|",
  "ci-agent-9/front-app-blue": "in|recent|not_target|direct|up|",
  "ci-agent-9/front-app-green": "in|active_slot|not_target|active_slot|up|",
  "ci-agent-9/front-nginx": "in|not_sending|read|indirect|up|",
};

describe("칩에 감시의 갈래를 표시한다", () => {
  it("칩에 감시의 갈래를 표시한다 - 운영 31개 · 감시 13 모두 정상 · 로그 · 통신의 정상 응답에서 컨테이너마다 갈래 넷의 값", async () => {
    const { coverage } = built(await productionWatchView());
    const received = Object.fromEntries([...coverage.containers].map(([key, watch]) => [key, lineOf(watch)]));
    expect(Object.keys(received)).toHaveLength(31);
    expect(received).toEqual(PRODUCTION_EXPECTED);
    // 칩마다 표시 넷이 자원 · 로그 · 통신 · 헬스의 차례로
    for (const watch of coverage.containers.values()) expect(watch.facets.map((facet) => facet.facet)).toEqual(["resource", "log", "traffic", "health"]);
    expect(coverage.unmatchedMonitors).toEqual([]);
  });

  it("칩에 감시의 갈래를 표시한다 - 로그를 보내는 컨테이너는 그 서비스 이름으로 이어진다(배포 에이전트는 그 서버의 이름)", async () => {
    const { coverage } = built(await productionWatchView());
    const services = Object.fromEntries([...coverage.containers].filter(([, watch]) => watch.log.service !== null).map(([key, watch]) => [key, watch.log.service]));
    expect(services).toEqual({
      "ci-agent-158/backend-app-blue": "backend", "ci-agent-158/backend-app-green": "backend", "ci-agent-158/ci-cd-agent": "ci-agent-158",
      "ci-agent-164/ci-cd-agent": "ci-agent-164", "ci-agent-164/llm-wrapper-blue": "llm-wrapper", "ci-agent-164/llm-wrapper-green": "llm-wrapper",
      "ci-agent-9/admin-app-blue": "admin", "ci-agent-9/admin-app-green": "admin", "ci-agent-9/ci-cd-agent": "ci-agent-9", "ci-agent-9/ci-cd-master": "ci-master",
      "ci-agent-9/front-app-blue": "front", "ci-agent-9/front-app-green": "front",
      "ci-agent-158/observe-app-blue": "observe", "ci-agent-158/observe-app-green": "observe", "ci-agent-9/alert-app-blue": "alert", "ci-agent-9/alert-app-green": "alert",
      "ci-agent-158/claude-runner": "claude-runner", "ci-agent-158/runner-app": "practice-runner", "ci-agent-158/backend-redis-aof-rewrite": "redis-aof-rewrite",
    });
  });

  it("칩에 감시의 갈래를 표시한다 - 갈래마다의 상태가 모두 나온다(자원 들어옴 / 오래됨 · 로그 최근 / 안 들어옴 / 보내지 않음 · 통신 읽음 / 못 읽음 / 대상 아님)", async () => {
    // .164 는 70분 전 값 · admin 의 로그가 통계에 없다 · front 의 무소식 감시는 마지막 수신이 3시간 전
    const services = productionLogSilentServices().map((line) => (line.service === "front" ? { ...line, last_received_at: "2026-11-25T01:10:00.000Z" } : line));
    const view = await productionWatchView(
      { rules: () => envelope(observeWatchRulesData({ services })), logs: () => envelope(observeLogStatsData(["front", "backend", "llm-wrapper", "ci-master", "ci-agent-9", "ci-agent-158", "ci-agent-164"])) },
      productionWatchContainers({ staleServers: ["ci-agent-164"] }),
    );
    const { coverage } = built(view);
    const state = (key: string) => watchOf(coverage, key);
    expect(state("ci-agent-158/backend-app-blue").resource.state).toBe("in");
    expect(state("ci-agent-164/llm-wrapper-blue").resource.state).toBe("stale");
    expect(state("ci-agent-158/backend-app-blue").log.state).toBe("recent");
    // admin 은 무소식 감시의 대상이 아니다 — 통계에 없어도 안 들어옴(문제)이 아니라 조용함
    expect(state("ci-agent-9/admin-app-blue").log.state).toBe("quiet");
    expect(state("ci-agent-9/front-app-blue").log.state).toBe("absent");
    expect(state("ci-agent-158/backend-es").log.state).toBe("not_sending");
    expect(state("ci-agent-9/front-nginx").traffic.state).toBe("read");
    expect(state("ci-agent-164/llm-nginx").traffic.state).toBe("unreadable");
    expect(state("ci-agent-158/backend-app-blue").traffic.state).toBe("not_target");
    // 상태마다 표시의 글자(모양)와 글이 서로 다르다 — 색 없이도 갈린다
    const facet = (key: string, index: number) => state(key).facets[index];
    const resourceFacets = [facet("ci-agent-158/backend-app-blue", 0), facet("ci-agent-164/llm-wrapper-blue", 0)];
    const logFacets = [facet("ci-agent-158/backend-app-blue", 1), facet("ci-agent-9/front-app-blue", 1), facet("ci-agent-158/backend-es", 1), facet("ci-agent-9/admin-app-blue", 1)];
    const trafficFacets = [facet("ci-agent-9/front-nginx", 2), facet("ci-agent-164/llm-nginx", 2), facet("ci-agent-158/backend-app-blue", 2)];
    for (const group of [resourceFacets, logFacets, trafficFacets]) {
      expect(new Set(group.map((entry) => entry.glyph)).size, JSON.stringify(group)).toBe(group.length);
      expect(new Set(group.map((entry) => entry.text)).size).toBe(group.length);
    }
    expect(facet("ci-agent-9/front-app-blue", 1).tone).toBe("problem");
    expect(facet("ci-agent-164/llm-nginx", 2).tone).toBe("problem");
    expect(facet("ci-agent-164/llm-wrapper-blue", 0).tone).not.toBe("ok");
  });
});

describe("통신 수집이 밀린 서버의 칩은 읽음으로 보이지 않는다", () => {
  const servers = (overrides: Partial<FakeMapServer>) => productionWatchMapServers().map((server) => (server.server === "ci-agent-9" ? { ...server, ...overrides } : server));
  const viewWith = async (overrides: Partial<FakeMapServer>) => built(watchViewOf(productionWatchContainers(), await readWatchSnapshot(), servers(overrides)));

  it("통신 수집이 밀린 서버의 칩은 읽음으로 보이지 않는다 - 수신 지연 · 읽은 적 없음이면 그 서버의 읽는 대상 칩은 모름 · 자세히 보기도 같은 뜻", async () => {
    for (const overrides of [{ receiveDelayed: true, readProgressMilliseconds: null }, { receiveDelayed: true }, { readProgressMilliseconds: null }]) {
      const result = await viewWith(overrides);
      for (const name of ["front-nginx", "admin-nginx", "alert-nginx", "ci-cd-master", "ci-cd-agent"]) {
        const watch = watchOf(result.coverage, `ci-agent-9/${name}`);
        expect(watch.traffic.state, `${name} ${JSON.stringify(overrides)}`).not.toBe("read");
        expect(watch.facets[2].tone, name).toBe("unknown");
        expect(watch.facets[2].text, name).toContain("밀림");
        expect(rowValue(details(result, "ci-agent-9", name), "통신", "접속 기록"), name).not.toMatch(/^읽음/);
      }
      // 다른 서버의 칩은 그대로 읽음 · 읽는 대상이 아닌 칩은 그대로 대상 아님
      expect(watchOf(result.coverage, "ci-agent-158/backend-nginx").traffic.state).toBe("read");
      expect(watchOf(result.coverage, "ci-agent-9/front-app-blue").traffic.state).toBe("not_target");
    }
    // 대조: 밀리지 않았으면 읽음
    expect(watchOf((await viewWith({})).coverage, "ci-agent-9/front-nginx").traffic.state).toBe("read");
  });

  it("통신 수집이 밀린 서버의 칩은 읽음으로 보이지 않는다 - 못 읽음으로 온 컨테이너는 밀렸어도 못 읽음", async () => {
    const result = built(watchViewOf(productionWatchContainers(), await readWatchSnapshot(),
      productionWatchMapServers().map((server) => (server.server === "ci-agent-164" ? { ...server, receiveDelayed: true } : server))));
    expect(watchOf(result.coverage, "ci-agent-164/llm-nginx").traffic.state).toBe("unreadable");
    expect(watchOf(result.coverage, "ci-agent-164/llm-nginx").facets[2].tone).toBe("problem");
  });
});

describe("무소식 감시 대상이 아닌 서비스의 조용함은 문제로 그리지 않는다", () => {
  // 시 단위 통계의 마지막 시간대가 01:00Z(끝 02:00Z — 화면의 지금 04:10:05Z 에서 2시간 넘게 지남)
  const quietHours = (services: readonly string[]) => envelope({
    counts: services.map((service) => ({ hour: "2026-11-25T01:00:00Z", service, level: "info", count: 4 })), from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z",
  });

  it("무소식 감시 대상이 아닌 서비스의 조용함은 문제로 그리지 않는다 - admin · llm-wrapper · ci-master · ci-agent-N 은 중립의 조용함 · 자세히 보기의 마지막 수신도 문제의 색이 아니다", async () => {
    const result = built(await productionWatchView({ logs: () => quietHours(["admin", "llm-wrapper", "ci-master", "ci-agent-9", "ci-agent-158", "ci-agent-164", "front", "backend"]) }));
    for (const key of ["ci-agent-9/admin-app-blue", "ci-agent-164/llm-wrapper-blue", "ci-agent-9/ci-cd-master", "ci-agent-9/ci-cd-agent", "ci-agent-158/ci-cd-agent", "ci-agent-164/ci-cd-agent"]) {
      const watch = watchOf(result.coverage, key);
      expect(watch.log.state, key).toBe("quiet");
      expect(watch.facets[1].tone, key).toBe("neutral");
      expect(watch.facets[1].glyph, key).not.toMatch(/^[–✕✓]$/);
      expect(watch.facets[1].text, key).toContain("무소식 감시 대상 아님");
    }
    const admin = details(result, "ci-agent-9", "admin-app-blue");
    const lastReceived = admin.sections.find((section) => section.title === "로그")!.rows.find((row) => row.label === "마지막 수신")!;
    expect(lastReceived.tone).not.toBe("problem");
    expect(lastReceived.value).toBe("2026-11-25 10:00:00 시간대(시 단위 통계)");
    // 통계에 아예 없어도 같다(대상이 아닌 서비스)
    const none = built(await productionWatchView({ logs: () => quietHours(["front", "backend"]) }));
    expect(watchOf(none.coverage, "ci-agent-9/admin-app-blue").log.state).toBe("quiet");
    // "보내지 않는 컨테이너"와 글자가 다르다
    expect(watchOf(none.coverage, "ci-agent-9/admin-app-blue").facets[1].glyph).not.toBe(watchOf(none.coverage, "ci-agent-158/backend-es").facets[1].glyph);
  });

  it("무소식 감시 대상이 아닌 서비스의 조용함은 문제로 그리지 않는다 - 대조: 무소식 감시의 대상(backend · front)은 관측 서버의 판정 · 마지막 수신을 따른다", async () => {
    const services = productionLogSilentServices().map((line) => (line.service === "front" ? { ...line, firing: true, since: "2026-11-25T03:30:00.000Z", last_received_at: "2026-11-25T01:10:00.000Z" } : line));
    const result = built(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ services })), logs: () => quietHours(["admin", "front", "backend"]) }));
    expect(watchOf(result.coverage, "ci-agent-9/front-app-blue").log.state).toBe("absent");
    expect(watchOf(result.coverage, "ci-agent-9/front-app-blue").facets[1].tone).toBe("problem");
    expect(watchOf(result.coverage, "ci-agent-158/backend-app-blue").log.state).toBe("recent");
    // "전체" 감시(log_silent.all)가 있어도 개별 서비스의 대상으로 치지 않는다
    expect(watchOf(result.coverage, "ci-agent-9/admin-app-blue").log.state).toBe("quiet");
  });
});

describe("감시 규칙을 받지 못했으면 조용한 서비스를 문제로 단정하지 않는다", () => {
  const quietHours = (services: readonly string[]) => () => envelope({
    counts: services.map((service) => ({ hour: "2026-11-25T01:00:00Z", service, level: "info", count: 4 })), from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z",
  });
  const rulesFailed = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);

  it("감시 규칙을 받지 못했으면 조용한 서비스를 문제로 단정하지 않는다 - /watch/rules 503 · 최근 2시간의 통계에 없는 admin 은 모름의 결 · 대상인지 받지 못함의 글 · 자세히 보기도 같은 뜻", async () => {
    const result = built(await productionWatchView({ rules: rulesFailed, logs: quietHours(["front"]) }));
    for (const key of ["ci-agent-9/admin-app-blue", "ci-agent-9/ci-cd-master", "ci-agent-158/backend-app-blue"]) {
      const facet = watchOf(result.coverage, key).facets[1];
      expect(facet.tone, key).toBe("unknown");
      expect(facet.glyph, key).toBe("?");
      expect(facet.text, key).toBe("로그 최근 2시간에 없음 · 무소식 감시의 대상인지 받지 못함");
    }
    const admin = details(result, "ci-agent-9", "admin-app-blue");
    const rows = admin.sections.find((section) => section.title === "로그")!.rows;
    expect(rows.find((row) => row.label === "마지막 수신")!.tone).toBe("unknown");
    expect(rows.find((row) => row.label === "마지막 수신")!.value).toBe("최근 24시간 동안 없음");
    expect(rows.find((row) => row.label === "무소식 감시")).toMatchObject({ value: "받지 못함(서버 일시 장애 · HTTP 503)", tone: "unknown" });
    for (const row of rows) expect(row.tone, row.label).not.toBe("problem");
    // 규칙을 받지 못해도 최근에 들어온 서비스는 들어옴
    const recent = built(await productionWatchView({ rules: rulesFailed }));
    expect(watchOf(recent.coverage, "ci-agent-9/admin-app-blue").log.state).toBe("recent");
  });

  it("감시 규칙을 받지 못했으면 조용한 서비스를 문제로 단정하지 않는다 - 대조: 규칙을 받았으면 대상인 서비스는 안 들어옴 · 대상이 아닌 서비스는 조용함", async () => {
    const services = productionLogSilentServices().map((line) => ({ ...line, last_received_at: "2026-11-25T01:10:00.000Z" }));
    const result = built(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ services })), logs: quietHours(["front"]) }));
    expect(watchOf(result.coverage, "ci-agent-158/backend-app-blue").facets[1]).toMatchObject({ glyph: "✕", tone: "problem" });
    expect(watchOf(result.coverage, "ci-agent-9/admin-app-blue").facets[1]).toMatchObject({ glyph: "조", tone: "neutral" });
  });
});

describe("전체 무소식 감시가 발화 중이면 조용한 서비스를 가리지 않는다", () => {
  // admin · ci-master · ci-agent-N 은 최근 2시간의 통계에 없다(front 만 01:00Z) · backend · front 는 서비스마다의 감시가 최근 수신을 준다
  const quietHours = () => envelope({
    counts: [{ hour: "2026-11-25T01:00:00Z", service: "front", level: "info", count: 4 }], from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z",
  });
  const allLine = (firing: boolean | null) => ({ threshold_ms: 900_000, firing, since: firing === true ? "2026-11-25T03:50:00.000Z" : null, last_received_at: "2026-11-25T03:35:00.000Z" });

  it("전체 무소식 감시가 발화 중이면 조용한 서비스를 가리지 않는다 - 판정 중 · all 발화 → 대상이 아닌 조용한 서비스는 안 들어옴(문제) · 글에 전체 감시 · 자세히 보기에 그 줄", async () => {
    const result = built(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ all: allLine(true) })), logs: quietHours }));
    for (const key of ["ci-agent-9/admin-app-blue", "ci-agent-9/ci-cd-master", "ci-agent-164/llm-wrapper-blue", "ci-agent-158/ci-cd-agent"]) {
      const facet = watchOf(result.coverage, key).facets[1];
      expect(facet.glyph, key).toBe("✕");
      expect(facet.tone, key).toBe("problem");
      expect(facet.text, key).toBe("로그를 보내는 대상인데 안 들어옴 · 전체 무소식 감시 발화 중");
    }
    // 최근에 들어온 서비스는 그대로 들어옴 · 로그를 보내지 않는 컨테이너는 그대로
    expect(watchOf(result.coverage, "ci-agent-158/backend-app-blue").facets[1]).toMatchObject({ glyph: "✓", tone: "ok" });
    expect(watchOf(result.coverage, "ci-agent-158/backend-es").log.state).toBe("not_sending");
    const rows = details(result, "ci-agent-9", "admin-app-blue").sections.find((section) => section.title === "로그")!.rows;
    expect(rows.find((row) => row.label === "마지막 수신")!.tone).toBe("problem");
    expect(rows.find((row) => row.label === "전체 무소식 감시")).toMatchObject({ value: "발화 중 · 2026-11-25 12:50:00부터", tone: "problem" });
  });

  it("전체 무소식 감시가 발화 중이면 조용한 서비스를 가리지 않는다 - 대조: 보류된 판정의 발화 · 발화 아님 · 판정한 적 없음이면 조용함 그대로", async () => {
    const cases = [
      { name: "보류", rules: observeWatchRulesData({ judging: false, all: allLine(true) }) },
      { name: "오래된 판정", rules: observeWatchRulesData({ lastJudgedAt: "2026-11-25T04:00:00.000Z", all: allLine(true) }) },
      { name: "발화 아님", rules: observeWatchRulesData({ all: allLine(false) }) },
      { name: "판정한 적 없음", rules: observeWatchRulesData({ all: allLine(null) }) },
      { name: "전체 감시 없음", rules: observeWatchRulesData({ all: null }) },
    ];
    for (const { name, rules } of cases) {
      const result = built(await productionWatchView({ rules: () => envelope(rules), logs: quietHours }));
      expect(watchOf(result.coverage, "ci-agent-9/admin-app-blue").facets[1], name).toMatchObject({ glyph: "조", tone: "neutral" });
      const rows = details(result, "ci-agent-9", "admin-app-blue").sections.find((section) => section.title === "로그")!.rows;
      expect(rows.some((row) => row.label === "전체 무소식 감시"), name).toBe(false);
    }
  });
});

describe("헬스 감시를 직접 간접 없음으로 가른다", () => {
  it("헬스 감시를 직접 간접 없음으로 가른다 - 직접은 앱 · 간접은 구성 요소와 거쳐 가는 nginx · 없음은 alert 쪽", async () => {
    const { coverage } = built(await productionWatchView());
    const byRelation = (relation: string) => [...coverage.containers.values()].filter((watch) => watch.health.relation === relation).map((watch) => watch.key).sort();
    expect(byRelation("direct")).toEqual([
      "ci-agent-158/backend-app-blue", "ci-agent-158/ci-cd-agent", "ci-agent-158/claude-runner", "ci-agent-158/observe-app-green", "ci-agent-158/runner-app",
      "ci-agent-164/ci-cd-agent", "ci-agent-164/llm-wrapper-blue",
      "ci-agent-9/admin-app-blue", "ci-agent-9/ci-cd-agent", "ci-agent-9/ci-cd-master", "ci-agent-9/front-app-blue",
    ]);
    expect(byRelation("component")).toEqual([
      "ci-agent-158/backend-embedding", "ci-agent-158/backend-es", "ci-agent-158/backend-postgres", "ci-agent-158/backend-redis",
      "ci-agent-158/observe-postgres", "ci-agent-164/llm-ollama",
    ]);
    expect(byRelation("indirect")).toEqual([
      "ci-agent-158/backend-nginx", "ci-agent-158/observe-nginx", "ci-agent-164/llm-nginx", "ci-agent-9/admin-nginx", "ci-agent-9/front-nginx",
    ]);
    expect(byRelation("edge_watchdog")).toEqual(["ci-agent-9/alert-app-green"]);
    expect(byRelation("none")).toEqual(["ci-agent-158/backend-redis-aof-rewrite", "ci-agent-9/alert-nginx"]);
    // 감시마다 이어진 컨테이너와 그 관계 — 배포 에이전트의 셋은 그 서비스의 서버로 갈린다
    const linked = (monitor: string) => [...coverage.containers.values()].flatMap((watch) => watch.health.monitors.filter((link) => link.name === monitor).map((link) => `${watch.key}:${link.relation}`)).sort();
    expect(linked("backend-deps")).toEqual([
      "ci-agent-158/backend-app-blue:direct", "ci-agent-158/backend-app-green:direct", "ci-agent-158/backend-embedding:component", "ci-agent-158/backend-es:component",
      "ci-agent-158/backend-nginx:indirect", "ci-agent-158/backend-postgres:component", "ci-agent-158/backend-redis:component",
    ]);
    expect(linked("deploy-agent-front")).toEqual(["ci-agent-9/ci-cd-agent:direct"]);
    expect(linked("deploy-agent-backend")).toEqual(["ci-agent-158/ci-cd-agent:direct"]);
    expect(linked("deploy-agent-llm")).toEqual(["ci-agent-164/ci-cd-agent:direct"]);
    expect(linked("llm")).toEqual(["ci-agent-164/llm-nginx:indirect", "ci-agent-164/llm-ollama:component", "ci-agent-164/llm-wrapper-blue:direct", "ci-agent-164/llm-wrapper-green:direct"]);
    expect(linked("observe")).toEqual([
      "ci-agent-158/backend-redis:component", "ci-agent-158/observe-app-blue:direct", "ci-agent-158/observe-app-green:direct", "ci-agent-158/observe-nginx:indirect", "ci-agent-158/observe-postgres:component",
    ]);
    // 글자: 직접 · 구성 요소로 직접 · 간접 · 없음이 다른 글자와 글
    const health = (key: string) => watchOf(coverage, key).facets[3];
    expect([health("ci-agent-158/backend-app-blue").glyph, health("ci-agent-158/backend-es").glyph, health("ci-agent-158/backend-nginx").glyph, health("ci-agent-9/alert-nginx").glyph])
      .toEqual(["직", "구", "간", "–"]);
    expect(health("ci-agent-158/backend-es").text).toContain("구성 요소로 직접");
    expect(health("ci-agent-158/backend-nginx").text).toContain("간접");
    expect(health("ci-agent-9/alert-nginx").text).toContain("없음");
  });

  it("헬스 감시를 직접 간접 없음으로 가른다 - 지금 상태는 그 감시를 따른다(직접 감시가 둘이면 하나만 장애여도 드러난다)", async () => {
    const onlyDeps = built(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { "backend-deps": "components DOWN: elasticsearch" } })) })).coverage;
    expect(watchOf(onlyDeps, "ci-agent-158/backend-app-blue").health.status).toBe("down");
    expect(watchOf(onlyDeps, "ci-agent-158/backend-app-blue").facets[3]).toMatchObject({ tone: "problem" });
    expect(watchOf(onlyDeps, "ci-agent-158/backend-app-blue").facets[3].text).toContain("장애");
    expect(watchOf(onlyDeps, "ci-agent-158/backend-es").health.status).toBe("down");
    // 대조: 같은 응답에서 그 감시가 걸리지 않은 컨테이너는 정상
    expect(watchOf(onlyDeps, "ci-agent-9/front-app-blue").health.status).toBe("up");
    expect(watchOf(onlyDeps, "ci-agent-158/observe-app-green").health.status).toBe("up");

    const onlyBackend = built(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { backend: "status 503" } })) })).coverage;
    expect(watchOf(onlyBackend, "ci-agent-158/backend-app-blue").health.status).toBe("down");
    expect(watchOf(onlyBackend, "ci-agent-158/backend-es").health.status).toBe("up");

    const unknown = built(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ unknown: ["front"] })) })).coverage;
    expect(watchOf(unknown, "ci-agent-9/front-app-blue").health.status).toBe("unknown");
    expect(watchOf(unknown, "ci-agent-9/front-app-blue").facets[3].tone).not.toBe("ok");

    const notReceived = built(await productionWatchView({ monitors: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503) })).coverage;
    expect(watchOf(notReceived, "ci-agent-158/backend-app-blue").health).toMatchObject({ relation: "direct", status: "not_received" });
    expect(watchOf(notReceived, "ci-agent-158/backend-es").health).toMatchObject({ relation: "component", status: "not_received" });
    expect(watchOf(notReceived, "ci-agent-158/backend-app-blue").facets[3].text).toContain("받지 못함");
    expect(watchOf(notReceived, "ci-agent-158/backend-app-blue").facets[3].tone).toBe("unknown");
  });
});

describe("감시 목록에서 빠진 감시는 정상으로 치지 않는다", () => {
  const NOT_LISTED = "상태 받지 못함 — 감시 목록에 없음";

  it("감시 목록에서 빠진 감시는 정상으로 치지 않는다 - backend-deps 가 빠지면 backend-app 과 그 간접 컨테이너의 헬스 칸은 받지 못함 · 자세히 보기에 그 줄", async () => {
    const result = built(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ without: ["backend-deps"] })) }));
    for (const key of ["ci-agent-158/backend-app-blue", "ci-agent-158/backend-es", "ci-agent-158/backend-postgres", "ci-agent-158/backend-redis", "ci-agent-158/backend-embedding", "ci-agent-158/backend-nginx"]) {
      const watch = watchOf(result.coverage, key);
      expect(watch.health.relation, key).not.toBe("none");
      expect(watch.health.status, key).not.toBe("up");
      expect(watch.health.status, key).not.toBeNull();
      expect(watch.facets[3].tone, key).toBe("unknown");
      expect(watch.facets[3].text, key).toContain("받지 못함");
    }
    expect(sectionRows(details(result, "ci-agent-158", "backend-app-blue"), "헬스 감시")).toEqual(["backend: 직접 · 정상", `backend-deps: 직접 · ${NOT_LISTED}`]);
    expect(sectionRows(details(result, "ci-agent-158", "backend-es"), "헬스 감시")).toEqual([
      `backend-deps: 구성 요소로 직접 · ${NOT_LISTED}`,
      "한계(backend-deps): backend-app 이 죽으면 backend-deps 감시는 이 컨테이너를 함께 확인하지 못한다 — 그때 이 감시의 장애는 이 컨테이너의 장애가 아닐 수 있다",
    ]);
    // 묶음의 자세히 보기에도 그 감시의 줄
    const box = boxOf(result.map, "ci-agent-158");
    const group = groupWatchDetails({ view: result.view, box, group: box.groups.find((candidate) => candidate.service === "backend")!, coverage: result.coverage });
    expect(sectionRows(group, "헬스 감시")).toContain(`backend-deps: 직접 · ${NOT_LISTED}`);
    // 그 감시가 걸리지 않은 컨테이너는 그대로 정상
    expect(watchOf(result.coverage, "ci-agent-9/front-app-blue").health.status).toBe("up");
    // backend-redis 는 observe 감시도 걸려 있지만 빠진 것이 있으면 정상이 아니다
    expect(watchOf(result.coverage, "ci-agent-158/backend-redis").facets[3].tone).not.toBe("ok");
  });

  it("감시 목록에서 빠진 감시는 정상으로 치지 않는다 - 장애가 먼저 · 그다음 받지 못함 · 모두 정상일 때만 정상", async () => {
    const down = built(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ without: ["backend-deps"], down: { backend: "status 503" } })) })).coverage;
    expect(watchOf(down, "ci-agent-158/backend-app-blue").health.status).toBe("down");
    expect(watchOf(down, "ci-agent-158/backend-app-blue").facets[3].tone).toBe("problem");
    const unknownToo = built(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ without: ["backend-deps"], unknown: ["backend"] })) })).coverage;
    expect(watchOf(unknownToo, "ci-agent-158/backend-app-blue").facets[3].text).toContain("받지 못함");
  });

  it("감시 목록에서 빠진 감시는 정상으로 치지 않는다 - 빈 목록이면 표에 걸린 칩은 모두 받지 못함 · 표에 감시가 없는 칩은 그대로 없음 · 자원뿐은 운영과 같이 없다", async () => {
    const result = built(await productionWatchView({ monitors: () => envelope({ monitors: [], last_round_at: "2026-11-25T04:09:58Z", undelivered: 0 }) }));
    for (const watch of result.coverage.containers.values()) {
      const expectedRelation = PRODUCTION_EXPECTED[watch.key].split("|")[3];
      if (expectedRelation === "none") {
        expect(watch.health.relation, watch.key).toBe("none");
        expect(watch.facets[3].text, watch.key).toBe("헬스 감시 없음");
        continue;
      }
      // 엣지 감시자만 보는 칩은 감시 목록과 무관하다(상태를 받지 않는 정적 표시)
      if (expectedRelation === "edge_watchdog") {
        expect(watch.health.relation, watch.key).toBe("edge_watchdog");
        continue;
      }
      expect(watch.health.relation, watch.key).not.toBe("none");
      expect(watch.facets[3].tone, watch.key).not.toBe("ok");
      if (watch.health.relation !== "active_slot") expect(watch.facets[3].text, watch.key).toContain("받지 못함");
    }
    expect(sectionRows(details(result, "ci-agent-9", "admin-app-blue"), "헬스 감시")).toEqual([`admin: 직접 · ${NOT_LISTED}`]);
    expect([...result.coverage.containers.values()].filter((watch) => watch.onlyResource).map((watch) => watch.key).sort()).toEqual([]);
  });
});

describe("표에 없는 감시는 따로 보인다", () => {
  it("표에 없는 감시는 따로 보인다 - 표에 없는 이름은 이름과 상태로 · 표에는 있는데 지도에 그 컨테이너가 없는 감시도", async () => {
    const extra = [{ name: "edge-tls", status: "DOWN", down_since: "2026-11-25T04:00:00Z", reason: "certificate expires" }, { name: "search-api", status: "UP", down_since: "", reason: "" }];
    const view = await productionWatchView(
      { monitors: () => envelope(alertMonitorsData({ extra })) },
      productionWatchContainers({ without: ["claude-runner", "runner-app"] }),
    );
    const { coverage } = built(view);
    expect(coverage.unmatchedMonitors.map(({ monitor, why }) => `${monitor.name}|${monitor.status}|${why}`).sort()).toEqual([
      "claude-runner|UP|no_container", "edge-tls|DOWN|not_in_table", "practice-runner|UP|no_container", "search-api|UP|not_in_table",
    ]);
    // 표에 없는 감시는 어느 칩에도 이어지지 않는다(버려지지 않고 따로 있다)
    for (const watch of coverage.containers.values()) expect(watch.health.monitors.map((link) => link.name)).not.toContain("edge-tls");
  });

  it("표에 없는 감시는 따로 보인다 - 대조: 운영의 13 은 모두 표의 컨테이너와 이어져 따로 보이는 것이 없다", async () => {
    const { coverage } = built(await productionWatchView());
    expect(coverage.unmatchedMonitors).toEqual([]);
    const linkedNames = new Set([...coverage.containers.values()].flatMap((watch) => watch.health.monitors.map((link) => link.name)));
    expect([...linkedNames].sort()).toEqual([...PRODUCTION_MONITOR_NAMES].sort());
  });
});

describe("쉬는 자리는 활성 자리만 감시로 보인다", () => {
  it("쉬는 자리는 활성 자리만 감시로 보인다 - 헬스 칸과 로그 칸이 없음이 아니다", async () => {
    const { coverage } = built(await productionWatchView());
    for (const key of ["ci-agent-158/backend-app-green", "ci-agent-9/front-app-green", "ci-agent-9/admin-app-green", "ci-agent-164/llm-wrapper-green", "ci-agent-158/observe-app-blue"]) {
      const watch = watchOf(coverage, key);
      expect(watch.health.relation, key).toBe("active_slot");
      expect(watch.facets[3].text, key).toContain("활성 자리만");
      expect(watch.facets[3].text, key).not.toContain("없음");
    }
    for (const key of ["ci-agent-158/backend-app-green", "ci-agent-9/front-app-green", "ci-agent-9/admin-app-green", "ci-agent-164/llm-wrapper-green"]) {
      expect(watchOf(coverage, key).log.state, key).toBe("active_slot");
      expect(watchOf(coverage, key).facets[1].text, key).toContain("활성 자리");
    }
  });

  it("쉬는 자리는 활성 자리만 감시로 보인다 - 두 자리가 다 멈춘 서비스는 쉬는 자리가 아니므로 그 표시가 아니다", async () => {
    const containers = productionWatchContainers({ values: { "ci-agent-9/front-app-blue": { state: "exited" } } });
    const { map, coverage } = built(await productionWatchView({}, containers));
    const front = boxOf(map, "ci-agent-9").groups.find((group) => group.service === "front")!.containers!;
    expect(front.filter((chip) => chip.name.startsWith("front-app")).map((chip) => `${chip.name}:${chip.kind}`)).toEqual(["front-app-blue:stopped", "front-app-green:stopped"]);
    for (const key of ["ci-agent-9/front-app-blue", "ci-agent-9/front-app-green"]) {
      expect(watchOf(coverage, key).health.relation, key).toBe("direct");
      expect(watchOf(coverage, key).log.state, key).not.toBe("active_slot");
      expect(watchOf(coverage, key).facets[3].text, key).not.toContain("활성 자리만");
    }
  });
});

describe("자원 지표만 있는 컨테이너를 표시한다", () => {
  it("자원 지표만 있는 컨테이너를 표시한다 - 운영에서 없다(aof-rewrite 는 로그를 보내고 alert-app 은 엣지 감시자가 본다)", async () => {
    const { coverage } = built(await productionWatchView());
    const gaps = [...coverage.containers.values()].filter((watch) => watch.onlyResource).map((watch) => watch.key).sort();
    expect(gaps).toEqual([]);
  });

  it("자원 지표만 있는 컨테이너를 표시한다 - 헬스 감시 목록을 받지 못했을 때는 자원뿐으로 단정하지 않는다", async () => {
    const { coverage } = built(await productionWatchView({ monitors: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503) }));
    expect([...coverage.containers.values()].filter((watch) => watch.onlyResource).map((watch) => watch.key)).toEqual([]);
    // 대조: 로그 · 통신이 실패해도 표만으로 가르는 갈래는 그대로이고, 감시 목록만 받으면 운영과 같다(없음)
    const logsFailed = built(await productionWatchView({ logs: () => jsonBody({ success: false, error: { code: "query_failed" } }, 503), rules: () => jsonBody({}, 404) })).coverage;
    expect([...logsFailed.containers.values()].filter((watch) => watch.onlyResource)).toHaveLength(0);
  });
});

/** 지금 넘어 있는 규칙(관측 서버 `/metrics/latest` 의 firing) — .158 의 메모리(위험) · backend-app-blue 의 재시작 · backend-es 의 재시작 · .9 의 CPU. */
const FIRING = [
  { server: "ci-agent-158", rule: "memory", target: null, severity: "critical", since: "2026-11-25T03:40:00.000Z" },
  { server: "ci-agent-158", rule: "restarts", target: "backend-app-blue", severity: "warning", since: "2026-11-25T03:55:00.000Z" },
  { server: "ci-agent-158", rule: "restarts", target: "backend-es", severity: "warning", since: "2026-11-25T03:56:00.000Z" },
  { server: "ci-agent-9", rule: "cpu", target: null, severity: "warning", since: "2026-11-25T03:45:00.000Z" },
];

const DEPENDENCIES: DependencyLine[] = [
  { service: "backend", dependency: "elasticsearch", state: "up", tookMs: 12, reason: null },
  { service: "backend", dependency: "embedding", state: "up", tookMs: 30, reason: null },
  { service: "backend", dependency: "redis", state: "down", tookMs: 4, reason: null },
  { service: "backend", dependency: "postgres", state: "up", tookMs: 2, reason: null },
  { service: "observe", dependency: "redis", state: "up", tookMs: 1, reason: null },
  { service: "observe", dependency: "postgres", state: "up", tookMs: 1, reason: null },
] as DependencyLine[];

describe("누르면 그 컨테이너의 감시를 자세히 보인다", () => {
  it("누르면 그 컨테이너의 감시를 자세히 보인다 - backend-app-blue: 상태 · 자원 · 측정 시각 · 규칙 여섯의 수치와 발화 · 로그 · 통신 · 헬스 감시 · 의존 헬스 · 링크", async () => {
    const view = await productionWatchView(
      { monitors: () => envelope(alertMonitorsData({ down: { "backend-deps": "status 503 http://10.20.30.40:8080/api/health/dependencies" } })) },
      productionWatchContainers({ firing: FIRING }),
    );
    const detail = details(built(view), "ci-agent-158", "backend-app-blue", DEPENDENCIES);
    expect(detail.title).toContain("backend-app-blue");
    expect(sectionRows(detail, "지금")).toEqual([
      "상태: 실행 중(running)", `CPU: ${formatPercent(3.5)}`, `메모리: ${formatBytes(720_000_000)}`, "재시작 수: 2회", "측정 시각: 2026-11-25 13:09:45",
    ]);
    expect(formatPercent(3.5)).toBe("3.5%");
    // 규칙 여섯의 수치(가짜 /watch/rules 의 값 — 기본값과 다르다)가 그 규칙의 줄에 · 발화 여부는 /metrics/latest 의 firing 과 이어진다
    const restartRow = rowValue(detail, "자원 규칙(이 컨테이너)", "재시작");
    expect(restartRow).toMatch(/15분/);
    expect(restartRow).toMatch(/4회/);
    expect(restartRow).toContain("발화 중(warning)");
    expect(restartRow).toContain("2026-11-25 12:55:00");
    const serverSection = detail.sections.find((section) => section.title.startsWith("자원 규칙(") && section.title !== "자원 규칙(이 컨테이너)")!;
    const serverRows = Object.fromEntries(serverSection.rows.map((row) => [row.label, row.value]));
    expect(Object.keys(serverRows)).toEqual(["디스크(경고)", "디스크(위험)", "메모리", "CPU", "지표 끊김"]);
    expect(serverRows["디스크(경고)"]).toMatch(/81%.*3회.*3분/);
    expect(serverRows["디스크(위험)"]).toMatch(/93%.*3회.*3분/);
    expect(serverRows["메모리"]).toMatch(/77%.*4분.*71%/);
    expect(serverRows["CPU"]).toMatch(/88%.*7분.*66%/);
    expect(serverRows["지표 끊김"]).toMatch(/6분/);
    expect(serverRows["메모리"]).toContain("발화 중(critical)");
    // 서버 규칙은 그 서버의 것만(.9 의 CPU 발화는 .158 의 컨테이너에 보이지 않는다)
    expect(serverRows["CPU"]).toContain("발화 아님");
    expect(serverRows["디스크(경고)"]).toContain("발화 아님");
    // 로그
    expect(sectionRows(detail, "로그")).toEqual(["서비스 이름: backend", "마지막 수신: 2026-11-25 13:09:30", "무소식 감시: 대상 — 기준 10분", "판정: 발화 아님"]);
    // 통신
    expect(rowValue(detail, "통신", "접속 기록")).toMatch(/^읽는 대상이 아님/);
    // 헬스 감시 — 이름 · 직접/간접 · 상태 · 언제부터 · 까닭(주소는 가린다)
    const health = sectionRows(detail, "헬스 감시");
    expect(health).toEqual(["backend: 직접 · 정상", "backend-deps: 직접 · 장애 · 2026-11-25 12:50:00부터 · 까닭: status 503 (주소)/api/health/dependencies"]);
    // 의존 헬스(DB · Redis · 검색 엔진 · 임베딩)
    expect(sectionRows(detail, "의존 헬스").sort()).toEqual([
      "backend → elasticsearch: 연결됨 · 12ms", "backend → embedding: 연결됨 · 30ms", "backend → postgres: 연결됨 · 2ms", "backend → redis: 끊김",
    ]);
    // 링크 셋 — 경로를 값으로
    expect(detail.links).toEqual([
      { label: "자원 화면", href: "/resources?range=1h&server=ci-agent-158&container=backend-app" },
      { label: "로그 화면", href: "/logs?service=backend" },
      { label: "문제 화면", href: "/incidents" },
    ]);
  });

  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 재시작 규칙은 그 컨테이너의 것만(같은 서버의 다른 컨테이너는 발화 아님)", async () => {
    const view = await productionWatchView({}, productionWatchContainers({ firing: FIRING }));
    const nginx = details(built(view), "ci-agent-158", "backend-nginx");
    expect(rowValue(nginx, "자원 규칙(이 컨테이너)", "재시작")).toContain("발화 아님");
    const es = details(built(view), "ci-agent-158", "backend-es");
    expect(rowValue(es, "자원 규칙(이 컨테이너)", "재시작")).toContain("2026-11-25 12:56:00");
    // .9 의 컨테이너에는 .9 의 CPU 가 발화 중 · .158 의 메모리는 발화 아님
    const front = details(built(view), "ci-agent-9", "front-app-blue");
    const frontServer = front.sections.find((section) => section.title.startsWith("자원 규칙(") && section.title !== "자원 규칙(이 컨테이너)")!;
    expect(frontServer.rows.find((row) => row.label === "CPU")!.value).toContain("발화 중(warning)");
    expect(frontServer.rows.find((row) => row.label === "메모리")!.value).toContain("발화 아님");
  });

  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 구성 요소로 보는 컨테이너(backend-postgres) · 헬스 감시가 없는 컨테이너(backend-redis-aof-rewrite — 로그를 보내 빈틈은 아니다)", async () => {
    const view = await productionWatchView();
    const postgres = details(built(view), "ci-agent-158", "backend-postgres", DEPENDENCIES);
    expect(sectionRows(postgres, "헬스 감시")).toEqual([
      "backend-deps: 구성 요소로 직접 · 정상",
      "한계(backend-deps): backend-app 이 죽으면 backend-deps 감시는 이 컨테이너를 함께 확인하지 못한다 — 그때 이 감시의 장애는 이 컨테이너의 장애가 아닐 수 있다",
    ]);
    expect(sectionRows(postgres, "의존 헬스")).toEqual(["backend → postgres: 연결됨 · 2ms"]);
    expect(sectionRows(postgres, "로그")[0]).toMatch(/보내지 않는/);
    expect(postgres.links.map((link) => link.label)).toEqual(["자원 화면", "문제 화면"]);
    const gap = details(built(view), "ci-agent-158", "backend-redis-aof-rewrite", DEPENDENCIES);
    expect(sectionRows(gap, "지금").some((row) => row.startsWith("감시 빈틈:"))).toBe(false);
    expect(sectionRows(gap, "헬스 감시")).toHaveLength(1);
    expect(sectionRows(gap, "헬스 감시")[0]).toMatch(/^걸린 감시: 없음/);
    expect(gap.sections.some((section) => section.title === "의존 헬스")).toBe(false);
    // 대조: 빈틈이 아닌 컨테이너에는 "감시 빈틈" 줄이 없다
    expect(sectionRows(postgres, "지금").some((row) => row.startsWith("감시 빈틈:"))).toBe(false);
  });

  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 묶음을 누르면 컨테이너마다의 갈래와 묶음에 걸린 감시(같은 감시는 한 줄 · 하나라도 직접이면 직접)", async () => {
    const built158 = built(await productionWatchView());
    const box = boxOf(built158.map, "ci-agent-158");
    const group = box.groups.find((candidate) => candidate.service === "backend")!;
    const detail = groupWatchDetails({ view: built158.view, box, group, coverage: built158.coverage });
    expect(sectionRows(detail, "컨테이너").map((row) => row.split(":")[0]).sort()).toEqual(group.containers!.map((chip) => chip.name).sort());
    expect(sectionRows(detail, "컨테이너").find((row) => row.startsWith("backend-redis-aof-rewrite:"))).toContain("드 로그 드물게 보냄");
    expect(sectionRows(detail, "헬스 감시").sort()).toEqual(["backend-deps: 직접 · 정상", "backend: 직접 · 정상", "observe: 구성 요소로 직접 · 정상"].sort());
    expect(detail.links.map((link) => link.href)).toEqual(["/logs?service=backend", "/resources?range=1h", "/incidents"]);
  });

  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 로그 무소식의 판정이 보류면 firing 을 지금의 사실로 적지 않는다", async () => {
    const firingServices = productionLogSilentServices().map((line) => (line.service === "backend" ? { ...line, firing: true, since: "2026-11-25T03:30:00.000Z" } : line));
    const judge = async (judging: boolean, lastJudgedAt: string | null, services = firingServices) => {
      const view = await productionWatchView({ rules: () => envelope(observeWatchRulesData({ judging, lastJudgedAt, services })) });
      const result = built(view);
      return { result, detail: details(result, "ci-agent-158", "backend-app-blue") };
    };
    // judging=false — 보류
    const held = await judge(false, "2026-11-25T04:05:00.000Z");
    expect(rowValue(held.detail, "로그", "판정")).toBe("판정 보류 · 마지막 판정 2026-11-25 13:05:00");
    expect(rowValue(held.detail, "로그", "판정")).not.toContain("발화 중");
    expect(held.result.coverage.logJudgedNow).toBe(false);
    expect(watchOf(held.result.coverage, "ci-agent-158/backend-app-blue").log.state).toBe("recent");
    // judging=true 이지만 마지막 판정이 오래됨(10분 전) — 보류
    const old = await judge(true, "2026-11-25T04:00:00.000Z");
    expect(rowValue(old.detail, "로그", "판정")).toBe("판정 보류 · 마지막 판정 2026-11-25 13:00:00");
    // 대조: 판정 중이고 판정이 방금이면 발화를 지금의 사실로 적는다 · 칩도 안 들어옴
    const now = await judge(true, "2026-11-25T04:09:50.000Z");
    expect(rowValue(now.detail, "로그", "판정")).toBe("발화 중 · 2026-11-25 12:30:00부터");
    expect(watchOf(now.result.coverage, "ci-agent-158/backend-app-blue").log.state).toBe("absent");
    // 상태 줄이 없으면(firing null) 정상으로 적지 않는다
    const never = await judge(true, "2026-11-25T04:09:50.000Z", productionLogSilentServices().map((line) => ({ ...line, firing: null })));
    expect(rowValue(never.detail, "로그", "판정")).not.toMatch(/발화 아님|정상/);
    expect(rowValue(never.detail, "로그", "판정")).toContain("판정한 적 없음");
  });
});

describe("미래 시각은 신선한 것으로 보지 않는다", () => {
  const statsAt = (hour: string) => () => envelope({ counts: [{ hour, service: "admin", level: "info", count: 2 }], from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z" });

  it("미래 시각은 신선한 것으로 보지 않는다 - 판정 · 마지막 수신 · 시간대가 지금보다 1분 넘게 미래면 최근이 아니다(대조: 30초의 어긋남 · 지금의 시간대는 최근)", async () => {
    const judgedAt = async (lastJudgedAt: string) => built(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ lastJudgedAt })) })).coverage.logJudgedNow;
    expect(await judgedAt("2026-11-25T04:20:05.000Z")).toBe(false);
    expect(await judgedAt("2026-11-25T04:10:35.000Z")).toBe(true);

    const receivedAt = async (lastReceivedAt: string) => {
      const services = productionLogSilentServices().map((line) => (line.service === "backend" ? { ...line, last_received_at: lastReceivedAt } : line));
      return watchOf(built(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ services, judging: false })) })).coverage, "ci-agent-158/backend-app-blue").log.state;
    };
    expect(await receivedAt("2026-11-25T05:10:05.000Z")).not.toBe("recent");
    expect(await receivedAt("2026-11-25T04:10:35.000Z")).toBe("recent");

    const hourState = async (hour: string) => watchOf(built(await productionWatchView({ logs: statsAt(hour) })).coverage, "ci-agent-9/admin-app-blue").log.state;
    expect(await hourState("2026-11-25T07:00:00Z")).not.toBe("recent");
    expect(await hourState("2026-11-25T04:00:00Z")).toBe("recent");
    expect(await hourState("2026-11-25T03:00:00Z")).toBe("recent");
  });
});

describe("받지 못한 값은 받지 못함으로 보인다", () => {
  const NOT_ZERO_OR_OK = /^(0|0\.0%|0 B|0회|정상|발화 아님)$/;

  it("받지 못한 값은 받지 못함으로 보인다 - CPU · 메모리 · 재시작 · 측정 시각이 없을 때 칸마다", async () => {
    const containers = productionWatchContainers({ measuredAt: null, values: { "ci-agent-158/backend-app-blue": { cpuPct: null, memUsed: null, restarts: null } } });
    const detail = details(built(await productionWatchView({}, containers)), "ci-agent-158", "backend-app-blue");
    for (const label of ["CPU", "메모리", "재시작 수", "측정 시각"]) {
      const value = rowValue(detail, "지금", label);
      expect(value, label).toMatch(/^받지 못함/);
      expect(value, label).not.toMatch(NOT_ZERO_OR_OK);
    }
    // 대조: 값이 0 이면 0 으로 보인다(받지 못함과 갈린다)
    const zero = details(built(await productionWatchView({}, productionWatchContainers({ values: { "ci-agent-158/backend-app-blue": { cpuPct: 0, restarts: 0 } } }))), "ci-agent-158", "backend-app-blue");
    expect(rowValue(zero, "지금", "CPU")).toBe(formatPercent(0));
    expect(rowValue(zero, "지금", "재시작 수")).toBe("0회");
  });

  it("받지 못한 값은 받지 못함으로 보인다 - 자원 지표를 받지 못하면 상태 값과 규칙의 발화가 받지 못함", async () => {
    const detail = details(built(await productionWatchView({}, productionWatchContainers({ firing: null }))), "ci-agent-158", "backend-app-blue");
    expect(rowValue(detail, "자원 규칙(이 컨테이너)", "재시작")).toContain("발화 여부 받지 못함");
    expect(rowValue(detail, "자원 규칙(이 컨테이너)", "재시작")).not.toContain("발화 아님");
  });

  it("받지 못한 값은 받지 못함으로 보인다 - 마지막 수신 · 감시의 상태가 없을 때", async () => {
    const view = await productionWatchView({
      logs: () => jsonBody({ success: false, error: { code: "query_failed" } }, 503),
      monitors: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503),
    });
    const { coverage } = built(view);
    // admin 은 무소식 감시의 대상이 아니다 — 마지막 수신은 통계에서 오는데 통계를 받지 못함
    const admin = details(built(view), "ci-agent-9", "admin-app-blue");
    expect(rowValue(admin, "로그", "마지막 수신")).toMatch(/^받지 못함/);
    expect(rowValue(admin, "헬스 감시", "admin")).toMatch(/받지 못함/);
    expect(rowValue(admin, "헬스 감시", "admin")).not.toMatch(/정상/);
    // /logs/stats 실패 → 로그 칸이 받지 못함 · /monitors 실패 → 헬스 칸이 받지 못함
    expect(watchOf(coverage, "ci-agent-9/admin-app-blue").log.state).toBe("unknown");
    expect(watchOf(coverage, "ci-agent-9/admin-app-blue").facets[1].text).toContain("받지 못함");
    expect(watchOf(coverage, "ci-agent-9/admin-app-blue").facets[3].text).toContain("받지 못함");
    // 대조: 무소식 감시의 대상(backend)은 규칙 조회의 마지막 수신으로 들어옴 · 통계만 실패
    expect(watchOf(coverage, "ci-agent-158/backend-app-blue").log.state).toBe("recent");
  });

  it("받지 못한 값은 받지 못함으로 보인다 - /monitors 실패 → 표에 걸린 칩의 헬스 칸은 모두 받지 못함(정상이 아니다)", async () => {
    const { coverage } = built(await productionWatchView({ monitors: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503) }));
    for (const watch of coverage.containers.values()) {
      // 걸린 감시가 없어도 판으로 더하는 감시(alert-proxy)가 볼 수 있는 alert-nginx 는 본다
      if (watch.health.monitors.length === 0 && watch.key !== "ci-agent-9/alert-nginx") continue;
      expect(watch.facets[3].tone, watch.key).not.toBe("ok");
      if (watch.health.relation !== "active_slot") expect(watch.facets[3].text, watch.key).toContain("받지 못함");
    }
    expect(watchOf(coverage, "ci-agent-9/alert-nginx").facets[3]).toMatchObject({ glyph: "?", tone: "unknown" });
    // 대조: 표에 감시가 없는 컨테이너는 받지 못해도 그대로 없음
    expect(watchOf(coverage, "ci-agent-158/backend-redis-aof-rewrite").facets[3]).toMatchObject({ glyph: "–", tone: "neutral", text: "헬스 감시 없음" });
  });
});

describe("규칙 조회가 없어도 자세히 보기는 뜬다", () => {
  it("규칙 조회가 없어도 자세히 보기는 뜬다 - /watch/rules 404 → 규칙은 이름과 발화만 · 수치 칸은 받지 못함", async () => {
    const view = await productionWatchView({ rules: () => jsonBody({ success: false, error: { code: "not_found" } }, 404) }, productionWatchContainers({ firing: FIRING }));
    expect(view.watch.rules).toMatchObject({ ok: false, status: 404 });
    const detail = details(built(view), "ci-agent-158", "backend-app-blue");
    const ruleRows = detail.sections.filter((section) => section.title.startsWith("자원 규칙(")).flatMap((section) => section.rows);
    expect(ruleRows.map((row) => row.label)).toEqual(["재시작", "디스크(경고)", "디스크(위험)", "메모리", "CPU", "지표 끊김"]);
    for (const row of ruleRows) {
      expect(row.value, row.label).toMatch(/^수치 받지 못함/);
      expect(row.value, row.label).not.toMatch(/\d+%/);
    }
    expect(ruleRows.find((row) => row.label === "메모리")!.value).toContain("발화 중(critical)");
    expect(ruleRows.find((row) => row.label === "재시작")!.value).toContain("발화 중(warning)");
    expect(ruleRows.find((row) => row.label === "CPU")!.value).toContain("발화 아님");
    // 나머지 절은 그대로
    expect(rowValue(detail, "지금", "CPU")).toBe("3.5%");
    expect(rowValue(detail, "로그", "무소식 감시")).toMatch(/받지 못함/);
  });
});

describe("규칙 목록에 없는 규칙의 발화도 자세히 보기에 남는다", () => {
  it("규칙 목록에 없는 규칙의 발화도 자세히 보기에 남는다 - cpu · restarts 가 /watch/rules 에 없어도 줄은 고정된 차례로 · 수치만 받지 못함 · 발화는 firing 에서", async () => {
    const rules = observeResourceRules().filter((rule) => rule.rule !== "cpu" && rule.rule !== "restarts");
    const view = await productionWatchView({ rules: () => envelope(observeWatchRulesData({ rules })) }, productionWatchContainers({ firing: FIRING }));
    const detail = details(built(view), "ci-agent-9", "front-app-blue");
    const serverSection = detail.sections.find((section) => section.title.startsWith("자원 규칙(") && section.title !== "자원 규칙(이 컨테이너)")!;
    expect(serverSection.rows.map((row) => row.label)).toEqual(["디스크(경고)", "디스크(위험)", "메모리", "CPU", "지표 끊김"]);
    const cpu = serverSection.rows.find((row) => row.label === "CPU")!;
    expect(cpu.value).toMatch(/^수치 받지 못함/);
    expect(cpu.value).toContain("발화 중(warning)");
    expect(cpu.tone).toBe("problem");
    // 목록에 있는 규칙은 그대로 수치
    expect(serverSection.rows.find((row) => row.label === "메모리")!.value).toMatch(/77%/);
    // 컨테이너의 재시작도 줄이 있다
    const restart = details(built(view), "ci-agent-158", "backend-app-blue").sections.find((section) => section.title === "자원 규칙(이 컨테이너)")!.rows;
    expect(restart.map((row) => row.label)).toEqual(["재시작"]);
    expect(restart[0].value).toMatch(/^수치 받지 못함/);
    expect(restart[0].value).toContain("발화 중(warning)");
  });
});

describe("서버 상자에 서버 규칙의 발화를 보인다", () => {
  it("서버 상자에 서버 규칙의 발화를 보인다 - 서버 규칙은 그 서버의 상자에만 · 심각도와 함께 · 재시작은 상자가 아니라 칩에", async () => {
    const firing = [
      ...FIRING,
      { server: "ci-agent-164", rule: "disk_warning", target: null, severity: "warning", since: "2026-11-25T03:00:00.000Z" },
      { server: "ci-agent-164", rule: "silent", target: null, severity: "critical", since: "2026-11-25T03:00:00.000Z" },
    ];
    const { map, coverage } = built(await productionWatchView({}, productionWatchContainers({ firing })));
    expect(serverRuleFiringText(boxOf(map, "ci-agent-158"))).toBe("규칙 발화: 메모리(critical)");
    expect(serverRuleFiringText(boxOf(map, "ci-agent-9"))).toBe("규칙 발화: CPU(warning)");
    expect(serverRuleFiringText(boxOf(map, "ci-agent-164"))).toBe("규칙 발화: 디스크(경고)(warning) · 지표 끊김(critical)");
    expect(serverRuleFiringText(boxOf(map, "ci-agent-158"))).not.toContain("재시작");
    // 재시작은 그 칩의 자원 칸에
    expect(watchOf(coverage, "ci-agent-158/backend-app-blue").resource.restartsFiring).toBe(true);
    expect(watchOf(coverage, "ci-agent-158/backend-app-blue").facets[0]).toMatchObject({ tone: "problem", glyph: "!" });
    expect(watchOf(coverage, "ci-agent-158/backend-nginx").resource.restartsFiring).toBe(false);
    expect(watchOf(coverage, "ci-agent-158/backend-nginx").facets[0].tone).toBe("ok");
  });

  it("서버 상자에 서버 규칙의 발화를 보인다 - 발화가 없으면 줄이 없다(대조: 같은 장치가 발화를 잡는다)", async () => {
    const quiet = built(await productionWatchView()).map;
    for (const server of ["ci-agent-158", "ci-agent-164", "ci-agent-9"]) expect(serverRuleFiringText(boxOf(quiet, server)), server).toBeNull();
    const loud = built(await productionWatchView({}, productionWatchContainers({ firing: [FIRING[0]] }))).map;
    expect(serverRuleFiringText(boxOf(loud, "ci-agent-158"))).not.toBeNull();
    expect(serverRuleFiringText(boxOf(loud, "ci-agent-9"))).toBeNull();
  });
});

describe("고정 표의 근거 대조", () => {
  const productionNames = new Set(PRODUCTION_CONTAINERS.flatMap((entry) => entry.containers.map((container) => container.name)));
  const targetMatchesSomething = (target: { container: string } | { slots: string }) => ("slots" in target
    ? [...productionNames].some((name) => name === `${target.slots}-blue` || name === `${target.slots}-green`) : productionNames.has(target.container));

  it("헬스 감시 표의 열넷이 운영의 감시 이름 13 과 판으로 더하는 alert-proxy 다", () => {
    expect(Object.keys(HEALTH_MONITOR_CONTAINERS).sort()).toEqual([...PRODUCTION_MONITOR_NAMES, "alert-proxy"].sort());
  });

  it("표가 가리키는 컨테이너 이름이 운영 31개 안에 있다(블루/그린의 두 자리 포함)", () => {
    const targets = [
      ...Object.values(HEALTH_MONITOR_CONTAINERS).flatMap((entry) => [...entry.direct, ...entry.indirect]),
      ...LOG_SENDING_CONTAINERS.map((entry) => entry.target),
    ];
    for (const target of targets) expect(targetMatchesSomething(target), JSON.stringify(target)).toBe(true);
    for (const name of TRAFFIC_READ_CONTAINERS) expect(productionNames.has(name), name).toBe(true);
    // 블루/그린의 대상은 두 자리가 모두 운영에 있다
    for (const target of targets) {
      if ("slots" in target) expect([productionNames.has(`${target.slots}-blue`), productionNames.has(`${target.slots}-green`)], target.slots).toEqual([true, true]);
    }
  });

  it("로그를 보내는 앱 · 통신을 읽는 컨테이너의 표가 조사와 맞는다", () => {
    const senders = LOG_SENDING_CONTAINERS.map((entry) => ("slots" in entry.target ? entry.target.slots : entry.target.container)).sort();
    expect(senders).toEqual([
      "admin-app", "alert-app", "backend-app", "backend-redis-aof-rewrite", "ci-cd-agent", "ci-cd-master", "claude-runner", "front-app", "llm-wrapper", "observe-app", "runner-app",
    ]);
    expect([...TRAFFIC_READ_CONTAINERS].sort()).toEqual(["admin-nginx", "alert-nginx", "backend-nginx", "ci-cd-agent", "ci-cd-master", "front-nginx", "llm-nginx", "observe-nginx"]);
  });

  it("규칙 수치의 고정값은 기본값과 다르다(지어 그린 기본값으로 통과하지 않게)", () => {
    const memory = observeResourceRules().find((rule) => rule.rule === "memory")!;
    expect(memory.threshold_pct).not.toBe(90);
  });
});

describe("받는 값을 지어 그리지 않는다 — 모든 출처를 받지 못한 경우", () => {
  it("감시의 출처 셋을 모두 받지 못하면 갈래는 받지 못함 · 자원뿐은 없다 · 지도와 칩은 31", async () => {
    const failed = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);
    const watch = await readWatchSnapshot({ rules: failed, monitors: failed, logs: failed });
    const { coverage } = built(watchViewOf(productionWatchContainers(), watch));
    expect(coverage.containers.size).toBe(31);
    expect(coverage.logJudgedNow).toBeNull();
    for (const watchOfChip of coverage.containers.values()) {
      expect(watchOfChip.onlyResource).toBe(false);
      if (watchOfChip.log.service !== null && watchOfChip.log.state !== "active_slot") expect(watchOfChip.log.state, watchOfChip.key).toBe("unknown");
    }
  });
});
