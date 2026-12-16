/** 테스트 전용 — 서버 상자 ⊃ 서비스 묶음 ⊃ 컨테이너 칩의 그림(traffic-server-boxes · traffic-figure-layout · TrafficMapBody)의 사례가 함께 쓰는 고정값과 도구.
 * - PRODUCTION_CONTAINERS: 운영의 관측 서버 `/metrics/latest` 에서 읽은 실제 컨테이너 목록(12-13 — 서버 셋 · 컨테이너 31 · 이름 · compose 프로젝트 · 상태만, 주소 없음).
 * - 선: 운영과 같은 꼴(요청 넷 · 헬스 아홉 — 수는 지어 낸 것)의 선과 받은 서버마다의 몫(by_server).
 * - 그림의 기하: path 의 d → 꺾은선의 점들(둥근 모서리의 조절점 = 꺾인 자리) · 선분이 사각형의 안쪽을 지나는가 · 두 선분이 한 줄 위에서 겹치는가. */
import type { TrafficEdgeServerShare, TrafficMapEdge } from "@/features/traffic-map/lib/traffic-map-client";
import type { TrafficMapEvent } from "@/features/traffic-map/lib/traffic-map-hub";
import {
  fakeEdge, fakeMapServer, trafficMapEdgeOf, trafficMapSnapshotOf, type FakeEdge, type FakeMapServer,
} from "@/features/traffic-map/lib/traffic-map-test-fakes";
import {
  buildTrafficMapView, type TrafficContainerServerView, type TrafficContainerSnapshot, type TrafficMapView,
} from "@/features/traffic-map/lib/traffic-map-view";

export interface ProductionContainer {
  name: string;
  project: string;
  state: string;
}

/** 운영에서 읽은 그대로(서버 · 컨테이너의 차례도 받은 그대로). 바꾸지 않는다. */
export const PRODUCTION_CONTAINERS: readonly { server: string; stale: boolean; containers: readonly ProductionContainer[] }[] = [
  {
    server: "ci-agent-158", stale: false, containers: [
      { name: "backend-app-blue", project: "study-note-deploy-system-backend", state: "running" },
      { name: "backend-app-green", project: "study-note-deploy-system-backend", state: "exited" },
      { name: "backend-embedding", project: "study-note-deploy-system-backend", state: "running" },
      { name: "backend-es", project: "study-note-deploy-system-backend", state: "running" },
      { name: "backend-nginx", project: "study-note-deploy-system-backend", state: "running" },
      { name: "backend-postgres", project: "study-note-deploy-system-backend", state: "running" },
      { name: "backend-redis", project: "study-note-deploy-system-backend", state: "running" },
      { name: "backend-redis-aof-rewrite", project: "study-note-deploy-system-backend", state: "running" },
      { name: "ci-cd-agent", project: "study-note-deploy-system-ci-cd", state: "running" },
      { name: "claude-runner", project: "study-note-deploy-system-claude", state: "running" },
      { name: "observe-app-blue", project: "study-note-deploy-system-observe", state: "exited" },
      { name: "observe-app-green", project: "study-note-deploy-system-observe", state: "running" },
      { name: "observe-nginx", project: "study-note-deploy-system-observe", state: "running" },
      { name: "observe-postgres", project: "study-note-deploy-system-observe", state: "running" },
      { name: "runner-app", project: "study-note-deploy-system-runner", state: "running" },
    ],
  },
  {
    server: "ci-agent-164", stale: false, containers: [
      { name: "ci-cd-agent", project: "study-note-deploy-system-ci-cd", state: "running" },
      { name: "llm-nginx", project: "study-note-deploy-system-llm", state: "running" },
      { name: "llm-ollama", project: "study-note-deploy-system-llm", state: "running" },
      { name: "llm-wrapper-blue", project: "study-note-deploy-system-llm", state: "running" },
      { name: "llm-wrapper-green", project: "study-note-deploy-system-llm", state: "exited" },
    ],
  },
  {
    server: "ci-agent-9", stale: false, containers: [
      { name: "admin-app-blue", project: "study-note-deploy-system-admin", state: "running" },
      { name: "admin-app-green", project: "study-note-deploy-system-admin", state: "exited" },
      { name: "admin-nginx", project: "study-note-deploy-system-admin", state: "running" },
      { name: "alert-app-blue", project: "study-note-deploy-system-alert", state: "exited" },
      { name: "alert-app-green", project: "study-note-deploy-system-alert", state: "running" },
      { name: "alert-nginx", project: "study-note-deploy-system-alert", state: "running" },
      { name: "ci-cd-agent", project: "study-note-deploy-system-ci-cd", state: "running" },
      { name: "ci-cd-master", project: "study-note-deploy-system-ci-cd", state: "running" },
      { name: "front-app-blue", project: "study-note-deploy-system-front", state: "running" },
      { name: "front-app-green", project: "study-note-deploy-system-front", state: "exited" },
      { name: "front-nginx", project: "study-note-deploy-system-front", state: "running" },
    ],
  },
];

/** 자원 지표를 받은 시각(그림의 "컨테이너는 <시각>의 값") — 지도의 기간(trafficMapSnapshotOf: 04:05 ~ 04:10)과 일부러 다르다. */
export const CONTAINERS_READ_AT = "2026-11-25T04:12:34.000Z";

/** 자원 지표의 서버 하나(화면 모델의 꼴). */
export function containerServer(server: string, containers: readonly { name: string; project: string | null; state: string | null }[] | null,
                                options: { stale?: boolean | null; ageMilliseconds?: number | null } = {}): TrafficContainerServerView {
  return {
    server, measuredAt: null, stale: options.stale === undefined ? false : options.stale, ageMilliseconds: options.ageMilliseconds === undefined ? 20_000 : options.ageMilliseconds,
    containers: containers === null ? null : containers.map((container) => ({ cpuPct: null, memUsed: null, restarts: null, ...container })),
  };
}

export function containersOk(servers: TrafficContainerServerView[], readAt = CONTAINERS_READ_AT): TrafficContainerSnapshot {
  return { ok: true, readAt, servers, firing: [] };
}

/** 운영의 컨테이너 31 — 서버마다 stale 만 바꿀 수 있다. */
export function productionContainerSnapshot(staleServers: Readonly<Record<string, number>> = {}): TrafficContainerSnapshot {
  return containersOk(PRODUCTION_CONTAINERS.map((entry) => containerServer(entry.server, entry.containers, entry.server in staleServers
    ? { stale: true, ageMilliseconds: staleServers[entry.server] } : {})));
}

/** 받은 서버 한 곳의 몫 — 선과 같은 꼴의 수치(fakeEdge 의 값)를 그 서버의 것으로. */
export function serverShare(server: string, overrides: Partial<FakeEdge> = {}): TrafficEdgeServerShare {
  const { service: _service, caller: _caller, trafficClass: _trafficClass, ...statistics } = trafficMapEdgeOf(fakeEdge(overrides));
  return { server, ...statistics };
}

/** 선 하나 + 받은 서버마다의 몫(없으면 옛 관측 서버 — byServer 칸 없음). 선 전체의 수는 몫의 합(관측 서버의 계약). */
export function edgeWithShares(edge: Partial<FakeEdge>, shares: { server: string; overrides?: Partial<FakeEdge> }[] | null): TrafficMapEdge {
  const whole = trafficMapEdgeOf(fakeEdge(edge));
  if (shares === null) return whole;
  return { ...whole, byServer: shares.map((share) => serverShare(share.server, { ...edge, ...share.overrides })) };
}

/** 운영과 같은 꼴의 선 — 요청 넷 · 헬스 아홉(by_server 는 그 서비스가 있는 서버). */
export function productionEdges(): TrafficMapEdge[] {
  const request = (caller: string, service: string, server: string, count: number) =>
    edgeWithShares({ caller, service, count, status: { "2xx": count, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 } }, [{ server }]);
  const health = (caller: string, service: string, server: string) =>
    edgeWithShares({ caller, service, trafficClass: "health", count: 10, status: { "2xx": 10, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, p50: null, p95: null, maxMilliseconds: null }, [{ server }]);
  return [
    request("edge", "front", "ci-agent-9", 120),
    request("edge", "admin", "ci-agent-9", 30),
    request("front", "backend", "ci-agent-158", 80),
    request("backend", "llm-wrapper", "ci-agent-164", 12),
    health("alert", "front", "ci-agent-9"),
    health("alert", "admin", "ci-agent-9"),
    health("alert", "backend", "ci-agent-158"),
    health("alert", "observe", "ci-agent-158"),
    health("alert", "llm-wrapper", "ci-agent-164"),
    health("ci-agent", "front", "ci-agent-9"),
    health("ci-agent", "backend", "ci-agent-158"),
    health("ci-agent", "observe", "ci-agent-158"),
    health("ci-agent", "llm-wrapper", "ci-agent-164"),
  ];
}

/** 운영의 수집 상태 — `.164` 는 통신을 읽지 못한다(llm-nginx:unreadable). */
export function productionMapServers(): FakeMapServer[] {
  return [
    fakeMapServer({ server: "ci-agent-158" }), fakeMapServer({ server: "ci-agent-164", missing: ["llm-nginx:unreadable"] }), fakeMapServer({ server: "ci-agent-9" }),
  ];
}

/** 선 · 서버 · 컨테이너 → 화면 모델(관측 서버의 차례대로 — 클라이언트가 읽은 꼴). */
export function viewOf(edges: TrafficMapEdge[], containers: TrafficContainerSnapshot, servers: FakeMapServer[] = [fakeMapServer()]): TrafficMapView {
  const snapshot = trafficMapSnapshotOf([], servers);
  return buildTrafficMapView({ ...snapshot, edges }, containers);
}

export function productionView(staleServers: Readonly<Record<string, number>> = {}): TrafficMapView {
  return viewOf(productionEdges(), productionContainerSnapshot(staleServers), productionMapServers());
}

export function eventOf(view: TrafficMapView, sequence = 1): TrafficMapEvent {
  return { sequence, fetchedAt: "2026-11-25T04:10:05.000Z", range: "5m", map: { ok: true, value: view } };
}

// ---- 그림의 기하 ----

export interface Point { x: number; y: number }
export interface Rectangle { x: number; y: number; width: number; height: number }
export interface Segment { start: Point; end: Point }

/** path 의 d(`M x y` · `L x y` · `Q cx cy x y`) → 꺾은선의 점들. 둥근 모서리는 조절점(= 꺾인 자리)을 지나는 것으로 본다(곡선보다 바깥 — 보수적). */
export function polylineOf(d: string): Point[] {
  const tokens = d.trim().split(/\s+/);
  const points: Point[] = [];
  let index = 0;
  while (index < tokens.length) {
    const command = tokens[index];
    const numbers = (count: number) => tokens.slice(index + 1, index + 1 + count).map(Number);
    if (command === "M" || command === "L") {
      const [x, y] = numbers(2);
      points.push({ x, y });
      index += 3;
    } else if (command === "Q") {
      const [controlX, controlY, x, y] = numbers(4);
      points.push({ x: controlX, y: controlY }, { x, y });
      index += 5;
    } else {
      throw new Error(`모르는 path 명령 ${command} — ${d}`);
    }
  }
  for (const point of points) if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error(`수가 아닌 좌표 — ${d}`);
  return points;
}

export function segmentsOf(points: readonly Point[]): Segment[] {
  return points.slice(1).map((end, index) => ({ start: points[index], end }));
}

/** 선분이 사각형의 안쪽(가장자리에서 inset 만큼 들인 것)을 지나는가 — Liang–Barsky. 가장자리에 닿기만 하는 것은 지나지 않는다. */
export function segmentEntersRectangle(segment: Segment, rectangle: Rectangle, inset = 0.5): boolean {
  const left = rectangle.x + inset;
  const right = rectangle.x + rectangle.width - inset;
  const top = rectangle.y + inset;
  const bottom = rectangle.y + rectangle.height - inset;
  const dx = segment.end.x - segment.start.x;
  const dy = segment.end.y - segment.start.y;
  let low = 0;
  let high = 1;
  for (const [p, q] of [[-dx, segment.start.x - left], [dx, right - segment.start.x], [-dy, segment.start.y - top], [dy, bottom - segment.start.y]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) low = Math.max(low, t); else high = Math.min(high, t);
    if (low > high) return false;
  }
  return high - low > 1e-9;
}

export function pathEntersRectangle(d: string, rectangle: Rectangle): boolean {
  return segmentsOf(polylineOf(d)).some((segment) => segmentEntersRectangle(segment, rectangle));
}

/** 두 선분이 한 줄 위에서 길이가 있게 겹치는가(가로끼리 · 세로끼리만 — 그림의 선은 직각 꺾은선이다). 한 점에서 만나는 것은 겹침이 아니다. */
export function segmentsOverlap(first: Segment, second: Segment, tolerance = 0.5): boolean {
  const horizontal = (segment: Segment) => Math.abs(segment.start.y - segment.end.y) < 0.01 && Math.abs(segment.start.x - segment.end.x) >= 0.01;
  const vertical = (segment: Segment) => Math.abs(segment.start.x - segment.end.x) < 0.01 && Math.abs(segment.start.y - segment.end.y) >= 0.01;
  const overlapLength = (a1: number, a2: number, b1: number, b2: number) =>
    Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
  if (horizontal(first) && horizontal(second) && Math.abs(first.start.y - second.start.y) < tolerance) {
    return overlapLength(first.start.x, first.end.x, second.start.x, second.end.x) > tolerance;
  }
  if (vertical(first) && vertical(second) && Math.abs(first.start.x - second.start.x) < tolerance) {
    return overlapLength(first.start.y, first.end.y, second.start.y, second.end.y) > tolerance;
  }
  return false;
}

export function pathsOverlap(firstD: string, secondD: string): boolean {
  const secondSegments = segmentsOf(polylineOf(secondD));
  return segmentsOf(polylineOf(firstD)).some((first) => secondSegments.some((second) => segmentsOverlap(first, second)));
}

/** 두 사각형이 넓이가 있게 겹치는가(가장자리만 닿는 것은 겹침이 아니다). */
export function rectanglesOverlap(first: Rectangle, second: Rectangle): boolean {
  return Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x) > 0.01
    && Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y) > 0.01;
}

/** inner 가 outer 안에 든다(가장자리 포함). */
export function rectangleContains(outer: Rectangle, inner: Rectangle): boolean {
  return inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01
    && inner.x + inner.width <= outer.x + outer.width + 0.01 && inner.y + inner.height <= outer.y + outer.height + 0.01;
}
