/** 통신 지도의 화면 모델(순수 — 브라우저 조각도 이 파일을 쓴다: 서버 모듈 · 설정 · 클라이언트를 값으로 가져오지 않는다).
 * 관측 서버의 지도(TrafficMapSnapshot) → 마디(서비스 이름) · 선(부른 쪽 → 받는 쪽, 갈래마다 · 받은 서버마다의 몫) · 서버의 수신 상태 · 모름의 표시 +
 * 관측 서버의 자원 지표(`/metrics/latest`)에서 서버마다의 컨테이너(이름 · compose 프로젝트 · 상태 · CPU · 메모리 · 재시작 수)와 측정 시각 · 값의 낡음 ·
 * 지금 넘어 있는 자원 규칙(firing — 그림의 서버 상자 · 서비스 묶음 · 칩과 감시의 자세히 보기 — traffic-server-boxes · traffic-watch-coverage) +
 * 감시의 출처 셋(규칙 · 헬스 감시 · 로그의 시 단위 통계 — traffic-watch-sources). 출처마다 받지 못했으면 그 까닭만 싣는다(통신 지도는 그대로 — 실패가 지도를 막지 않는다).
 * 모름과 0 을 가른다: 채워진 칸이 0 이고 채우는 중인 칸만 있으면 "아직 모름", 채우는 중인 칸이 있으면 "덜 들어왔을 수 있음". */
import { formatDuration } from "@/features/deploys/lib/deploy-format";
import type { LatestResources } from "@/features/resources/lib/resource-metrics-client";
import type {
  TrafficClassName, TrafficEdgeServerShare, TrafficMapEdge, TrafficMapServer, TrafficMapSnapshot, TrafficQuantile,
} from "@/features/traffic-map/lib/traffic-map-client";
import { TRAFFIC_WATCH_NOT_READ, type TrafficWatchSnapshot } from "@/features/traffic-map/lib/traffic-watch-sources";
import { maskUpstreamReason } from "@/shared/lib/upstream-reason";
import type { UpstreamFailureReason, UpstreamResult } from "@/shared/lib/upstream-result";

/** 화면에 그리는 선의 상한 — 넘으면 요청이 많은 것부터(채워짐 + 채우는 중). */
export const TRAFFIC_MAP_EDGE_LIMIT = 200;
/** 규약 2.2 의 이름(보내는 쪽 여덟 + edge · outside) — 이 밖의 이름은 "목록 밖"으로 표시한다. */
export const KNOWN_TRAFFIC_NAMES: readonly string[] = ["front", "backend", "llm-wrapper", "alert", "observe", "admin", "ci-master", "ci-agent", "edge", "outside"];

/** 이름의 꼴 — 관측 서버가 받는 꼴(observe traffic/TrafficEntry.kt:167-174)과 같다: 서비스 · 부른 쪽(NAME) · 서버(SERVER_NAME) · 읽지 못한 범위(MISSING). */
export const TRAFFIC_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const TRAFFIC_SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/;
export const TRAFFIC_MISSING_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}:[a-z_]{1,32}$/;
export const TRAFFIC_CLASS_NAMES: readonly TrafficClassName[] = ["request", "health", "stream"];

export type EdgeCompleteness = "settled" | "filling" | "unknown";

export interface TrafficMapEdgeView extends TrafficMapEdge {
  callerKnown: boolean;
  serviceKnown: boolean;
  /** settled = 채우는 중인 칸 없음 · filling = 채워진 수 + 채우는 중 · unknown = 채워진 칸이 0 이고 채우는 중만 */
  completeness: EdgeCompleteness;
}

/** 컨테이너 하나(자원 지표의 마지막 값) — 이름 · compose 프로젝트(꼴이 틀리거나 없으면 null) · 상태(running · exited … 받은 낱말 그대로, 없으면 null) ·
 * CPU(코어 하나 = 100) · 메모리(바이트) · 재시작 수 — 값이 없으면 null(0 으로 채우지 않는다). */
export interface TrafficContainerView {
  name: string;
  project: string | null;
  state: string | null;
  cpuPct: number | null;
  memUsed: number | null;
  restarts: number | null;
}

/** 자원 지표의 서버 하나 — stale(관측 서버의 판정: 마지막 수신이 3분 넘게 전 · 칸이 없으면 null) · ageMilliseconds(마지막 수신부터) ·
 * containers(칸이 없으면 null — 모름 · [] 는 정말 없음). */
export interface TrafficContainerServerView {
  server: string;
  /** 측정 시각(agent 의 시계) — 값이 없으면 null */
  measuredAt: string | null;
  stale: boolean | null;
  ageMilliseconds: number | null;
  containers: TrafficContainerView[] | null;
}

/** 지금 넘어 있는 자원 규칙 하나(관측 서버 `firing[]`) — 서버 · 규칙 · 대상(재시작은 컨테이너 이름, 그 밖은 null) · 세기 · 넘은 때. 글자는 가린다. */
export interface TrafficFiringRuleView {
  server: string;
  rule: string;
  target: string | null;
  severity: string;
  since: string;
}

/** 자원 지표를 받았으면 서버들 · 지금 넘어 있는 규칙(칸이 없으면 null — 모름)과 받은 시각(readAt — 컨테이너는 그때의 값이다: 고른 기간과 무관), 받지 못했으면 그 까닭. */
export type TrafficContainerSnapshot =
  | { ok: true; readAt: string; servers: TrafficContainerServerView[]; firing: TrafficFiringRuleView[] | null }
  | { ok: false; reason: UpstreamFailureReason };

/** 자원 지표를 부르지 않은 때(첫 그림을 다른 길로 만든 경우)의 값 — 받지 못한 것으로 둔다(지어 그리지 않는다). */
export const TRAFFIC_CONTAINERS_NOT_READ: TrafficContainerSnapshot = { ok: false, reason: "unavailable" };

/** 자원 지표의 마지막 값 → 그림 · 자세히 보기에 쓰는 것만(이름 · 프로젝트 · 상태 · CPU · 메모리 · 재시작 · 측정 시각 · 낡음 · 넘어 있는 규칙).
 * 서버 · 컨테이너 이름 · 규칙의 글자 속의 주소 꼴은 가린다(maskUpstreamReason). */
export function trafficContainerSnapshotOf(result: UpstreamResult<LatestResources>, readAt: string): TrafficContainerSnapshot {
  if (!result.ok) return { ok: false, reason: result.reason };
  return {
    ok: true, readAt,
    servers: result.value.servers.map((server) => ({
      server: maskUpstreamReason(server.server), measuredAt: server.measuredAt, stale: server.stale, ageMilliseconds: server.ageMilliseconds,
      containers: server.containers === null ? null
        : server.containers.map((container) => ({
          name: maskUpstreamReason(container.name), project: container.project ?? null, state: container.state,
          cpuPct: container.cpuPct, memUsed: container.memUsed, restarts: container.restarts,
        })),
    })),
    firing: result.value.firing === null ? null : result.value.firing.map((firing) => ({
      server: maskUpstreamReason(firing.server), rule: maskUpstreamReason(firing.rule), target: firing.target === null ? null : maskUpstreamReason(firing.target),
      severity: maskUpstreamReason(firing.severity), since: firing.since,
    })),
  };
}

export interface TrafficMapServerView extends TrafficMapServer {
  /** 수신 지연이거나 읽기 진도가 없다 — 이 서버가 받은 요청은 지도에 덜 들어왔을 수 있다 */
  behind: boolean;
}

export interface TrafficMapView {
  from: string;
  to: string;
  /** 이름(주소 꼴은 가림)순 — 관측 서버의 차례 */
  servers: TrafficMapServerView[];
  /** 관측 서버의 차례(service · caller · class), 상한 안의 것만 */
  edges: TrafficMapEdgeView[];
  edgeTotal: number;
  edgesTruncated: boolean;
  /** 그림의 마디 — 아는 이름은 KNOWN_TRAFFIC_NAMES 차례, 목록 밖 이름은 그 뒤 글자순 */
  nodes: string[];
  /** behind 인 서버 */
  delayedServers: string[];
  /** 잃은 순번(sequence_gaps — 그 서버의 누적이라 이 기간의 것인지 모른다 · 확정과 기다리는 중을 관측 서버가 가르지 않는다)이 있는 서버 */
  gapServers: { server: string; sequenceGaps: number }[];
  /** 채우는 중인 선이 하나라도 있다 */
  hasFilling: boolean;
  /** 서버마다의 컨테이너(자원 지표) — 받지 못했으면 까닭 */
  containers: TrafficContainerSnapshot;
  /** 감시의 출처 셋(규칙 · 헬스 감시 · 로그의 시 단위 통계) — 출처마다 받지 못했으면 까닭 */
  watch: TrafficWatchSnapshot;
}

/** 선의 서버별 몫이 계약(통신 규약 4.5 의 12-13 덧붙임)의 꼴인가 — 한 줄 이상 · 서버마다 한 줄 · 서버마다의 count · filling_count 를 더하면 선의 값.
 * 서버의 차례는 보지 않는다(그림이 다시 줄을 세운다). 관측 서버 클라이언트와 브라우저의 사건 해석이 같은 규칙으로 쓴다 — 어긋나면 지도 전체를 못 읽은 것. */
export function isByServerConsistent(
  edge: Pick<TrafficMapEdge, "count" | "fillingCount">, byServer: readonly Pick<TrafficEdgeServerShare, "server" | "count" | "fillingCount">[],
): boolean {
  if (byServer.length === 0 || new Set(byServer.map((share) => share.server)).size !== byServer.length) return false;
  const countTotal = byServer.reduce((sum, share) => sum + share.count, 0);
  const fillingTotal = byServer.reduce((sum, share) => sum + share.fillingCount, 0);
  return countTotal === edge.count && fillingTotal === edge.fillingCount;
}

/** 채움 — 선 전체에도 서버 한 곳의 몫에도 같은 규칙. */
export function completenessOf(edge: Pick<TrafficMapEdge, "count" | "fillingCount">): EdgeCompleteness {
  if (edge.fillingCount === 0) return "settled";
  return edge.count === 0 ? "unknown" : "filling";
}

/** 상한을 넘으면 요청이 많은(채워짐 + 채우는 중) 것부터 — 같은 수면 관측 서버의 차례에서 앞의 것. 남긴 것의 차례는 관측 서버의 것 그대로. */
function edgesWithinLimit(edges: readonly TrafficMapEdge[]): TrafficMapEdge[] {
  if (edges.length <= TRAFFIC_MAP_EDGE_LIMIT) return [...edges];
  const kept = new Set(edges.map((edge, index) => ({ index, total: edge.count + edge.fillingCount }))
    .sort((left, right) => right.total - left.total || left.index - right.index)
    .slice(0, TRAFFIC_MAP_EDGE_LIMIT).map((entry) => entry.index));
  return edges.filter((_edge, index) => kept.has(index));
}

function nodesOf(edges: readonly TrafficMapEdge[]): string[] {
  const names = new Set(edges.flatMap((edge) => [edge.caller, edge.service]));
  const known = KNOWN_TRAFFIC_NAMES.filter((name) => names.has(name));
  const unknown = [...names].filter((name) => !KNOWN_TRAFFIC_NAMES.includes(name)).sort();
  return [...known, ...unknown];
}

/** 관측 서버의 지도 → 화면 모델. 서버 이름(선의 서버별 몫 포함) · 읽지 못한 범위 속의 주소 꼴은 가린다(maskUpstreamReason). */
export function buildTrafficMapView(snapshot: TrafficMapSnapshot, containers: TrafficContainerSnapshot = TRAFFIC_CONTAINERS_NOT_READ,
                                    watch: TrafficWatchSnapshot = TRAFFIC_WATCH_NOT_READ): TrafficMapView {
  const servers: TrafficMapServerView[] = snapshot.servers.map((server) => ({
    ...server, server: maskUpstreamReason(server.server), missing: server.missing.map(maskUpstreamReason),
    behind: server.receiveDelayed || server.readProgressAt === null,
  }));
  const edges: TrafficMapEdgeView[] = edgesWithinLimit(snapshot.edges).map((edge) => ({
    ...edge,
    ...(edge.byServer === undefined ? {} : { byServer: edge.byServer.map((share) => ({ ...share, server: maskUpstreamReason(share.server) })) }),
    callerKnown: KNOWN_TRAFFIC_NAMES.includes(edge.caller), serviceKnown: KNOWN_TRAFFIC_NAMES.includes(edge.service), completeness: completenessOf(edge),
  }));
  return {
    from: snapshot.from, to: snapshot.to, servers, edges, edgeTotal: snapshot.edges.length, edgesTruncated: snapshot.edges.length > TRAFFIC_MAP_EDGE_LIMIT,
    nodes: nodesOf(edges),
    delayedServers: servers.filter((server) => server.behind).map((server) => server.server),
    gapServers: servers.filter((server) => server.sequenceGaps > 0).map((server) => ({ server: server.server, sequenceGaps: server.sequenceGaps })),
    hasFilling: snapshot.edges.some((edge) => edge.fillingCount > 0),
    containers,
    watch,
  };
}

/** 밀리초 → 1초 미만은 "240ms", 그 밖은 formatDuration("4.1초" · "3분 20초"). null 은 "—". */
export function formatMilliseconds(milliseconds: number | null): string {
  if (milliseconds === null) return "—";
  return milliseconds < 1000 ? `${milliseconds}ms` : formatDuration(milliseconds);
}

/** "≤ 250ms" · "≤ 2.5초" · "> 180초" · null 은 "—"(칸의 경계 그대로 — 분 단위로 바꾸지 않는다). */
export function formatQuantile(quantile: TrafficQuantile | null): string {
  if (quantile === null) return "—";
  const bound = quantile.milliseconds < 1000 ? `${quantile.milliseconds}ms` : `${quantile.milliseconds / 1000}초`;
  return `${quantile.kind === "at_most" ? "≤" : ">"} ${bound}`;
}

/** 0.125 → "12.5%"(소수 한 자리) · null 은 "—". */
export function formatErrorRate(rate: number | null): string {
  return rate === null ? "—" : `${(rate * 100).toFixed(1)}%`;
}

/** settled "12건" · filling "12건 + 채우는 중 3건" · unknown "아직 모름(채우는 중 3건)". */
export function formatEdgeCount(edge: Pick<TrafficMapEdgeView, "completeness" | "count" | "fillingCount">): string {
  switch (edge.completeness) {
    case "settled": return `${edge.count}건`;
    case "filling": return `${edge.count}건 + 채우는 중 ${edge.fillingCount}건`;
    case "unknown": return `아직 모름(채우는 중 ${edge.fillingCount}건)`;
  }
}
