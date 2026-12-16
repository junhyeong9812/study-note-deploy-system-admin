/** 컨테이너마다 감시의 갈래 넷(순수 — 브라우저 조각도 쓴다: 서버 모듈 · 설정 · 클라이언트 · fetch 를 값으로 가져오지 않는다).
 * 그림 모델(traffic-server-boxes)의 칩 + 화면 모델(traffic-map-view — 자원 지표 · 통신 · 감시의 출처 셋) → 칩마다
 * - 자원 지표: 들어옴 / 오래됨 / 낡음을 모름 · 재시작 규칙이 이 컨테이너에 넘어 있는가.
 * - 로그: 보냄 · 최근에 들어옴 / 보내는 대상인데 안 들어옴(전체 무소식 감시가 발화 중이면 대상이 아닌 서비스도) / 무소식 감시 대상이 아닌 서비스가 조용함 / 조용한데 대상인지 모름(규칙을 받지 못함) / 로그를 보내지 않는 컨테이너 / (쉬는 자리) 활성 자리가 보냄 / 받지 못함.
 * - 통신: 접속 기록을 읽음 / 읽지 못함 / 읽는 대상이 아님 / 이 서버의 수집이 밀림(읽는지 모름) / 이 서버의 수집 상태를 받지 못함.
 * - 헬스 감시: 직접 / 간접 / 없음 / (쉬는 자리) 활성 자리만 감시 + 지금 상태(감시 이름의 고정 표 — HEALTH_MONITOR_CONTAINERS).
 * 어느 갈래에서도 감시되지 않는 컨테이너(자원 지표뿐)를 가르고, 표에 없거나 지도의 컨테이너와 잇지 못한 감시는 따로 낸다.
 * 고정 표 셋(헬스 감시 · 로그를 보내는 앱 · 통신을 읽는 컨테이너)은 저장소의 설정에서 옮긴 것이다 — 근거는 표마다의 주석.
 * 받지 못한 출처의 갈래는 "받지 못함"이다(정상 · 없음으로 보이지 않는다). 자세히 보기의 글(containerWatchDetails · groupWatchDetails)도 여기서 만든다. */
import { formatDuration, formatKoreanTime } from "@/features/deploys/lib/deploy-format";
import { LOG_QUERY_DEFAULT_LIMIT } from "@/features/logs/lib/log-query";
import { logsHref } from "@/features/logs/ui/logs-address";
import { formatBytes, formatPercent } from "@/features/resources/lib/resource-format";
import { resourcesHref } from "@/features/resources/lib/resources-query";
import type { DependencyLine, DependencyName, DependencyServiceName } from "@/features/traffic-map/lib/dependency-lines";
import {
  SERVICE_HOME_SERVERS, slotBaseOf, type ContainerChip, type ServerBox, type ServiceGroup, type TrafficServerMap,
} from "@/features/traffic-map/lib/traffic-server-boxes";
import type { TrafficContainerView, TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import {
  SERVER_RULE_NAMES, type LogSilentLine, type LogSilentServiceLine, type ResourceRuleView, type WatchMonitorView, type WatchReceived,
} from "@/features/traffic-map/lib/traffic-watch-sources";
import { UPSTREAM_FAILURE_MESSAGES } from "@/shared/lib/upstream-result";

// ── 고정 표 ──

/** 컨테이너를 가리키는 법 — 이름 그대로 · 블루/그린 두 자리의 바탕 이름(`front-app` → `front-app-blue` · `front-app-green`) ·
 * 그 서비스가 사는 서버의 컨테이너(`ci-cd-agent` 는 서버마다 하나 — 배포 에이전트의 감시는 서비스의 서버로 가른다). */
export type WatchContainerTarget = { container: string; onServerOf?: string } | { slots: string };

/** 헬스 감시 이름 → 컨테이너(알림 서버 `src/main/resources/monitors.yml` 의 열둘 + 알림 서버가 스스로 더하는 `observe-undelivered`).
 * 직접 = 그 서비스의 앱(또는 그 컨테이너 자신)을 보는 감시. 간접 = 그 감시가 거쳐 가는 nginx · 그 감시가 구성 요소로 보는 컨테이너
 * (`backend-deps` 의 components = DB · Redis · 검색 엔진 · 임베딩 — backend DependencyHealthController · `llm` 의 /health 는 ollama 가 없으면 503 —
 * llm wrapper/src/app/api.py · `observe` 의 /health 는 Redis(backend 의 것 — observe docker-compose.yml 의 주석) · DB 에 닿지 못하면 503 — observe README "헬스").
 * 이 표에 없는 감시 이름은 버리지 않고 "컨테이너와 잇지 못한 감시"로 낸다. */
export const HEALTH_MONITOR_CONTAINERS: Readonly<Record<string, { direct: readonly WatchContainerTarget[]; indirect: readonly WatchContainerTarget[] }>> = {
  front: { direct: [{ slots: "front-app" }], indirect: [{ container: "front-nginx" }] },
  backend: { direct: [{ slots: "backend-app" }], indirect: [{ container: "backend-nginx" }] },
  "backend-deps": {
    direct: [{ slots: "backend-app" }],
    indirect: [{ container: "backend-nginx" }, { container: "backend-postgres" }, { container: "backend-redis" }, { container: "backend-es" }, { container: "backend-embedding" }],
  },
  llm: { direct: [{ slots: "llm-wrapper" }], indirect: [{ container: "llm-nginx" }, { container: "llm-ollama" }] },
  "deploy-master": { direct: [{ container: "ci-cd-master" }], indirect: [] },
  "deploy-agent-front": { direct: [{ container: "ci-cd-agent", onServerOf: "front" }], indirect: [] },
  "deploy-agent-backend": { direct: [{ container: "ci-cd-agent", onServerOf: "backend" }], indirect: [] },
  "deploy-agent-llm": { direct: [{ container: "ci-cd-agent", onServerOf: "llm-wrapper" }], indirect: [] },
  observe: { direct: [{ slots: "observe-app" }], indirect: [{ container: "observe-nginx" }, { container: "observe-postgres" }, { container: "backend-redis" }] },
  "observe-undelivered": { direct: [{ slots: "observe-app" }], indirect: [] },
  admin: { direct: [{ slots: "admin-app" }], indirect: [{ container: "admin-nginx" }] },
  "claude-runner": { direct: [{ container: "claude-runner" }], indirect: [] },
  "practice-runner": { direct: [{ container: "runner-app" }], indirect: [] },
};

/** 로그를 보내는 앱 → 로그의 서비스 이름(앱의 `SERVER_NAME` — 로그 줄 `requestId:server-name:message` 의 가운데 · 각 저장소의 docker-compose.yml ·
 * ci-cd `.env.example`). 배포 에이전트는 서버마다 `SERVER_NAME` 이 그 서버의 이름이다(`ci-agent-158`) — service null 은 "그 서버의 이름".
 * 이 밖(observe · alert · claude-runner · runner-app · nginx · DB …)은 관측 서버로 로그를 보내지 않는다. */
export const LOG_SENDING_CONTAINERS: readonly { target: WatchContainerTarget; service: string | null }[] = [
  { target: { slots: "front-app" }, service: "front" },
  { target: { slots: "backend-app" }, service: "backend" },
  { target: { slots: "llm-wrapper" }, service: "llm-wrapper" },
  { target: { slots: "admin-app" }, service: "admin" },
  { target: { container: "ci-cd-master" }, service: "ci-master" },
  { target: { container: "ci-cd-agent" }, service: null },
];

/** 통신 수집(배포 에이전트 — `TRAFFIC_CONTAINERS`)이 접속 기록을 읽는 컨테이너 — 서비스마다의 nginx 와 배포의 마스터 · 에이전트
 * (ci-cd `.env.example` · 운영의 `missing` 에 `ci-cd-agent:unreadable` · `llm-nginx:unreadable`). 앱 컨테이너는 직접 읽지 않는다(그 앞의 nginx 를 읽는다). */
export const TRAFFIC_READ_CONTAINERS: readonly string[] = [
  "front-nginx", "admin-nginx", "alert-nginx", "backend-nginx", "observe-nginx", "llm-nginx", "ci-cd-master", "ci-cd-agent",
];

/** 컨테이너 → 의존 헬스의 줄(의존 연결 — dependency-lines 의 닫힌 표의 짝). 앱은 그 서비스가 알리는 의존 전부, 의존 컨테이너는 그것을 알리는 서비스마다. */
export const CONTAINER_DEPENDENCIES: readonly { target: WatchContainerTarget; lines: readonly { service: DependencyServiceName; dependency: DependencyName }[] }[] = [
  { target: { slots: "backend-app" }, lines: [{ service: "backend", dependency: "elasticsearch" }, { service: "backend", dependency: "embedding" }, { service: "backend", dependency: "redis" }, { service: "backend", dependency: "postgres" }] },
  { target: { slots: "observe-app" }, lines: [{ service: "observe", dependency: "redis" }, { service: "observe", dependency: "postgres" }] },
  { target: { slots: "llm-wrapper" }, lines: [{ service: "llm-wrapper", dependency: "ollama" }] },
  { target: { container: "backend-es" }, lines: [{ service: "backend", dependency: "elasticsearch" }] },
  { target: { container: "backend-embedding" }, lines: [{ service: "backend", dependency: "embedding" }] },
  { target: { container: "backend-redis" }, lines: [{ service: "backend", dependency: "redis" }, { service: "observe", dependency: "redis" }] },
  { target: { container: "backend-postgres" }, lines: [{ service: "backend", dependency: "postgres" }] },
  { target: { container: "observe-postgres" }, lines: [{ service: "observe", dependency: "postgres" }] },
  { target: { container: "llm-ollama" }, lines: [{ service: "llm-wrapper", dependency: "ollama" }] },
];

/** 규칙의 이름(관측 서버의 규칙 글자 → 화면의 낱말). */
export const RESOURCE_RULE_LABELS: Readonly<Record<string, string>> = {
  disk_warning: "디스크(경고)", disk_critical: "디스크(위험)", memory: "메모리", cpu: "CPU", restarts: "재시작", silent: "지표 끊김",
};

/** 로그가 "최근에 들어옴"인 창 — 시 단위 통계의 마지막 시간대가 끝난 때(또는 정확한 마지막 수신)가 이 안. */
export const LOG_RECENT_MILLISECONDS = 2 * 60 * 60_000;
/** 로그 무소식 감시의 판정이 "지금의 사실"인 나이 — 판정이 이보다 오래됐으면 보류로 읽는다(관측 서버의 판정 바퀴 30초의 세 배). */
export const LOG_JUDGED_FRESH_MILLISECONDS = 90_000;
/** 지금보다 미래인 시각을 받아들이는 폭 — 서버 사이의 시계 차. 이보다 미래면 시계 어긋남이나 깨진 값이라 신선하다고 보지 않는다. */
export const FUTURE_TOLERANCE_MILLISECONDS = 60_000;

// ── 갈래 ──

export type WatchFacetName = "resource" | "log" | "traffic" | "health";
/** ok 감시되고 정상 · problem 문제(안 들어옴 · 못 읽음 · 장애 · 규칙 발화) · neutral 대상 아님 · unknown 받지 못함 · 모름 */
export type WatchTone = "ok" | "problem" | "neutral" | "unknown";

/** 칩의 표시 하나 — 글자(모양)로도 갈린다(색에만 기대지 않는다). */
export interface WatchFacet {
  facet: WatchFacetName;
  glyph: string;
  tone: WatchTone;
  /** 읽히는 글(단추의 이름 · 범례와 같은 낱말) */
  text: string;
}

export type ResourceState = "in" | "stale" | "freshness_unknown";
/** quiet 최근에 로그가 없지만 무소식 감시의 대상이 아닌 서비스(조용한 것이 정상일 수 있다 — 문제로 그리지 않는다) ·
 * quiet_target_unknown 최근에 로그가 없는데 감시 규칙을 받지 못해 무소식 감시의 대상인지 모른다(정상으로도 문제로도 단정하지 않는다) ·
 * absent_all_silent 최근에 로그가 없고 "전체" 무소식 감시가 지금 발화 중이다(서비스마다의 대상이 아니어도 조용함으로 가리지 않는다) */
export type LogState = "recent" | "absent" | "absent_all_silent" | "quiet" | "quiet_target_unknown" | "not_sending" | "active_slot" | "unknown";
/** behind 그 서버의 통신 수집이 밀렸거나 읽은 적이 없다(화면 모델의 behind) — 지금 읽고 있는지 모른다 */
export type TrafficState = "read" | "unreadable" | "not_target" | "behind" | "unknown";
export type HealthRelation = "direct" | "indirect" | "none" | "active_slot";
/** up 모두 정상 · down 하나라도 장애 · unknown 확인 전(알림 서버의 UNKNOWN) · not_listed 걸린 감시 가운데 받은 목록에 없는 것이 있음 ·
 * not_received 감시 목록을 받지 못함 · null 걸린 감시 없음 */
export type HealthStatus = "up" | "down" | "unknown" | "not_listed" | "not_received" | null;

export interface LinkedMonitor {
  name: string;
  relation: "direct" | "indirect";
  /** 알림 서버가 준 지금의 상태 — 목록을 받지 못했거나 받은 목록에 이 감시가 없으면 null */
  monitor: WatchMonitorView | null;
  /** 목록은 받았는데 이 감시가 없다 — 상태를 확인하지 못했다 */
  notListed: boolean;
}

export interface ContainerWatch {
  /** `<서버>/<컨테이너>` */
  key: string;
  server: string;
  name: string;
  resource: { state: ResourceState; restartsFiring: boolean | null };
  log: { state: LogState; service: string | null; silentLine: LogSilentServiceLine | null; lastHourAt: string | null };
  traffic: { state: TrafficState };
  health: { relation: HealthRelation; status: HealthStatus; monitors: LinkedMonitor[] };
  /** 어느 갈래에서도 감시되지 않는다(자원 지표뿐) — 로그를 보내지 않고 · 통신을 읽는 대상이 아니고 · 걸린 헬스 감시가 없다(감시 목록을 받았을 때만 가른다) */
  onlyResource: boolean;
  facets: WatchFacet[];
}

/** 컨테이너와 잇지 못한 감시 — not_in_table 이름이 표에 없음 · no_container 표의 컨테이너가 지금 지도에 없음. */
export interface UnmatchedMonitor {
  monitor: WatchMonitorView;
  why: "not_in_table" | "no_container";
}

export interface TrafficWatchCoverage {
  containers: Map<string, ContainerWatch>;
  unmatchedMonitors: UnmatchedMonitor[];
  /** 로그 무소식 감시의 판정이 지금의 사실인가(판정 중 · 판정이 90초 안) — 규칙을 받지 못했으면 null */
  logJudgedNow: boolean | null;
  /** "전체" 무소식 감시가 지금 발화 중이다(판정이 지금의 사실이고 all.firing=true) — 그 줄, 아니면 null */
  logAllSilentFiring: LogSilentLine | null;
}

export function containerWatchKey(server: string, name: string): string {
  return `${server}/${name}`;
}

/** 이 표의 대상이 그 서버의 그 컨테이너인가. */
function targetMatches(target: WatchContainerTarget, name: string, server: string, serverOf: (service: string) => string | null): boolean {
  if ("slots" in target) return slotBaseOf(name) === target.slots;
  if (target.container !== name) return false;
  return target.onServerOf === undefined || serverOf(target.onServerOf) === server;
}

/** 그 서비스가 사는 서버 — 컨테이너가 있는 묶음이 있는 첫 서버(그림의 차례), 없으면 이름의 표(집 서버)의 첫 서버. */
function serverOfService(map: TrafficServerMap, service: string): string | null {
  const box = map.boxes.find((candidate) => candidate.groups.some((group) => group.service === service && (group.containers?.length ?? 0) > 0));
  return box?.server ?? SERVICE_HOME_SERVERS[service]?.[0] ?? null;
}

const STATUS_WEIGHT: Readonly<Record<WatchMonitorView["status"], number>> = { UP: 0, UNKNOWN: 1, DOWN: 2 };
const DURATION_UNITS = [[3_600_000, "시간"], [60_000, "분"]] as const;

/** 감시의 기준 시간 — 시간 · 분으로 나누어떨어지면 그 단위로("10분" · "1시간"), 아니면 formatDuration. */
export function formatWatchDuration(milliseconds: number): string {
  for (const [unit, label] of DURATION_UNITS) if (milliseconds >= unit && milliseconds % unit === 0) return `${milliseconds / unit}${label}`;
  return formatDuration(milliseconds);
}

function isFresh(at: string | null, referenceAt: number, window: number): boolean {
  if (at === null) return false;
  const time = Date.parse(at);
  return !Number.isNaN(time) && referenceAt - time <= window && time - referenceAt <= FUTURE_TOLERANCE_MILLISECONDS;
}

/** 칩의 표시 넷의 글자 · 결 · 글. */
function facetsOf(watch: Omit<ContainerWatch, "facets">): WatchFacet[] {
  const resource: WatchFacet = watch.resource.restartsFiring === true ? { facet: "resource", glyph: "!", tone: "problem", text: "자원 지표 들어옴 · 재시작 규칙 발화" }
    : watch.resource.state === "in" ? { facet: "resource", glyph: "✓", tone: "ok", text: "자원 지표 들어옴" }
      : watch.resource.state === "stale" ? { facet: "resource", glyph: "…", tone: "unknown", text: "자원 지표 오래됨" }
        : { facet: "resource", glyph: "?", tone: "unknown", text: "자원 지표의 낡음을 모름" };
  const logTexts: Readonly<Record<LogState, Omit<WatchFacet, "facet">>> = {
    recent: { glyph: "✓", tone: "ok", text: "로그 최근 2시간 안에 들어옴" },
    absent: { glyph: "✕", tone: "problem", text: "로그를 보내는 대상인데 안 들어옴" },
    absent_all_silent: { glyph: "✕", tone: "problem", text: "로그를 보내는 대상인데 안 들어옴 · 전체 무소식 감시 발화 중" },
    quiet: { glyph: "조", tone: "neutral", text: "로그 최근 2시간에 없음 · 무소식 감시 대상 아님" },
    quiet_target_unknown: { glyph: "?", tone: "unknown", text: "로그 최근 2시간에 없음 · 무소식 감시의 대상인지 받지 못함" },
    not_sending: { glyph: "–", tone: "neutral", text: "로그를 보내지 않는 컨테이너" },
    active_slot: { glyph: "활", tone: "neutral", text: "로그는 활성 자리가 보냄" },
    unknown: { glyph: "?", tone: "unknown", text: "로그 받지 못함" },
  };
  const trafficTexts: Readonly<Record<TrafficState, Omit<WatchFacet, "facet">>> = {
    read: { glyph: "✓", tone: "ok", text: "통신 접속 기록을 읽음" },
    unreadable: { glyph: "✕", tone: "problem", text: "통신 접속 기록을 읽지 못함" },
    not_target: { glyph: "–", tone: "neutral", text: "통신을 읽는 대상이 아님" },
    behind: { glyph: "…", tone: "unknown", text: "통신 수집이 밀림 — 읽는지 모름" },
    unknown: { glyph: "?", tone: "unknown", text: "통신 수집 상태 받지 못함" },
  };
  const { relation, status } = watch.health;
  const relationText = relation === "direct" ? "직접" : relation === "indirect" ? "간접" : "";
  const health: Omit<WatchFacet, "facet"> = relation === "none" ? { glyph: "–", tone: "neutral", text: "헬스 감시 없음" }
    : relation === "active_slot" ? { glyph: "활", tone: "neutral", text: "헬스 감시 활성 자리만 감시" }
      : status === "not_received" ? { glyph: "?", tone: "unknown", text: `헬스 감시 ${relationText} · 상태 받지 못함` }
        : status === "down" ? { glyph: "✕", tone: "problem", text: `헬스 감시 ${relationText} · 장애` }
          : status === "not_listed" ? { glyph: "?", tone: "unknown", text: `헬스 감시 ${relationText} · 상태 받지 못함(감시 목록에 없음)` }
          : status === "unknown" ? { glyph: "?", tone: "unknown", text: `헬스 감시 ${relationText} · 확인 전` }
            : { glyph: relation === "direct" ? "직" : "간", tone: "ok", text: `헬스 감시 ${relationText} · 정상` };
  return [resource, { facet: "log", ...logTexts[watch.log.state] }, { facet: "traffic", ...trafficTexts[watch.traffic.state] }, { facet: "health", ...health }];
}

/** 그림 모델 + 화면 모델 → 칩마다의 감시. referenceAt 은 그 지도를 받은 시각(ISO — 로그의 "최근" · 판정의 나이를 그 때로 잰다). */
export function buildTrafficWatchCoverage(map: TrafficServerMap, view: TrafficMapView, referenceAt: string): TrafficWatchCoverage {
  const reference = Date.parse(referenceAt);
  const { rules, monitors, logHours } = view.watch;
  const serverOf = (service: string) => serverOfService(map, service);
  const firing = view.containers.ok ? view.containers.firing : null;
  const logJudgedNow = rules.ok ? rules.value.logSilent.judging && isFresh(rules.value.logSilent.lastJudgedAt, reference, LOG_JUDGED_FRESH_MILLISECONDS) : null;
  const logAllSilentFiring = rules.ok && logJudgedNow === true && rules.value.logSilent.all?.firing === true ? rules.value.logSilent.all : null;
  const monitorByName = monitors.ok ? new Map(monitors.value.map((monitor) => [monitor.name, monitor])) : null;
  const matchedMonitors = new Set<string>();
  const containers = new Map<string, ContainerWatch>();

  for (const box of map.boxes) {
    for (const group of box.groups) {
      for (const chip of group.containers ?? []) {
        const name = chip.name;
        const server = box.server;
        const idle = chip.kind === "idle_slot";
        // 자원 지표
        const resource = {
          state: (box.stale ? "stale" : box.freshnessUnknown ? "freshness_unknown" : "in") as ResourceState,
          restartsFiring: firing === null ? null : firing.some((rule) => rule.rule === "restarts" && rule.server === server && rule.target === name),
        };
        // 로그
        const sender = LOG_SENDING_CONTAINERS.find((entry) => targetMatches(entry.target, name, server, serverOf));
        const service = sender === undefined ? null : sender.service ?? server;
        const silentLine = rules.ok && service !== null ? rules.value.logSilent.services.find((line) => line.service === service && line.server === server) ?? null : null;
        const hourLine = logHours.ok && service !== null ? logHours.value.services.find((line) => line.service === service) ?? null : null;
        // 무소식 감시의 대상이 아닌 서비스 — 규칙을 받았고 그 서비스의 줄이 어느 서버에도 없다("전체" 감시는 서비스마다의 대상으로 치지 않는다)
        const notSilentTarget = rules.ok && service !== null && !rules.value.logSilent.services.some((line) => line.service === service);
        let logState: LogState;
        if (service === null) logState = "not_sending";
        else if (idle) logState = "active_slot";
        else if (silentLine !== null && logJudgedNow === true && silentLine.firing === true) logState = "absent";
        else if (silentLine !== null) logState = isFresh(silentLine.lastReceivedAt, reference, LOG_RECENT_MILLISECONDS) ? "recent" : "absent";
        else if (logHours.ok) {
          // 시간대는 시작 시각으로 잰다(지금의 시간대는 끝이 원래 미래다) — 끝이 창 안 = 시작이 창 + 1시간 안
          logState = hourLine !== null && isFresh(hourLine.lastHourAt, reference, LOG_RECENT_MILLISECONDS + 3_600_000) ? "recent"
            : !rules.ok ? "quiet_target_unknown" : !notSilentTarget ? "absent" : logAllSilentFiring !== null ? "absent_all_silent" : "quiet";
        } else logState = "unknown";
        // 통신
        const collector = view.servers.find((candidate) => candidate.server === server);
        const trafficState: TrafficState = !TRAFFIC_READ_CONTAINERS.includes(name) ? "not_target" : chip.unreadable ? "unreadable"
          : collector === undefined ? "unknown" : collector.behind ? "behind" : "read";
        // 헬스 감시
        const links: LinkedMonitor[] = [];
        for (const [monitorName, entry] of Object.entries(HEALTH_MONITOR_CONTAINERS)) {
          const relation = entry.direct.some((target) => targetMatches(target, name, server, serverOf)) ? "direct"
            : entry.indirect.some((target) => targetMatches(target, name, server, serverOf)) ? "indirect" : null;
          if (relation === null) continue;
          matchedMonitors.add(monitorName);
          const monitor = monitorByName?.get(monitorName) ?? null;
          links.push({ name: monitorName, relation, monitor, notListed: monitorByName !== null && monitor === null });
        }
        const relation: HealthRelation = links.length === 0 ? "none" : idle ? "active_slot" : links.some((link) => link.relation === "direct") ? "direct" : "indirect";
        const worst = links.reduce<WatchMonitorView["status"] | null>((current, link) => (link.monitor === null ? current
          : current === null || STATUS_WEIGHT[link.monitor.status] > STATUS_WEIGHT[current] ? link.monitor.status : current), null);
        // 장애가 먼저 · 그다음 목록에 없음(받지 못함) · 확인 전 · 모두 정상일 때만 정상
        const status: HealthStatus = links.length === 0 ? null : monitorByName === null ? "not_received" : worst === "DOWN" ? "down"
          : links.some((link) => link.notListed) ? "not_listed" : worst === "UNKNOWN" ? "unknown" : "up";
        const watch = {
          key: containerWatchKey(server, name), server, name, resource,
          log: { state: logState, service, silentLine, lastHourAt: hourLine?.lastHourAt ?? null },
          traffic: { state: trafficState },
          health: { relation, status, monitors: links },
          onlyResource: service === null && trafficState === "not_target" && links.length === 0 && monitorByName !== null,
        };
        containers.set(watch.key, { ...watch, facets: facetsOf(watch) });
      }
    }
  }
  const unmatchedMonitors: UnmatchedMonitor[] = monitors.ok ? monitors.value.flatMap((monitor): UnmatchedMonitor[] => (
    !Object.hasOwn(HEALTH_MONITOR_CONTAINERS, monitor.name) ? [{ monitor, why: "not_in_table" }]
      : matchedMonitors.has(monitor.name) ? [] : [{ monitor, why: "no_container" }])) : [];
  return { containers, unmatchedMonitors, logJudgedNow, logAllSilentFiring };
}

/** 단추의 이름(읽히는 글) — 컨테이너 · 칩의 상태 · 갈래 넷의 요약. */
export function containerWatchLabel(chipStateText: string, watch: ContainerWatch): string {
  const gap = watch.onlyResource ? " · 감시 빈틈(자원 지표뿐)" : "";
  return `${watch.name} — ${chipStateText}${gap} · ${watch.facets.map((facet) => facet.text).join(" · ")}`;
}

// ── 자세히 보기의 글 ──

export interface WatchDetailRow {
  label: string;
  value: string;
  tone?: WatchTone;
}

export interface WatchDetailSection {
  title: string;
  rows: WatchDetailRow[];
}

export interface WatchDetails {
  title: string;
  sections: WatchDetailSection[];
  links: { label: string; href: string }[];
}

const NOT_RECEIVED = "받지 못함";
/** 문제 화면의 주소 — incidents-query 의 INCIDENTS_PATH 와 같은 값(그 파일은 node:crypto 를 가져와 브라우저 조각이 값으로 닿을 수 없다). */
const INCIDENTS_SCREEN_PATH = "/incidents";

/** 받지 못한 출처의 글 — 까닭과(있으면) HTTP 상태 · 404 는 그 조회가 없는 판. */
export function notReceivedText(received: WatchReceived<unknown>): string {
  if (received.ok) return "";
  if (received.status === 404) return `${NOT_RECEIVED}(그 조회가 없는 판 — HTTP 404)`;
  return `${NOT_RECEIVED}(${UPSTREAM_FAILURE_MESSAGES[received.reason]}${received.status !== null ? ` · HTTP ${received.status}` : ""})`;
}

function timeText(at: string | null): string {
  return at === null ? "없음" : formatKoreanTime(at);
}

/** 규칙의 수치 — 규칙마다의 칸으로 한 줄. */
function ruleNumbersText(rule: ResourceRuleView): string {
  const { numbers } = rule;
  const value = (field: keyof typeof numbers, format: (number: number) => string) => (numbers[field] === undefined ? "?" : format(numbers[field]!));
  const percent = (number: number) => `${number}%`;
  switch (rule.rule) {
    case "disk_warning":
    case "disk_critical":
      return `루트 디스크 ≥ ${value("threshold_pct", percent)} ${value("consecutive", String)}회 연속(최근 ${value("recent_ms", formatWatchDuration)})`;
    case "memory":
    case "cpu":
      return `≥ ${value("threshold_pct", percent)} 가 ${value("for_ms", formatWatchDuration)} 동안 · 풀림 < ${value("resolve_pct", percent)}`;
    case "restarts":
      return `${value("window_ms", formatWatchDuration)} 안에 재시작 ${value("increase", String)}회 이상`;
    case "silent":
      return `지표가 ${value("after_ms", formatWatchDuration)} 넘게 오지 않음`;
    default:
      return Object.entries(numbers).map(([field, number]) => `${field} ${number}`).join(" · ") || "수치 없음";
  }
}

/** 규칙 줄들 — 고정된 이름의 차례로 · 수치(/watch/rules)와 발화(/metrics/latest 의 firing). 규칙을 받지 못했거나 그 목록에 없는 규칙은 이름과 발화만(수치는 받지 못함). */
function ruleRows(view: TrafficMapView, names: readonly string[], server: string, target: string | null): WatchDetailRow[] {
  const { rules } = view.watch;
  const firing = view.containers.ok ? view.containers.firing : null;
  const known = rules.ok ? rules.value.resourceRules : null;
  return names.map((name) => {
    const rule = known?.find((candidate) => candidate.rule === name) ?? null;
    const numbers = rule !== null ? ruleNumbersText(rule) : known === null ? `수치 ${notReceivedText(rules)}` : `수치 ${NOT_RECEIVED}(규칙 목록에 없음)`;
    const fired = firing === null ? null : firing.find((entry) => entry.rule === name && entry.server === server && (target === null || entry.target === target)) ?? null;
    const firingText = firing === null ? `발화 여부 ${NOT_RECEIVED}` : fired === null ? "발화 아님" : `발화 중(${fired.severity}) · ${timeText(fired.since)}부터`;
    return { label: RESOURCE_RULE_LABELS[name] ?? name, value: `${numbers} — ${firingText}`, tone: firing === null ? "unknown" : fired === null ? "ok" : "problem" };
  });
}

const CHIP_KIND_TEXTS: Readonly<Record<ContainerChip["kind"], string>> = {
  running: "실행 중", idle_slot: "블루/그린의 쉬는 자리", stopped: "멈춤", unknown: "상태 모름",
};

/** 칩의 상태 글 — 상태 낱말(도커의 닫힌 목록)과 갈래. */
export function chipStateText(chip: ContainerChip): string {
  const state = chip.state === null ? "상태 없음" : chip.state === "unrecognized" ? "목록 밖의 상태" : chip.state;
  return `${CHIP_KIND_TEXTS[chip.kind]}(${state})`;
}

function percentText(value: number | null): string {
  return value === null ? NOT_RECEIVED : formatPercent(value);
}

function bytesText(value: number | null): string {
  return value === null ? NOT_RECEIVED : formatBytes(value);
}

/** 로그의 글 — 서비스 · 마지막 수신 · 무소식 감시의 대상과 기준 · 판정(보류면 "판정 보류 · 마지막 판정 <시각>"). */
function logRows(view: TrafficMapView, watch: ContainerWatch, coverage: TrafficWatchCoverage): WatchDetailRow[] {
  const { rules, logHours } = view.watch;
  const { log } = watch;
  if (log.service === null) return [{ label: "보냄", value: "로그를 보내지 않는 컨테이너(관측 서버로 보내는 앱이 아니다)", tone: "neutral" }];
  const rows: WatchDetailRow[] = [{ label: "서비스 이름", value: log.service }];
  if (log.state === "active_slot") rows.push({ label: "이 자리", value: "쉬는 자리 — 로그는 활성 자리가 보낸다", tone: "neutral" });
  const exact = log.silentLine?.lastReceivedAt;
  rows.push({
    label: "마지막 수신",
    value: log.silentLine !== null ? (exact === null ? "보관 중인 로그(30일)에 없음" : timeText(exact ?? null))
      : !logHours.ok ? notReceivedText(logHours)
        : log.lastHourAt === null ? "최근 24시간 동안 없음" : `${timeText(log.lastHourAt)} 시간대(시 단위 통계)`,
    tone: log.state === "absent" || log.state === "absent_all_silent" ? "problem" : log.state === "unknown" || log.state === "quiet_target_unknown" ? "unknown" : log.state === "quiet" ? "neutral" : undefined,
  });
  if (!rules.ok) {
    rows.push({ label: "무소식 감시", value: notReceivedText(rules), tone: "unknown" });
    return rows;
  }
  const line = log.silentLine;
  if (line === null) {
    rows.push({ label: "무소식 감시", value: "대상이 아님", tone: "neutral" });
    const all = coverage.logAllSilentFiring;
    if (log.state === "absent_all_silent" && all !== null) rows.push({ label: "전체 무소식 감시", value: `발화 중 · ${timeText(all.since)}부터`, tone: "problem" });
    return rows;
  }
  rows.push({ label: "무소식 감시", value: `대상 — 기준 ${formatWatchDuration(line.thresholdMs)}` });
  const { lastJudgedAt } = rules.value.logSilent;
  rows.push(coverage.logJudgedNow !== true
    ? { label: "판정", value: `판정 보류 · 마지막 판정 ${timeText(lastJudgedAt)}`, tone: "unknown" }
    : line.firing === null ? { label: "판정", value: "아직 판정한 적 없음", tone: "unknown" }
      : line.firing ? { label: "판정", value: `발화 중 · ${timeText(line.since)}부터`, tone: "problem" }
        : { label: "판정", value: "발화 아님", tone: "ok" });
  return rows;
}

const TRAFFIC_DETAIL_TEXTS: Readonly<Record<TrafficState, string>> = {
  read: "읽음 — 배포 에이전트가 이 컨테이너의 접속 기록을 읽는다",
  unreadable: "읽지 못함 — 통신 수집이 이 컨테이너의 로그를 읽지 못했다(수집 상태의 \"읽지 못한 구간\" — unreadable)",
  not_target: "읽는 대상이 아님 — 통신은 nginx 와 배포의 마스터 · 에이전트의 접속 기록만 읽는다",
  behind: "모름 — 이 서버의 통신 수집이 밀렸거나 아직 읽은 적이 없다(수신 지연 · 읽기 진도 없음) — 지금 읽고 있는지 모른다",
  unknown: "받지 못함 — 이 서버의 통신 수집 상태가 지도에 없다",
};

function healthRows(view: TrafficMapView, watch: ContainerWatch): WatchDetailRow[] {
  const { monitors } = view.watch;
  const { health } = watch;
  const rows: WatchDetailRow[] = [];
  if (!monitors.ok) rows.push({ label: "감시 목록", value: notReceivedText(monitors), tone: "unknown" });
  if (health.relation === "active_slot") rows.push({ label: "이 자리", value: "쉬는 자리 — 감시는 활성 자리만 본다(nginx 가 보내는 자리)", tone: "neutral" });
  if (health.monitors.length === 0) {
    rows.push({ label: "걸린 감시", value: monitors.ok ? "없음 — 이 컨테이너를 보는 헬스 감시가 없다" : "표에 없음", tone: "neutral" });
    return rows;
  }
  return [...rows, ...health.monitors.map(monitorRow)];
}

/** 걸린 감시 한 줄 — 이름 · 직접/간접 · 상태 · 언제부터 · 까닭(가린 글자). */
function monitorRow(link: LinkedMonitor): WatchDetailRow {
  const relation = link.relation === "direct" ? "직접" : "간접";
  if (link.monitor === null) return { label: link.name, value: `${relation} · 상태 ${NOT_RECEIVED}${link.notListed ? " — 감시 목록에 없음" : ""}`, tone: "unknown" };
  const { status, downSince, reason } = link.monitor;
  const statusText = status === "UP" ? "정상" : status === "DOWN" ? "장애" : "확인 전";
  const parts = [relation, statusText, ...(downSince !== null ? [`${timeText(downSince)}부터`] : []), ...(reason.length > 0 ? [`까닭: ${reason}`] : [])];
  return { label: link.name, value: parts.join(" · "), tone: status === "UP" ? "ok" : status === "DOWN" ? "problem" : "unknown" };
}

function dependencyRows(watch: ContainerWatch, dependencies: readonly DependencyLine[] | null, server: string): WatchDetailRow[] {
  const entry = CONTAINER_DEPENDENCIES.find((candidate) => targetMatches(candidate.target, watch.name, server, () => null));
  if (entry === undefined) return [];
  if (dependencies === null) return [{ label: "의존 연결", value: "아직 확인하지 않음", tone: "unknown" }];
  return entry.lines.map(({ service, dependency }) => {
    const line = dependencies.find((candidate) => candidate.service === service && candidate.dependency === dependency);
    const value = line === undefined ? NOT_RECEIVED
      : line.state === "up" ? `연결됨${line.tookMs === null ? "" : ` · ${line.tookMs}ms`}` : line.state === "down" ? "끊김" : `모름(${line.reason ?? "까닭 없음"})`;
    return { label: `${service} → ${dependency}`, value, tone: line === undefined ? "unknown" : line.state === "up" ? "ok" : line.state === "down" ? "problem" : "unknown" };
  });
}

function containerOf(view: TrafficMapView, server: string, name: string): { container: TrafficContainerView | null; measuredAt: string | null } {
  if (!view.containers.ok) return { container: null, measuredAt: null };
  const entry = view.containers.servers.find((candidate) => candidate.server === server);
  return { container: entry?.containers?.find((candidate) => candidate.name === name) ?? null, measuredAt: entry?.measuredAt ?? null };
}

function linksOf(server: string, name: string, service: string | null): { label: string; href: string }[] {
  return [
    { label: "자원 화면", href: resourcesHref({ range: "1h", container: { server, container: slotBaseOf(name) ?? name } }) },
    ...(service === null ? [] : [{
      label: "로그 화면", href: logsHref({ from: null, to: null, service, level: null, requestId: null, text: null, before: null, limit: LOG_QUERY_DEFAULT_LIMIT }),
    }]),
    { label: "문제 화면", href: INCIDENTS_SCREEN_PATH },
  ];
}

/** 칩 하나의 자세히 보기 — 지금의 상태 · 자원(CPU · 메모리 · 재시작 · 측정 시각) · 걸린 자원 규칙 · 로그 · 통신 · 헬스 감시 · 의존 헬스 · 화면 링크. */
export function containerWatchDetails(input: {
  view: TrafficMapView; box: ServerBox; chip: ContainerChip; coverage: TrafficWatchCoverage; dependencies: readonly DependencyLine[] | null;
}): WatchDetails | null {
  const { view, box, chip, coverage, dependencies } = input;
  const watch = coverage.containers.get(containerWatchKey(box.server, chip.name));
  if (watch === undefined) return null;
  const { container, measuredAt } = containerOf(view, box.server, chip.name);
  const staleNote = box.stale ? ` — 값이 오래됨(${box.staleMinutes === null ? "" : `${box.staleMinutes}분 전 `}값 · 지금의 상태로 단정하지 않는다)` : box.freshnessUnknown ? " — 값의 낡음을 모름" : "";
  return {
    title: `${chip.name} · ${box.label}`,
    sections: [
      {
        title: "지금",
        rows: [
          { label: "상태", value: `${chipStateText(chip)}${staleNote}`, tone: chip.kind === "stopped" ? "problem" : chip.kind === "unknown" ? "unknown" : undefined },
          ...(watch.onlyResource ? [{ label: "감시 빈틈", value: "자원 지표뿐 — 로그 · 통신 · 헬스 감시 어디에도 걸려 있지 않다", tone: "problem" as const }] : []),
          { label: "CPU", value: container === null ? NOT_RECEIVED : percentText(container.cpuPct) },
          { label: "메모리", value: container === null ? NOT_RECEIVED : bytesText(container.memUsed) },
          { label: "재시작 수", value: container === null || container.restarts === null ? NOT_RECEIVED : `${container.restarts}회` },
          { label: "측정 시각", value: measuredAt === null ? NOT_RECEIVED : timeText(measuredAt) },
        ],
      },
      { title: "자원 규칙(이 컨테이너)", rows: ruleRows(view, ["restarts"], box.server, chip.name) },
      { title: `자원 규칙(${box.label})`, rows: ruleRows(view, SERVER_RULE_NAMES, box.server, null) },
      { title: "로그", rows: logRows(view, watch, coverage) },
      { title: "통신", rows: [{ label: "접속 기록", value: TRAFFIC_DETAIL_TEXTS[watch.traffic.state], tone: watch.facets[2].tone }] },
      { title: "헬스 감시", rows: healthRows(view, watch) },
      ...((): WatchDetailSection[] => {
        const rows = dependencyRows(watch, dependencies, box.server);
        return rows.length === 0 ? [] : [{ title: "의존 헬스", rows }];
      })(),
    ],
    links: linksOf(box.server, chip.name, watch.log.service),
  };
}

/** 서비스 묶음 하나의 자세히 보기 — 묶음의 컨테이너마다 갈래 넷 · 묶음에 걸린 헬스 감시(컨테이너들의 감시를 합친 것) · 화면 링크. */
export function groupWatchDetails(input: { view: TrafficMapView; box: ServerBox; group: ServiceGroup; coverage: TrafficWatchCoverage }): WatchDetails {
  const { view, box, group, coverage } = input;
  const watches = (group.containers ?? []).map((chip) => coverage.containers.get(containerWatchKey(box.server, chip.name))).filter((watch) => watch !== undefined);
  // 묶음의 컨테이너들에 걸린 감시를 합친다 — 같은 감시는 한 줄(묶음의 어느 컨테이너에든 직접이면 직접)
  const links = new Map<string, LinkedMonitor>();
  for (const watch of watches) for (const link of watch.health.monitors) {
    const known = links.get(link.name);
    if (known === undefined || (known.relation === "indirect" && link.relation === "direct")) links.set(link.name, link);
  }
  const service = watches.find((watch) => watch.log.service !== null)?.log.service ?? null;
  return {
    title: `${group.service ?? "그 밖"} · ${box.label}`,
    sections: [
      {
        title: "컨테이너",
        rows: group.containers === null ? [{ label: "컨테이너", value: "컨테이너 정보 없음", tone: "unknown" }]
          : watches.map((watch) => ({
            label: watch.name, value: `${watch.onlyResource ? "감시 빈틈(자원 지표뿐) · " : ""}${watch.facets.map((facet) => `${facet.glyph} ${facet.text}`).join(" · ")}`,
            tone: watch.onlyResource || watch.facets.some((facet) => facet.tone === "problem") ? "problem" : undefined,
          })),
      },
      {
        title: "헬스 감시",
        rows: !view.watch.monitors.ok ? [{ label: "감시 목록", value: notReceivedText(view.watch.monitors), tone: "unknown" }]
          : links.size === 0 ? [{ label: "걸린 감시", value: "없음", tone: "neutral" }] : [...links.values()].map(monitorRow),
      },
    ],
    links: [
      ...(service === null ? [] : [{
        label: "로그 화면", href: logsHref({ from: null, to: null, service, level: null, requestId: null, text: null, before: null, limit: LOG_QUERY_DEFAULT_LIMIT }),
      }]),
      { label: "자원 화면", href: resourcesHref({ range: "1h", container: null }) },
      { label: "문제 화면", href: INCIDENTS_SCREEN_PATH },
    ],
  };
}

/** 서버 상자의 서버 규칙 발화 한 줄 — 넘어 있는 규칙이 없으면 null · 발화를 받지 못했으면 "받지 못함". 자원 지표를 받지 못한 서버는 null(위의 알림이 말한다). */
export function serverRuleFiringText(box: ServerBox): string | null {
  if (box.ruleFiring === null) return null;
  if (box.ruleFiring === "unknown") return `규칙 발화: ${NOT_RECEIVED}`;
  if (box.ruleFiring.length === 0) return null;
  return `규칙 발화: ${box.ruleFiring.map((rule) => `${RESOURCE_RULE_LABELS[rule.rule] ?? rule.rule}(${rule.severity})`).join(" · ")}`;
}
