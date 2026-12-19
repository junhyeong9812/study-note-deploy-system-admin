/** 테스트 전용 — 통신 지도의 감시의 표시(traffic-watch-sources · traffic-watch-client · traffic-watch-coverage · TrafficMapBody)의 사례가 함께 쓰는 고정값과 도구.
 * - 응답의 꼴은 계약 그대로: 관측 서버 `GET /watch/rules`(observe README "걸려 있는 감시 규칙") · 알림 서버 `GET /monitors`(`{monitors:[{name, status, down_since, reason}], last_round_at, undelivered}`) ·
 *   관측 서버 `GET /logs/stats`(`{counts:[{hour, service, level, count}], from, to}`).
 * - 운영의 고정값: 알림 서버의 감시 이름 13(12-16 에 운영의 `/monitors` 에서 읽은 것) · 컨테이너 31(traffic-server-map-test-fakes 의 PRODUCTION_CONTAINERS) ·
 *   `.164` 의 통신은 `ci-cd-agent:unreadable` · `llm-nginx:unreadable`.
 * - 규칙의 수치는 일부러 관측 서버의 기본값과 다르게 둔다(기본값을 지어 그려도 통과하지 않게).
 * - 화면 모델은 실제 길로 만든다: 응답 → createTrafficWatchClient(서버 쪽 해석) → buildTrafficMapView. */
import { createTrafficWatchClient } from "@/features/traffic-map/lib/traffic-watch-client";
import type { TrafficWatchSnapshot } from "@/features/traffic-map/lib/traffic-watch-sources";
import { fakeMapServer, trafficMapSnapshotOf, type FakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import { PRODUCTION_CONTAINERS, productionEdges, type ProductionContainer } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import {
  buildTrafficMapView, type TrafficContainerServerView, type TrafficContainerSnapshot, type TrafficFiringRuleView, type TrafficMapView,
} from "@/features/traffic-map/lib/traffic-map-view";
import {
  FAKE_ALERT_SECRET, FAKE_ALERT_URL, FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, createRoutedFetch, jsonBody, type RoutedFetchHandler,
} from "@/shared/lib/upstream-test-fakes";

/** 화면이 그 지도를 받은 시각(traffic-server-map-test-fakes 의 eventOf 가 쓰는 fetchedAt) — 로그의 "최근" · 판정의 나이를 이때로 잰다. KST 13:10:05. */
export const WATCH_NOW_ISO = "2026-11-25T04:10:05.000Z";
export const WATCH_NOW = Date.parse(WATCH_NOW_ISO);

/** 운영 알림 서버의 감시 이름 13(12-16 — 모두 UP). */
export const PRODUCTION_MONITOR_NAMES = [
  "admin", "backend", "backend-deps", "claude-runner", "deploy-agent-backend", "deploy-agent-front", "deploy-agent-llm",
  "deploy-master", "front", "llm", "observe", "observe-undelivered", "practice-runner",
] as const;

/** 글자 규칙의 찾는 글자 — 응답에 섞어 보내도 화면 · 사건 어디에도 나오면 안 된다. */
export const LOG_PATTERN_MARKER = "pattern-text-marker-claude-limit-q7";

/** 운영의 수집 상태(`.164` 는 둘을 읽지 못함 — 12-13 · 12-15 운영). */
export function productionWatchMapServers(): FakeMapServer[] {
  return [
    fakeMapServer({ server: "ci-agent-158" }),
    fakeMapServer({ server: "ci-agent-164", missing: ["ci-cd-agent:unreadable", "llm-nginx:unreadable"] }),
    fakeMapServer({ server: "ci-agent-9" }),
  ];
}

// ── 관측 서버 `/watch/rules` ──

export type ObserveRuleRow = Record<string, unknown>;

/** 자원 규칙 여섯(README 의 차례) — 수치는 기본값과 다르다: 디스크 81 · 93% 3회 연속 최근 3분 · 메모리 77% 4분 풀림 71% · CPU 88% 7분 풀림 66% ·
 * 재시작 15분 안에 4회 · 지표 끊김 6분. */
export function observeResourceRules(): ObserveRuleRow[] {
  return [
    { rule: "disk_warning", scope: "server", threshold_pct: 81.0, resolve_margin_pct: 2.0, consecutive: 3, recent_ms: 180_000 },
    { rule: "disk_critical", scope: "server", threshold_pct: 93.0, resolve_margin_pct: 2.0, consecutive: 3, recent_ms: 180_000 },
    { rule: "memory", scope: "server", threshold_pct: 77.0, for_ms: 240_000, resolve_pct: 71.0, resolve_for_ms: 300_000 },
    { rule: "cpu", scope: "server", threshold_pct: 88.0, for_ms: 420_000, resolve_pct: 66.0, resolve_for_ms: 300_000 },
    { rule: "restarts", scope: "container", increase: 4, window_ms: 900_000 },
    { rule: "silent", scope: "server", after_ms: 360_000 },
  ];
}

export interface LogSilentServiceRow {
  service: string;
  server: string;
  threshold_ms: number;
  firing: boolean | null;
  since: string | null;
  last_received_at: string | null;
}

/** 운영의 로그 무소식 감시 대상 둘(12-16 — backend@ci-agent-158 · front@ci-agent-9 · 기준 10분 · 발화 아님 · 마지막 수신이 방금). */
export function productionLogSilentServices(): LogSilentServiceRow[] {
  return [
    { service: "backend", server: "ci-agent-158", threshold_ms: 600_000, firing: false, since: null, last_received_at: "2026-11-25T04:09:30.000Z" },
    { service: "front", server: "ci-agent-9", threshold_ms: 600_000, firing: false, since: null, last_received_at: "2026-11-25T04:09:20.000Z" },
  ];
}

/** 관측 서버 `/watch/rules` 의 data(README 의 꼴 · 글자 규칙에는 찾는 글자 칸까지 일부러 섞는다 — 받는 쪽이 버려야 한다). */
export function observeWatchRulesData(overrides: {
  rules?: unknown; judging?: unknown; lastJudgedAt?: unknown; services?: unknown; all?: unknown; logPatterns?: unknown;
} = {}): Record<string, unknown> {
  return {
    resource_rules: { remind_every_ms: 3_600_000, sample_interval_ms: 30_000, rules: "rules" in overrides ? overrides.rules : observeResourceRules() },
    log_silent: {
      judging: "judging" in overrides ? overrides.judging : true,
      last_judged_at: "lastJudgedAt" in overrides ? overrides.lastJudgedAt : "2026-11-25T04:09:50.000Z",
      services: "services" in overrides ? overrides.services : productionLogSilentServices(),
      all: "all" in overrides ? overrides.all : { threshold_ms: 900_000, firing: false, since: null, last_received_at: "2026-11-25T04:09:30.000Z" },
    },
    log_patterns: "logPatterns" in overrides ? overrides.logPatterns : [
      { name: "claude_limit", service: "backend", severity: "warning", pattern: LOG_PATTERN_MARKER, regex: LOG_PATTERN_MARKER },
      { name: "claude_escalated", service: "backend", severity: "info", pattern: LOG_PATTERN_MARKER },
    ],
  };
}

// ── 알림 서버 `/monitors` ──

export interface AlertMonitorRow {
  name: string;
  status: string;
  down_since: string;
  reason: string;
}

/** 알림 서버 `/monitors` 의 data — 기본은 운영의 13 모두 UP. down 은 이름 → 까닭(DOWN · 12:50 KST 부터), unknown 은 UNKNOWN 으로, extra 는 뒤에 더하는 줄, without 은 뺄 이름. */
export function alertMonitorsData(options: {
  down?: Readonly<Record<string, string>>; unknown?: readonly string[]; extra?: readonly AlertMonitorRow[]; without?: readonly string[];
} = {}): Record<string, unknown> {
  const rows: AlertMonitorRow[] = PRODUCTION_MONITOR_NAMES.filter((name) => !(options.without ?? []).includes(name)).map((name) => (
    options.down !== undefined && name in options.down ? { name, status: "DOWN", down_since: "2026-11-25T03:50:00Z", reason: options.down[name] }
      : (options.unknown ?? []).includes(name) ? { name, status: "UNKNOWN", down_since: "", reason: "" }
        : { name, status: "UP", down_since: "", reason: "" }));
  return { monitors: [...rows, ...(options.extra ?? [])], last_round_at: "2026-11-25T04:09:58Z", undelivered: 0 };
}

// ── 관측 서버 `/logs/stats` ──

/** 운영에서 로그를 보내는 서비스(앱의 SERVER_NAME — 배포 에이전트는 서버 이름). */
export const PRODUCTION_LOG_SERVICES = ["front", "backend", "llm-wrapper", "admin", "ci-master", "ci-agent-9", "ci-agent-158", "ci-agent-164"] as const;

/** 관측 서버 `/logs/stats` 의 data — 서비스마다 02:00Z · 03:00Z 의 두 시간대(마지막 시간대 = 03:00Z, 끝 = 04:00Z — 화면의 지금 04:10:05Z 에서 2시간 안). */
export function observeLogStatsData(services: readonly string[] = PRODUCTION_LOG_SERVICES): Record<string, unknown> {
  const counts = services.flatMap((service) => [
    { hour: "2026-11-24T02:00:00Z", service, level: "info", count: 0 },
    { hour: "2026-11-25T02:00:00Z", service, level: "info", count: 12 },
    { hour: "2026-11-25T03:00:00Z", service, level: "warning", count: 3 },
  ]);
  return { counts, from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z" };
}

// ── 응답을 화면 모델로(실제 길) ──

export interface WatchUpstream {
  rules?: RoutedFetchHandler;
  monitors?: RoutedFetchHandler;
  logs?: RoutedFetchHandler;
}

export function envelope(data: unknown, status = 200): Response {
  return jsonBody({ success: true, data }, status);
}

/** 가짜 관측 · 알림 서버(세 경로만) — 처리기가 없는 경로는 운영의 정상 응답. */
export function watchUpstreamFetch(upstream: WatchUpstream = {}) {
  return createRoutedFetch((url, init) => {
    if (url.origin === new URL(FAKE_OBSERVE_URL).origin && url.pathname === "/watch/rules") return (upstream.rules ?? (() => envelope(observeWatchRulesData())))(url, init);
    if (url.origin === new URL(FAKE_OBSERVE_URL).origin && url.pathname === "/logs/stats") return (upstream.logs ?? (() => envelope(observeLogStatsData())))(url, init);
    if (url.origin === new URL(FAKE_ALERT_URL).origin && url.pathname === "/monitors") return (upstream.monitors ?? (() => envelope(alertMonitorsData())))(url, init);
    throw new Error(`unexpected upstream ${url.pathname}`);
  });
}

/** 세 경로를 서버 쪽 클라이언트로 읽은 감시의 몫. */
export async function readWatchSnapshot(upstream: WatchUpstream = {}): Promise<TrafficWatchSnapshot> {
  const client = createTrafficWatchClient({
    observeUrl: FAKE_OBSERVE_URL, observeSecret: FAKE_OBSERVE_SECRET, alertUrl: FAKE_ALERT_URL, alertSecret: FAKE_ALERT_SECRET, fetch: watchUpstreamFetch(upstream),
  });
  const [rules, monitors, logHours] = await Promise.all([client.watchRules(), client.monitors(), client.logHours()]);
  return { rules, monitors, logHours };
}

/** 운영의 컨테이너 31 — 값(CPU · 메모리 · 재시작) · 측정 시각을 채운다(backend-app-blue 는 3.5% · 720,000,000 B · 2회). values 로 컨테이너마다 바꾼다.
 * extra 는 서버 → 뒤에 더하는 컨테이너(운영에 없는 컨테이너로 표의 장치를 볼 때). */
export function productionWatchContainers(options: {
  firing?: TrafficFiringRuleView[] | null; staleServers?: readonly string[]; measuredAt?: string | null;
  values?: Readonly<Record<string, Partial<{ cpuPct: number | null; memUsed: number | null; restarts: number | null; state: string | null }>>>;
  without?: readonly string[];
  extra?: Readonly<Record<string, readonly ProductionContainer[]>>;
} = {}): TrafficContainerSnapshot {
  const servers: TrafficContainerServerView[] = PRODUCTION_CONTAINERS.map((entry) => ({
    server: entry.server,
    measuredAt: options.measuredAt === undefined ? "2026-11-25T04:09:45.000Z" : options.measuredAt,
    stale: (options.staleServers ?? []).includes(entry.server),
    ageMilliseconds: (options.staleServers ?? []).includes(entry.server) ? 70 * 60_000 : 20_000,
    containers: [...entry.containers, ...(options.extra?.[entry.server] ?? [])].filter((container) => !(options.without ?? []).includes(container.name)).map((container) => ({
      name: container.name, project: container.project, state: container.state,
      cpuPct: container.name === "backend-app-blue" ? 3.5 : 0.4,
      memUsed: container.name === "backend-app-blue" ? 720_000_000 : 50_000_000,
      restarts: container.name === "backend-app-blue" ? 2 : 0,
      ...(options.values?.[`${entry.server}/${container.name}`] ?? {}),
    })),
  }));
  return { ok: true, readAt: "2026-11-25T04:10:00.000Z", servers, firing: options.firing === undefined ? [] : options.firing };
}

/** 선(운영과 같은 꼴) · 수집 상태 · 컨테이너 · 감시 → 화면 모델. */
export function watchViewOf(containers: TrafficContainerSnapshot, watch: TrafficWatchSnapshot, servers: FakeMapServer[] = productionWatchMapServers()): TrafficMapView {
  return buildTrafficMapView({ ...trafficMapSnapshotOf([], servers), edges: productionEdges() }, containers, watch);
}

/** 운영과 같은 모습(컨테이너 31 · 감시 13 모두 정상 · 로그 · 통신 정상) — upstream 으로 출처마다 바꾼다. */
export async function productionWatchView(upstream: WatchUpstream = {}, containers: TrafficContainerSnapshot = productionWatchContainers()): Promise<TrafficMapView> {
  return watchViewOf(containers, await readWatchSnapshot(upstream));
}
