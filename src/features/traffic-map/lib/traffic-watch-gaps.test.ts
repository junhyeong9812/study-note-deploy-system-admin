/** 감시의 빈틈을 메운 길의 표시 — 명세 watch-gaps 2절 task 04 의 불변식 여섯과 앞선 작업(traffic-map-flow)의 "받지 못한 값을 정상으로 보이지 않는다"에서 출발한다.
 * 기대값은 명세와 각 저장소의 계약에서 옮긴 것이다:
 * - alert-proxy = 알림 서버가 판으로 더하는 감시(운영의 목록에 더하기 전에는 없다) — 있으면 alert-nginx 의 직접 감시.
 * - alert-app = 엣지 감시자(alert `edge/watchdog.sh`)가 본다 — 알림 서버의 /monitors 에 없는 감시라 상태를 모른다.
 * - 로그를 새로 보내는 다섯: observe(경고 이상만) · alert · claude-runner · practice-runner · redis-aof-rewrite(실패할 때만).
 * - backend-deps 의 장애 까닭 = "정상이 아닌 구성 요소: <이름>, …"(alert MonitorProbe.componentsResult) · 구성 요소의 이름 = postgres · redis · elasticsearch · embedding
 *   (backend DependencyHealthController) — 이 꼴이 아니면 구성 요소마다 가르지 않는다(모르는 것을 정상으로 보이지 않는다).
 * 화면 모델은 실제 길로 만든다(가짜 응답 → 서버 쪽 해석 → buildTrafficMapView → buildTrafficServerMap → buildTrafficWatchCoverage). */
import { describe, expect, it } from "vitest";
import { buildTrafficServerMap, type TrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import { eventOf } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import { initialTrafficMapStreamState, reduceTrafficMapStream } from "@/features/traffic-map/lib/traffic-map-stream-state";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import {
  buildTrafficWatchCoverage, containerWatchDetails, containerWatchLabel, groupWatchDetails,
  type ContainerWatch, type TrafficWatchCoverage, type WatchDetails, type WatchFacet,
} from "@/features/traffic-map/lib/traffic-watch-coverage";
import {
  WATCH_NOW_ISO, alertMonitorsData, envelope, observeLogStatsData, observeWatchRulesData, productionLogSilentServices, productionWatchContainers,
  productionWatchView, type AlertMonitorRow, type WatchUpstream,
} from "@/features/traffic-map/lib/traffic-watch-test-fakes";
import type { TrafficContainerSnapshot } from "@/features/traffic-map/lib/traffic-map-view";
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

async function builtWith(upstream: WatchUpstream = {}, containers?: TrafficContainerSnapshot): Promise<Built> {
  return built(await productionWatchView(upstream, containers));
}

function watchOf(coverage: TrafficWatchCoverage, key: string): ContainerWatch {
  const watch = coverage.containers.get(key);
  expect(watch, `${key} 의 감시가 없다`).toBeDefined();
  return watch!;
}

function healthFacet(coverage: TrafficWatchCoverage, key: string): WatchFacet {
  return watchOf(coverage, key).facets[3];
}

function logFacet(coverage: TrafficWatchCoverage, key: string): WatchFacet {
  return watchOf(coverage, key).facets[1];
}

function details({ view, map, coverage }: Built, server: string, name: string): WatchDetails {
  const box = map.boxes.find((candidate) => candidate.server === server)!;
  const chip = box.groups.flatMap((group) => group.containers ?? []).find((candidate) => candidate.name === name);
  expect(chip, `${server}/${name} 칩`).toBeDefined();
  const result = containerWatchDetails({ view, box, chip: chip!, coverage, dependencies: null });
  expect(result).not.toBeNull();
  return result!;
}

function sectionRows(detail: WatchDetails, title: string): string[] {
  const section = detail.sections.find((candidate) => candidate.title === title);
  expect(section, `절 ${title}`).toBeDefined();
  return section!.rows.map((row) => `${row.label}: ${row.value}`);
}

function onlyResourceKeys(coverage: TrafficWatchCoverage): string[] {
  return [...coverage.containers.values()].filter((watch) => watch.onlyResource).map((watch) => watch.key).sort();
}

const monitorsFailed = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);
const monitorsWith = (options: Parameters<typeof alertMonitorsData>[0]) => () => envelope(alertMonitorsData(options));
const alertProxyRow = (status: string, reason = ""): AlertMonitorRow => ({
  name: "alert-proxy", status, down_since: status === "DOWN" ? "2026-11-25T04:00:00Z" : "", reason,
});
/** 상태를 아는 것처럼 보이는 낱말 — 엣지 감시자의 표시에 없어야 한다. */
const STATE_WORDS = /정상|장애|확인 전/;

// ── 불변식 1: alert-nginx 의 헬스 감시 ──

describe("alert-nginx 의 헬스 감시는 목록에 alert-proxy 가 있을 때만 보인다", () => {
  it("alert-nginx 의 헬스 감시는 목록에 alert-proxy 가 있을 때만 보인다 - UP · DOWN · UNKNOWN 이면 직접 감시 · 그 상태 · 잇지 못한 감시에 없다", async () => {
    const cases = [
      { status: "UP", expected: { status: "up", glyph: "직", tone: "ok", text: "헬스 감시 직접 · 정상" }, row: "alert-proxy: 직접 · 정상" },
      { status: "DOWN", expected: { status: "down", glyph: "✕", tone: "problem", text: "헬스 감시 직접 · 장애" }, row: "alert-proxy: 직접 · 장애 · 2026-11-25 13:00:00부터 · 까닭: unreachable" },
      { status: "UNKNOWN", expected: { status: "unknown", glyph: "?", tone: "unknown", text: "헬스 감시 직접 · 확인 전" }, row: "alert-proxy: 직접 · 확인 전" },
    ];
    for (const { status, expected, row } of cases) {
      const result = await builtWith({ monitors: monitorsWith({ extra: [alertProxyRow(status, status === "DOWN" ? "unreachable" : "")] }) });
      const watch = watchOf(result.coverage, "ci-agent-9/alert-nginx");
      expect(watch.health.relation, status).toBe("direct");
      expect(watch.health.status, status).toBe(expected.status);
      expect(watch.health.monitors.map((link) => `${link.name}:${link.relation}`), status).toEqual(["alert-proxy:direct"]);
      expect(watch.facets[3], status).toEqual({ facet: "health", glyph: expected.glyph, tone: expected.tone, text: expected.text });
      expect(sectionRows(details(result, "ci-agent-9", "alert-nginx"), "헬스 감시"), status).toEqual([row]);
      expect(result.coverage.unmatchedMonitors.map(({ monitor }) => monitor.name), status).toEqual([]);
      // alert-proxy 는 alert-nginx 하나에만 이어진다
      const linkedKeys = [...result.coverage.containers.values()].filter((candidate) => candidate.health.monitors.some((link) => link.name === "alert-proxy")).map((candidate) => candidate.key);
      expect(linkedKeys, status).toEqual(["ci-agent-9/alert-nginx"]);
    }
  });

  it("alert-nginx 의 헬스 감시는 목록에 alert-proxy 가 있을 때만 보인다 - 목록에 없을 때 · 빈 목록은 헬스 감시 없음 · 목록을 받지 못했을 때는 있는지 모름(감시가 있는 것처럼도 없는 것처럼도 보이지 않는다)", async () => {
    const cases: { name: string; upstream: WatchUpstream; received: boolean }[] = [
      { name: "목록에 없음(운영의 13)", upstream: {}, received: true },
      { name: "빈 목록", upstream: { monitors: () => envelope({ monitors: [], last_round_at: "2026-11-25T04:09:58Z", undelivered: 0 }) }, received: true },
      { name: "받지 못함(503)", upstream: { monitors: monitorsFailed }, received: false },
    ];
    for (const { name, upstream, received } of cases) {
      const result = await builtWith(upstream);
      const watch = watchOf(result.coverage, "ci-agent-9/alert-nginx");
      expect(watch.health.relation, name).toBe("none");
      expect(watch.health.status, name).toBe(received ? null : "not_received");
      expect(watch.health.monitors, name).toEqual([]);
      expect(watch.facets[3], name).toEqual(received ? { facet: "health", glyph: "–", tone: "neutral", text: "헬스 감시 없음" }
        : { facet: "health", glyph: "?", tone: "unknown", text: "헬스 감시 있는지 모름 · 감시 목록 받지 못함" });
      // 읽히는 이름도 같은 글
      expect(containerWatchLabel("실행 중(running)", watch), name).toContain(watch.facets[3].text);
      const healthRows = sectionRows(details(result, "ci-agent-9", "alert-nginx"), "헬스 감시");
      expect(healthRows.join(" | "), name).not.toContain("alert-proxy");
      expect(healthRows.join(" | "), name).not.toMatch(/정상|직접/);
      expect(result.coverage.unmatchedMonitors.map(({ monitor }) => monitor.name), name).not.toContain("alert-proxy");
      // 통신을 읽는 대상이라 자원뿐은 아니다
      expect(watch.onlyResource, name).toBe(false);
    }
  });

  it("alert-nginx 의 헬스 감시는 목록에 alert-proxy 가 있을 때만 보인다 - 목록을 받지 못했을 때 자세히 보기의 걸린 감시는 모름(표에 없음이 아니다 · 대조: 표에 감시가 없는 컨테이너는 표에 없음)", async () => {
    const result = await builtWith({ monitors: monitorsFailed });
    const nginxRows = details(result, "ci-agent-9", "alert-nginx").sections.find((section) => section.title === "헬스 감시")!.rows;
    const linked = nginxRows.find((row) => row.label === "걸린 감시")!;
    expect(linked.value).toMatch(/^모름 — /);
    expect(linked.value).not.toContain("표에 없음");
    expect(linked.tone).toBe("unknown");
    const aofRows = details(result, "ci-agent-158", "backend-redis-aof-rewrite").sections.find((section) => section.title === "헬스 감시")!.rows;
    expect(aofRows.find((row) => row.label === "걸린 감시")).toMatchObject({ value: "표에 없음", tone: "neutral" });
  });

  it("alert-nginx 의 헬스 감시는 목록에 alert-proxy 가 있을 때만 보인다 - 다른 감시는 목록에서 빠지면 그대로 받지 못함(대조: 목록에 있는데 지도에 alert-nginx 가 없으면 잇지 못한 감시)", async () => {
    const result = await builtWith({ monitors: monitorsWith({ without: ["admin"], extra: [alertProxyRow("UP")] }) });
    expect(watchOf(result.coverage, "ci-agent-9/admin-app-blue").health).toMatchObject({ relation: "direct", status: "not_listed" });
    expect(healthFacet(result.coverage, "ci-agent-9/admin-app-blue").tone).toBe("unknown");
    expect(watchOf(result.coverage, "ci-agent-9/alert-nginx").health).toMatchObject({ relation: "direct", status: "up" });
    const noNginx = await builtWith({ monitors: monitorsWith({ extra: [alertProxyRow("UP")] }) }, productionWatchContainers({ without: ["alert-nginx"] }));
    expect(noNginx.coverage.unmatchedMonitors.map(({ monitor, why }) => `${monitor.name}|${why}`)).toEqual(["alert-proxy|no_container"]);
  });
});

// ── 불변식 2: alert-app 은 엣지 감시자의 정적 표시 ──

describe("alert-app 은 엣지 감시자가 본다는 정적 표시다", () => {
  const scenarios: { name: string; upstream: WatchUpstream }[] = [
    { name: "운영의 13 모두 정상", upstream: {} },
    { name: "모든 감시가 장애", upstream: { monitors: monitorsWith({ down: Object.fromEntries(["admin", "backend", "front", "observe"].map((name) => [name, "status 503"])), extra: [alertProxyRow("DOWN", "unreachable")] }) } },
    { name: "빈 목록", upstream: { monitors: () => envelope({ monitors: [], last_round_at: "2026-11-25T04:09:58Z", undelivered: 0 }) } },
    { name: "목록을 받지 못함", upstream: { monitors: monitorsFailed } },
  ];

  it("alert-app 은 엣지 감시자가 본다는 정적 표시다 - 활성 자리: 엣지 감시자 · 상태 낱말이 없는 중립의 결 · 감시 목록과 무관하게 같다", async () => {
    const facets: WatchFacet[] = [];
    for (const { name, upstream } of scenarios) {
      const result = await builtWith(upstream);
      const watch = watchOf(result.coverage, "ci-agent-9/alert-app-green");
      expect(watch.health.relation, name).toBe("edge_watchdog");
      expect(watch.health.status, name).toBeNull();
      expect(watch.health.edgeWatched, name).toBe(true);
      expect(watch.health.monitors, name).toEqual([]);
      expect(watch.onlyResource, name).toBe(false);
      const facet = watch.facets[3];
      expect(facet.glyph, name).toBe("엣");
      expect(facet.tone, name).toBe("neutral");
      expect(facet.text, name).not.toMatch(STATE_WORDS);
      facets.push(facet);
      // 자세히 보기의 엣지 감시자 줄 — 중립 · 상태 낱말 없음
      const detail = details(result, "ci-agent-9", "alert-app-green");
      const edgeRow = detail.sections.find((section) => section.title === "헬스 감시")!.rows.find((row) => row.label === "엣지 감시자");
      expect(edgeRow, name).toBeDefined();
      expect(edgeRow!.tone, name).toBe("neutral");
      expect(edgeRow!.value, name).not.toMatch(STATE_WORDS);
      expect(edgeRow!.value, name).toContain("상태를 받지 않는다");
      // 감시 목록을 받지 못한 줄(그 출처의 까닭 — "서버 일시 장애")은 alert-app 의 상태가 아니라 제외
      for (const row of detail.sections.find((section) => section.title === "헬스 감시")!.rows.filter((candidate) => candidate.label !== "감시 목록")) {
        expect(row.tone, `${name} ${row.label}`).not.toBe("ok");
        expect(row.value, `${name} ${row.label}`).not.toMatch(/정상|장애/);
      }
      // 읽히는 이름에도 상태 낱말이 없다
      expect(containerWatchLabel("실행 중(running)", watch), name).not.toMatch(/정상|장애/);
      // 자원뿐 목록에 없다
      expect(onlyResourceKeys(result.coverage), name).not.toContain("ci-agent-9/alert-app-green");
      expect(onlyResourceKeys(result.coverage), name).not.toContain("ci-agent-9/alert-app-blue");
    }
    for (const facet of facets) expect(facet).toEqual(facets[0]);
  });

  it("alert-app 은 엣지 감시자가 본다는 정적 표시다 - 쉬는 자리는 다른 블루/그린의 쉬는 자리와 같은 표시(감시 목록과 무관하게)", async () => {
    for (const { name, upstream } of scenarios) {
      const { coverage } = await builtWith(upstream);
      const idle = watchOf(coverage, "ci-agent-9/alert-app-blue");
      const other = watchOf(coverage, "ci-agent-9/front-app-green");
      expect(idle.health.relation, name).toBe("active_slot");
      expect(idle.facets[3], name).toEqual(other.facets[3]);
      expect(idle.facets[3], name).toEqual({ facet: "health", glyph: "활", tone: "neutral", text: "헬스 감시 활성 자리만 감시" });
      expect(idle.log.state, name).toBe("active_slot");
      expect(idle.facets[1], name).toEqual(other.facets[1]);
    }
  });

  it("alert-app 은 엣지 감시자가 본다는 정적 표시다 - 묶음의 자세히 보기에도 엣지 감시자의 줄 · 상태 낱말 없음", async () => {
    const result = await builtWith();
    const box = result.map.boxes.find((candidate) => candidate.server === "ci-agent-9")!;
    const group = box.groups.find((candidate) => candidate.service === "alert")!;
    const rows = groupWatchDetails({ view: result.view, box, group, coverage: result.coverage }).sections.find((section) => section.title === "헬스 감시")!.rows;
    expect(rows.map((row) => row.label)).toEqual(["엣지 감시자"]);
    expect(rows[0].value).not.toMatch(STATE_WORDS);
  });
});

// ── 불변식 3: 로그를 보내는 새 다섯 ──
// 서비스 이름의 대응은 traffic-watch-coverage.test.ts 의 "로그를 보내는 컨테이너는 그 서비스 이름으로 이어진다"가 본다.

const NEW_SENDERS = {
  rare: ["ci-agent-158/observe-app-green", "ci-agent-158/backend-redis-aof-rewrite"],
  regular: ["ci-agent-9/alert-app-green", "ci-agent-158/claude-runner", "ci-agent-158/runner-app"],
} as const;
const NEW_SERVICES = ["observe", "alert", "claude-runner", "practice-runner", "redis-aof-rewrite"];

describe("새로 로그를 보내는 다섯이 로그 보냄으로 보인다", () => {
  it("새로 로그를 보내는 다섯이 로그 보냄으로 보인다 - 최근에 줄이 들어오면 다섯 모두 들어옴", async () => {
    const { coverage } = await builtWith({ logs: () => envelope(observeLogStatsData(["front", "backend", ...NEW_SERVICES])) });
    for (const key of [...NEW_SENDERS.rare, ...NEW_SENDERS.regular]) {
      expect(watchOf(coverage, key).log.state, key).toBe("recent");
      expect(logFacet(coverage, key), key).toMatchObject({ glyph: "✓", tone: "ok" });
    }
  });

  it("새로 로그를 보내는 다섯이 로그 보냄으로 보인다 - 조용하면 드물게 보내는 둘은 드(문제 아님) · 평소 보내는 셋은 지금 규칙대로 조용함(무소식 감시 대상 아님)", async () => {
    const result = await builtWith();
    for (const key of NEW_SENDERS.rare) {
      expect(watchOf(result.coverage, key).log.state, key).toBe("rare_quiet");
      expect(logFacet(result.coverage, key), key).toEqual({
        facet: "log", glyph: "드", tone: "neutral", text: "로그 드물게 보냄 · 최근 2시간에 없음(실패 · 경고 때만 보낸다 — 보내는 길이 끊긴 것과 가르지 못함)",
      });
      // 조용함을 정상이라 단정하지 않는다(보낼 일이 없었는지 길이 끊겼는지 가르지 못한다)
      expect(logFacet(result.coverage, key).text, key).not.toContain("정상");
    }
    for (const key of NEW_SENDERS.regular) {
      expect(watchOf(result.coverage, key).log.state, key).toBe("quiet");
      expect(logFacet(result.coverage, key), key).toMatchObject({ glyph: "조", tone: "neutral" });
    }
    // 자세히 보기: 드물게 보내는 앱만 "보내는 줄" · 마지막 수신이 문제의 결이 아니다
    const aof = details(result, "ci-agent-158", "backend-redis-aof-rewrite").sections.find((section) => section.title === "로그")!.rows;
    expect(aof.find((row) => row.label === "보내는 줄")).toMatchObject({ tone: "neutral" });
    expect(aof.find((row) => row.label === "보내는 줄")!.value).toMatch(/실패/);
    // 드일 때 보내는 줄도 조용함을 정상이라 단정하지 않고 가르지 못한다는 사실을 적는다
    for (const rows of [aof, details(result, "ci-agent-158", "observe-app-green").sections.find((section) => section.title === "로그")!.rows]) {
      const sending = rows.find((row) => row.label === "보내는 줄")!.value;
      expect(sending).not.toContain("정상");
      expect(sending).toContain("보낼 일이 없어서인지 보내는 길이 끊겨서인지 이 화면은 가르지 못한다");
    }
    expect(aof.find((row) => row.label === "마지막 수신")!.tone).toBe("neutral");
    const observe = details(result, "ci-agent-158", "observe-app-green").sections.find((section) => section.title === "로그")!.rows;
    expect(observe.find((row) => row.label === "보내는 줄")!.value).toMatch(/경고 이상/);
    const claude = details(result, "ci-agent-158", "claude-runner").sections.find((section) => section.title === "로그")!.rows;
    expect(claude.some((row) => row.label === "보내는 줄")).toBe(false);
  });

  it("새로 로그를 보내는 다섯이 로그 보냄으로 보인다 - 무소식 감시의 대상으로 걸리면 관측 서버의 판정이 드물게 보냄보다 앞선다", async () => {
    const services = [
      ...productionLogSilentServices(),
      { service: "observe", server: "ci-agent-158", threshold_ms: 3_600_000, firing: true, since: "2026-11-25T03:30:00.000Z", last_received_at: "2026-11-25T01:00:00.000Z" },
      { service: "redis-aof-rewrite", server: "ci-agent-158", threshold_ms: 86_400_000, firing: false, since: null, last_received_at: "2026-11-25T04:05:00.000Z" },
      { service: "claude-runner", server: "ci-agent-158", threshold_ms: 600_000, firing: true, since: "2026-11-25T03:50:00.000Z", last_received_at: "2026-11-25T03:40:00.000Z" },
    ];
    const { coverage } = await builtWith({ rules: () => envelope(observeWatchRulesData({ services })) });
    expect(watchOf(coverage, "ci-agent-158/observe-app-green").log.state).toBe("absent");
    expect(logFacet(coverage, "ci-agent-158/observe-app-green")).toMatchObject({ glyph: "✕", tone: "problem" });
    expect(watchOf(coverage, "ci-agent-158/backend-redis-aof-rewrite").log.state).toBe("recent");
    expect(watchOf(coverage, "ci-agent-158/claude-runner").log.state).toBe("absent");
  });

  it("새로 로그를 보내는 다섯이 로그 보냄으로 보인다 - 규칙을 받지 못하면 다섯 모두 대상인지 모름(전체 무소식 감시가 발화 중인지 몰라 조용함을 정상이라 하지 않는다 · 문제로 단정하지도 않는다)", async () => {
    const { coverage } = await builtWith({ rules: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503) });
    for (const key of NEW_SENDERS.rare) {
      expect(watchOf(coverage, key).log.state, key).toBe("quiet_target_unknown");
      expect(logFacet(coverage, key), key).toMatchObject({ glyph: "?", tone: "unknown" });
      expect(logFacet(coverage, key).text, key).not.toContain("정상");
    }
    for (const key of NEW_SENDERS.regular) {
      expect(watchOf(coverage, key).log.state, key).toBe("quiet_target_unknown");
      expect(logFacet(coverage, key), key).toMatchObject({ glyph: "?", tone: "unknown" });
    }
  });

  it("새로 로그를 보내는 다섯이 로그 보냄으로 보인다 - 전체 무소식 감시가 발화 중이면 평소 보내는 셋은 안 들어옴(문제)", async () => {
    const all = { threshold_ms: 900_000, firing: true, since: "2026-11-25T03:50:00.000Z", last_received_at: "2026-11-25T03:35:00.000Z" };
    const { coverage } = await builtWith({ rules: () => envelope(observeWatchRulesData({ all })) });
    for (const key of NEW_SENDERS.regular) {
      expect(watchOf(coverage, key).log.state, key).toBe("absent_all_silent");
      expect(logFacet(coverage, key), key).toMatchObject({ glyph: "✕", tone: "problem" });
    }
  });

  it("전체 무소식 감시가 발화 중이면 드물게 보내는 앱의 조용함도 정상으로 보이지 않는다", async () => {
    const all = { threshold_ms: 900_000, firing: true, since: "2026-11-25T03:50:00.000Z", last_received_at: "2026-11-25T03:35:00.000Z" };
    const view = await productionWatchView({ rules: () => envelope(observeWatchRulesData({ all })) });
    const coverage = buildTrafficWatchCoverage(buildTrafficServerMap(view), view, WATCH_NOW_ISO);
    expect(coverage.logAllSilentFiring).not.toBeNull();
    for (const key of ["ci-agent-158/observe-app-green", "ci-agent-158/backend-redis-aof-rewrite"]) {
      const facet = coverage.containers.get(key)!.facets[1];
      expect(facet.text, key).not.toContain("정상");
      expect(facet.tone, key).not.toBe("neutral");
    }
    // 평소 보내는 앱과 같은 갈래 · 자세히 보기에 전체 감시의 줄 · "보내는 줄"에 조용한 것이 정상이라 적지 않는다
    for (const key of NEW_SENDERS.rare) {
      expect(watchOf(coverage, key).log.state, key).toBe("absent_all_silent");
      expect(logFacet(coverage, key), key).toMatchObject({ glyph: "✕", tone: "problem" });
    }
    const aof = details(built(view), "ci-agent-158", "backend-redis-aof-rewrite").sections.find((section) => section.title === "로그")!.rows;
    expect(aof.find((row) => row.label === "전체 무소식 감시")).toMatchObject({ tone: "problem" });
    expect(aof.find((row) => row.label === "보내는 줄")!.value).not.toContain("정상");
    // 대조: 발화 아님이면 드
    const quiet = (await builtWith({ rules: () => envelope(observeWatchRulesData({ all: { ...all, firing: false, since: null } })) })).coverage;
    for (const key of NEW_SENDERS.rare) expect(logFacet(quiet, key), key).toMatchObject({ glyph: "드", tone: "neutral" });
  });

  it("전체 무소식 감시의 상태를 모르면 드물게 보내는 앱도 평소 보내는 앱과 같다 - 판정한 적 없음 · 판정 보류면 조(드 아님) · 설정되지 않았으면 드", async () => {
    const allLine = (firing: boolean | null) => ({ threshold_ms: 900_000, firing, since: null, last_received_at: "2026-11-25T03:35:00.000Z" });
    const unknownCases = [
      { name: "판정한 적 없음", rules: observeWatchRulesData({ all: allLine(null) }) },
      { name: "판정 보류(마지막 판정은 발화 아님)", rules: observeWatchRulesData({ judging: false, all: allLine(false) }) },
      { name: "판정이 오래됨", rules: observeWatchRulesData({ lastJudgedAt: "2026-11-25T04:00:00.000Z", all: allLine(false) }) },
    ];
    for (const { name, rules } of unknownCases) {
      const { coverage } = await builtWith({ rules: () => envelope(rules) });
      const regular = watchOf(coverage, "ci-agent-158/claude-runner").log.state;
      for (const key of NEW_SENDERS.rare) {
        expect(watchOf(coverage, key).log.state, `${name} ${key}`).toBe(regular);
        expect(logFacet(coverage, key).glyph, `${name} ${key}`).not.toBe("드");
      }
    }
    // 설정되지 않음(구성) · 판정이 지금의 사실이고 발화 아님 — 드 · 글에 정상이라 하지 않는다
    for (const rules of [observeWatchRulesData({ all: null }), observeWatchRulesData({ all: allLine(false) })]) {
      const { coverage } = await builtWith({ rules: () => envelope(rules) });
      for (const key of NEW_SENDERS.rare) {
        expect(logFacet(coverage, key), key).toMatchObject({ glyph: "드", tone: "neutral" });
        expect(logFacet(coverage, key).text, key).not.toContain("정상");
      }
    }
  });

  it("새로 로그를 보내는 다섯이 로그 보냄으로 보인다 - 로그의 시 단위 통계를 받지 못하면 받지 못함", async () => {
    const { coverage } = await builtWith({ logs: () => jsonBody({ success: false, error: { code: "query_failed" } }, 503) });
    for (const key of [...NEW_SENDERS.rare, ...NEW_SENDERS.regular]) {
      expect(watchOf(coverage, key).log.state, key).toBe("unknown");
      expect(logFacet(coverage, key), key).toMatchObject({ glyph: "?", tone: "unknown" });
    }
  });
});

// ── 불변식 4: 구성 요소로 직접 ──
// 여섯 컨테이너의 관계(component)와 nginx(indirect)의 갈림은 traffic-watch-coverage.test.ts 의 "헬스 감시를 직접 간접 없음으로 가른다"가 본다.

const BACKEND_COMPONENTS = {
  postgres: "ci-agent-158/backend-postgres",
  redis: "ci-agent-158/backend-redis",
  elasticsearch: "ci-agent-158/backend-es",
  embedding: "ci-agent-158/backend-embedding",
} as const;
const COMPONENT_KEYS = [...Object.values(BACKEND_COMPONENTS), "ci-agent-158/observe-postgres", "ci-agent-164/llm-ollama"];

describe("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다", () => {
  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - 여섯의 헬스 칸은 구 · 구성 요소로 직접(nginx 의 간과 갈린다)", async () => {
    const { coverage } = await builtWith();
    for (const key of COMPONENT_KEYS) expect(healthFacet(coverage, key), key).toEqual({ facet: "health", glyph: "구", tone: "ok", text: "헬스 감시 구성 요소로 직접 · 정상" });
    for (const key of ["ci-agent-158/backend-nginx", "ci-agent-158/observe-nginx", "ci-agent-164/llm-nginx"]) expect(healthFacet(coverage, key).glyph, key).toBe("간");
  });

  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - backend-deps 의 까닭이 구성 요소의 이름을 실으면 그 구성 요소만 장애 · 나머지는 정상", async () => {
    const one = await builtWith({ monitors: monitorsWith({ down: { "backend-deps": "정상이 아닌 구성 요소: redis" } }) });
    expect(watchOf(one.coverage, BACKEND_COMPONENTS.redis).health.status).toBe("down");
    expect(healthFacet(one.coverage, BACKEND_COMPONENTS.redis)).toMatchObject({ glyph: "✕", tone: "problem" });
    for (const key of [BACKEND_COMPONENTS.postgres, BACKEND_COMPONENTS.elasticsearch, BACKEND_COMPONENTS.embedding]) {
      expect(watchOf(one.coverage, key).health.status, key).toBe("up");
      expect(healthFacet(one.coverage, key), key).toMatchObject({ glyph: "구", tone: "ok" });
    }
    // 앱 · 거쳐 가는 nginx 는 감시 전체의 상태(장애) · 다른 감시의 구성 요소는 그대로
    expect(watchOf(one.coverage, "ci-agent-158/backend-app-blue").health.status).toBe("down");
    expect(watchOf(one.coverage, "ci-agent-158/backend-nginx").health.status).toBe("down");
    expect(watchOf(one.coverage, "ci-agent-158/observe-postgres").health.status).toBe("up");
    // 자세히 보기 — 그 상태의 근거와 까닭
    expect(sectionRows(details(one, "ci-agent-158", "backend-postgres"), "헬스 감시")[0])
      .toBe("backend-deps: 구성 요소로 직접 · 정상 · 근거: 감시의 까닭에 이 구성 요소(postgres)의 이름이 없음 · 감시는 장애 · 까닭: 정상이 아닌 구성 요소: redis");
    expect(sectionRows(details(one, "ci-agent-158", "backend-redis"), "헬스 감시")).toContain(
      "backend-deps: 구성 요소로 직접 · 장애 · 감시가 장애가 된 때 2026-11-25 12:50:00 · 근거: 감시의 까닭에 이 구성 요소(redis)의 이름이 있음 · 감시는 장애 · 까닭: 정상이 아닌 구성 요소: redis",
    );

    const two = await builtWith({ monitors: monitorsWith({ down: { "backend-deps": "정상이 아닌 구성 요소: elasticsearch, embedding" } }) });
    expect(Object.fromEntries(Object.entries(BACKEND_COMPONENTS).map(([component, key]) => [component, watchOf(two.coverage, key).health.status])))
      .toEqual({ postgres: "up", redis: "up", elasticsearch: "down", embedding: "down" });
  });

  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - 구성 요소로 가른 줄의 시각은 감시가 장애가 된 때로 밝힌다(그 구성 요소가 끊긴 때로 보이지 않는다 · 대조: 앱의 직접 줄은 그대로 부터)", async () => {
    // 감시가 12:50 KST 에 postgres 로 장애가 됐고 지금 까닭에 redis 도 실렸다 — 12:50 은 redis 의 시각이 아니다
    const result = await builtWith({ monitors: monitorsWith({ down: { "backend-deps": "정상이 아닌 구성 요소: postgres, redis" } }) });
    for (const name of ["backend-redis", "backend-postgres"]) {
      const row = sectionRows(details(result, "ci-agent-158", name), "헬스 감시").find((line) => line.startsWith("backend-deps:"))!;
      expect(row, name).toContain("감시가 장애가 된 때 2026-11-25 12:50:00");
      expect(row, name).not.toContain("12:50:00부터");
    }
    const appRow = sectionRows(details(result, "ci-agent-158", "backend-app-blue"), "헬스 감시").find((line) => line.startsWith("backend-deps:"))!;
    expect(appRow).toContain("2026-11-25 12:50:00부터");
  });

  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - 까닭의 꼴이 어긋나면 구성 요소 넷 모두 감시 전체의 상태(장애)를 따르고 정상으로 보이지 않는다", async () => {
    const reasons = [
      "정상이 아닌 구성 요소:  redis",
      "정상이 아닌 구성 요소: redis,postgres",
      "정상이 아닌 구성 요소: redis ",
      " 정상이 아닌 구성 요소: redis",
      "정상이 아닌 구성 요소: Redis",
      "정상이 아닌 구성 요소: redis, llm",
      "정상이 아닌 구성 요소: ollama",
      "정상이 아닌 구성 요소: cache.redis",
      "정상이 아닌 구성 요소: ",
      "정상이 아닌 구성 요소: redis\npostgres",
      `정상이 아닌 구성 요소: postgres, redis, elasticsearch, embedding, ${"queue".repeat(30)}`,
      `정상이 아닌 구성 요소: redis, ${"x".repeat(200)}`,
      "components 가 비어 있다",
      "components 본문을 읽을 수 없다",
      "unreachable",
      "5초 안에 응답이 끝나지 않았다",
      "status 503",
      "",
    ];
    for (const reason of reasons) {
      const result = await builtWith({ monitors: monitorsWith({ down: { "backend-deps": reason } }) });
      for (const key of Object.values(BACKEND_COMPONENTS)) {
        const watch = watchOf(result.coverage, key);
        const link = watch.health.monitors.find((candidate) => candidate.name === "backend-deps")!;
        expect(link.componentStatus, `${JSON.stringify(reason)} ${key}`).toBeNull();
        expect(watch.health.status, `${JSON.stringify(reason)} ${key}`).toBe("down");
        expect(watch.facets[3].tone, `${JSON.stringify(reason)} ${key}`).toBe("problem");
      }
      const row = sectionRows(details(result, "ci-agent-158", "backend-postgres"), "헬스 감시")[0];
      expect(row, JSON.stringify(reason)).toMatch(/^backend-deps: 구성 요소로 직접 · 장애 · .*근거: 감시 전체의 상태\(까닭에서 구성 요소마다 가르지 못함\)/);
    }
  });

  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - 확인 전 · 받지 못함 · UP 인데 까닭이 실린 경우는 구성 요소마다 가르지 않는다", async () => {
    const unknown = await builtWith({ monitors: monitorsWith({ unknown: ["backend-deps"] }) });
    for (const key of Object.values(BACKEND_COMPONENTS)) {
      expect(watchOf(unknown.coverage, key).health.status, key).toBe("unknown");
      expect(healthFacet(unknown.coverage, key).tone, key).toBe("unknown");
    }
    const notReceived = await builtWith({ monitors: monitorsFailed });
    for (const key of COMPONENT_KEYS) {
      expect(watchOf(notReceived.coverage, key).health, key).toMatchObject({ relation: "component", status: "not_received" });
      expect(healthFacet(notReceived.coverage, key).tone, key).toBe("unknown");
    }
    // UP 인데 까닭이 실린 경우(알림 서버가 장애로 넘기기 전의 실패) — 감시의 상태(정상)를 따르고 이름이 실린 구성 요소만 장애로 가르지 않는다 · 까닭은 자세히 보기에 남는다
    const pending = await builtWith({ monitors: monitorsWith({ without: ["backend-deps"], extra: [{ name: "backend-deps", status: "UP", down_since: "", reason: "정상이 아닌 구성 요소: redis" }] }) });
    for (const key of Object.values(BACKEND_COMPONENTS)) {
      const link = watchOf(pending.coverage, key).health.monitors.find((candidate) => candidate.name === "backend-deps")!;
      expect(link.componentStatus, key).toBeNull();
      expect(watchOf(pending.coverage, key).health.status, key).toBe("up");
    }
    expect(sectionRows(details(pending, "ci-agent-158", "backend-redis"), "헬스 감시")[0]).toBe("backend-deps: 구성 요소로 직접 · 정상 · 까닭: 정상이 아닌 구성 요소: redis");
  });

  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - 까닭에서 가르지 않는 감시(llm · observe)는 감시의 상태를 그대로 따른다", async () => {
    const result = await builtWith({ monitors: monitorsWith({ down: { llm: "status 503 (ollama_unreachable)", observe: "정상이 아닌 구성 요소: redis" } }) });
    expect(watchOf(result.coverage, "ci-agent-164/llm-ollama").health.status).toBe("down");
    expect(watchOf(result.coverage, "ci-agent-158/observe-postgres").health.status).toBe("down");
    // backend-redis 는 observe 의 구성 요소이기도 하다 — 하나라도 장애면 장애
    expect(watchOf(result.coverage, BACKEND_COMPONENTS.redis).health.status).toBe("down");
    expect(watchOf(result.coverage, BACKEND_COMPONENTS.postgres).health.status).toBe("up");
  });

  it("구성 요소로 보는 컨테이너는 구성 요소로 직접 본다 - 자세히 보기에 한계의 글(그 감시의 앱이 죽으면 함께 보이지 않는다)", async () => {
    const result = await builtWith();
    const limits = (server: string, name: string) => sectionRows(details(result, server, name), "헬스 감시").filter((row) => row.startsWith("한계("));
    expect(limits("ci-agent-164", "llm-ollama")).toEqual([
      "한계(llm): llm-wrapper 이 죽으면 llm 감시는 이 컨테이너를 함께 확인하지 못한다 — 그때 이 감시의 장애는 이 컨테이너의 장애가 아닐 수 있다",
    ]);
    expect(limits("ci-agent-158", "observe-postgres")).toEqual([
      "한계(observe): observe-app 이 죽으면 observe 감시는 이 컨테이너를 함께 확인하지 못한다 — 그때 이 감시의 장애는 이 컨테이너의 장애가 아닐 수 있다",
    ]);
    expect(limits("ci-agent-158", "backend-redis").map((row) => row.split(":")[0]).sort()).toEqual(["한계(backend-deps)", "한계(observe)"]);
    // 대조: 직접 · 간접 감시만 걸린 컨테이너에는 한계의 줄이 없다
    expect(limits("ci-agent-158", "backend-app-blue")).toEqual([]);
    expect(limits("ci-agent-158", "backend-nginx")).toEqual([]);
  });
});

// ── 불변식 5: 자원뿐의 장치 ──
// 운영 구성의 자원뿐 목록이 [] 인 것은 traffic-watch-coverage.test.ts 의 "운영에서 없다"가 본다.

/** 어느 표에도 없는 컨테이너 — backend 프로젝트의 묶음에 든다. */
const UNWATCHED = { name: "backend-sidecar-probe", project: "study-note-deploy-system-backend", state: "running" };

describe("어느 표에도 없는 컨테이너는 자원뿐으로 갈린다", () => {
  it("어느 표에도 없는 컨테이너는 자원뿐으로 갈린다 - 로그 · 통신 · 헬스 감시 · 엣지 감시자 어디에도 없으면 자원뿐 · 자세히 보기와 묶음과 읽히는 이름에 감시 빈틈", async () => {
    const result = await builtWith({}, productionWatchContainers({ extra: { "ci-agent-158": [UNWATCHED] } }));
    expect(result.coverage.containers.size).toBe(32);
    expect(onlyResourceKeys(result.coverage)).toEqual(["ci-agent-158/backend-sidecar-probe"]);
    const watch = watchOf(result.coverage, "ci-agent-158/backend-sidecar-probe");
    expect([watch.log.state, watch.traffic.state, watch.health.relation]).toEqual(["not_sending", "not_target", "none"]);
    expect(containerWatchLabel("실행 중(running)", watch)).toContain("감시 빈틈(자원 지표뿐)");
    const now = details(result, "ci-agent-158", "backend-sidecar-probe").sections.find((section) => section.title === "지금")!.rows;
    expect(now.find((row) => row.label === "감시 빈틈")).toMatchObject({ tone: "problem" });
    const box = result.map.boxes.find((candidate) => candidate.server === "ci-agent-158")!;
    const group = box.groups.find((candidate) => (candidate.containers ?? []).some((chip) => chip.name === UNWATCHED.name))!;
    const row = groupWatchDetails({ view: result.view, box, group, coverage: result.coverage }).sections[0].rows.find((candidate) => candidate.label === UNWATCHED.name)!;
    expect(row.value).toMatch(/^감시 빈틈\(자원 지표뿐\) · /);
    expect(row.tone).toBe("problem");
  });

  it("어느 표에도 없는 컨테이너는 자원뿐으로 갈린다 - 헬스 감시 목록을 받지 못하면 자원뿐으로 단정하지 않는다", async () => {
    const { coverage } = await builtWith({ monitors: monitorsFailed }, productionWatchContainers({ extra: { "ci-agent-158": [UNWATCHED] } }));
    expect(onlyResourceKeys(coverage)).toEqual([]);
  });
});

// ── 서버 쪽 해석과 브라우저 쪽 재해석 ──

/** 칩마다 갈래 넷 · 헬스의 관계 · 상태 · 이어진 감시(구성 요소의 상태 포함) · 자원뿐 — 비교할 꼴. */
function coverageShape(coverage: TrafficWatchCoverage): unknown {
  return {
    containers: [...coverage.containers.values()].map((watch) => ({
      key: watch.key, log: watch.log.state, logService: watch.log.service, health: watch.health.relation, status: watch.health.status, onlyResource: watch.onlyResource,
      facets: watch.facets, monitors: watch.health.monitors.map((link) => `${link.name}|${link.relation}|${link.monitor?.status ?? "-"}|${link.componentStatus ?? "-"}`),
    })),
    unmatched: coverage.unmatchedMonitors.map(({ monitor, why }) => `${monitor.name}|${why}`),
  };
}

describe("서버 쪽 해석과 브라우저 쪽 재해석은 같은 갈래를 낸다", () => {
  it("서버 쪽 해석과 브라우저 쪽 재해석은 같은 갈래를 낸다 - alert-proxy · 구성 요소의 까닭 · 드물게 보내는 앱 · 자원뿐인 컨테이너가 든 지도", async () => {
    const cases: { name: string; upstream: WatchUpstream }[] = [
      { name: "구성 요소 장애 · alert-proxy 장애", upstream: { monitors: monitorsWith({ down: { "backend-deps": "정상이 아닌 구성 요소: redis, embedding" }, extra: [alertProxyRow("DOWN", "connect http://10.20.30.40:80 refused")] }) } },
      { name: "목록 받지 못함 · 통계에 새 서비스", upstream: { monitors: monitorsFailed, logs: () => envelope(observeLogStatsData(["front", "backend", "observe", "alert"])) } },
      { name: "운영과 같음", upstream: {} },
    ];
    for (const { name, upstream } of cases) {
      const serverView = await productionWatchView(upstream, productionWatchContainers({ extra: { "ci-agent-158": [UNWATCHED] } }));
      const state = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(serverView)) });
      expect(state.brokenEvents, name).toBe(0);
      const shown = state.shown?.map;
      expect(shown?.ok, name).toBe(true);
      const browserView = (shown as { ok: true; value: TrafficMapView }).value;
      expect(coverageShape(built(browserView).coverage), name).toEqual(coverageShape(built(serverView).coverage));
    }
  });
});
