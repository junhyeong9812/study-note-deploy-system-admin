/** 통신 지도의 그림 모델(순수 — 브라우저 조각도 쓴다: 서버 모듈 · 설정 · 클라이언트를 값으로 가져오지 않는다).
 * 화면 모델(TrafficMapView — 통신의 선 + 서버마다의 컨테이너) → 서버 상자 ⊃ 서비스 묶음 ⊃ 컨테이너 칩 + 묶음 사이의 선.
 * - 서버 상자: 자원 지표가 아는 서버 · 통신이 아는 서버(수집 상태 · 선의 서버별 몫) · 이름의 표로 놓은 서비스의 서버를 합친 목록 —
 *   TRAFFIC_SERVER_ORDER 의 차례, 표에 없는 서버는 그 뒤 글자순. 머리글은 "서버 9" 꼴(표에 없는 서버는 이름 그대로).
 * - 서비스 묶음: 그 서버의 컨테이너를 compose 프로젝트로 묶고 통신의 서비스 이름을 붙인다(serviceOfContainer) — 이어지지 않으면 "그 밖"(service null).
 *   컨테이너 목록이 없는 서비스(자원 지표에 없음 · 받지 못함)는 선의 서버별 몫이나 이름의 표(SERVICE_HOME_SERVERS)로 묶음만 놓는다(칩 없음 — containers null).
 * - 칩: 실행 중 · 쉬는 자리(블루/그린의 다른 자리가 실행 중인데 exited) · 멈춤 · 상태 모름(값이 오래된 서버 · 상태 없음 · 도커의 닫힌 목록 밖의 낱말 —
 *   마지막 값을 지금으로 단정하지 않는다 · 목록 밖의 낱말은 원문을 싣지 않는다).
 * - 선: 부른 쪽 묶음 → 받는 쪽 묶음. 받는 쪽의 서버는 선의 서버별 몫(by_server)으로 — 서버마다 선 하나 · 그 서버의 수로. 몫이 없으면(옛 관측 서버) 이름으로 정하고
 *   여러 서버에 있으면 한 곳(차례의 앞)으로 그린 뒤 mergedServices 에 적는다. 부른 쪽은 그 이름의 묶음이 한 서버에만 있을 때 그곳 — 여러 곳이면
 *   "서버를 가르지 못함", 없으면 "서버를 모름"의 상자 밖 마디. edge · outside 는 늘 상자 밖 마디. */
import type { TrafficClassName, TrafficQuantile } from "@/features/traffic-map/lib/traffic-map-client";
import {
  KNOWN_TRAFFIC_NAMES, completenessOf, formatEdgeCount, formatErrorRate, formatQuantile, type EdgeCompleteness, type TrafficContainerView,
  type TrafficFiringRuleView, type TrafficMapView,
} from "@/features/traffic-map/lib/traffic-map-view";
import { SERVER_RULE_NAMES } from "@/features/traffic-map/lib/traffic-watch-sources";
import type { UpstreamFailureReason } from "@/shared/lib/upstream-result";

/** 서버의 차례(왼쪽 → 오른쪽) — 운영의 서버 셋. 이 밖의 서버는 그 뒤 글자순. */
export const TRAFFIC_SERVER_ORDER: readonly string[] = ["ci-agent-9", "ci-agent-158", "ci-agent-164"];
/** 운영의 compose 프로젝트 이름의 앞머리 — 뗀 나머지가 서비스 이름이다(`study-note-deploy-system-front` → `front`). */
export const COMPOSE_PROJECT_PREFIX = "study-note-deploy-system-";
/** 프로젝트 이름(앞머리를 뗀 것)과 서비스 이름이 다른 것 — llm 저장소의 서비스는 `llm-wrapper`(통신 규약 2.1). */
export const PROJECT_SERVICE_NAMES: Readonly<Record<string, string>> = { llm: "llm-wrapper" };
/** 한 프로젝트에 서비스가 둘인 ci-cd — 컨테이너 이름으로 가른다(표에 없는 컨테이너는 "그 밖"). */
export const CI_CD_PROJECT = "ci-cd";
export const CI_CD_CONTAINER_SERVICES: Readonly<Record<string, string>> = { "ci-cd-master": "ci-master", "ci-cd-agent": "ci-agent" };
/** 서비스의 집 서버 — 컨테이너 목록으로 정할 수 없을 때(자원 지표를 받지 못함 · 그 서비스의 컨테이너가 어디에도 없음)만 쓰는 이름의 표. */
export const SERVICE_HOME_SERVERS: Readonly<Record<string, readonly string[]>> = {
  front: ["ci-agent-9"], admin: ["ci-agent-9"], alert: ["ci-agent-9"], "ci-master": ["ci-agent-9"],
  backend: ["ci-agent-158"], observe: ["ci-agent-158"],
  "llm-wrapper": ["ci-agent-164"],
  "ci-agent": ["ci-agent-9", "ci-agent-158", "ci-agent-164"],
};
/** 서버 안 서비스 묶음의 차례 — 화면 → 서비스 → 뒤쪽. 이 밖의 서비스는 그 뒤 글자순, "그 밖"은 맨 끝. */
export const SERVICE_GROUP_ORDER: readonly string[] = ["front", "admin", "backend", "alert", "observe", "ci-master", "llm-wrapper", "ci-agent"];
/** 서버에 속하지 않는 이름 — 늘 상자 밖 마디(맨 왼쪽). */
export const OUTSIDE_TRAFFIC_NAMES: readonly string[] = ["edge", "outside"];

/** 도커의 컨테이너 상태 — 닫힌 목록(docker inspect 의 State.Status). 이 밖의 낱말은 상태 모름(원문을 싣지 않는다). */
export const DOCKER_CONTAINER_STATES = ["created", "running", "restarting", "paused", "exited", "removing", "dead"] as const;
export type DockerContainerState = (typeof DOCKER_CONTAINER_STATES)[number];

/** 칩에 싣는 상태 — 목록의 낱말 · unrecognized 목록 밖의 낱말(원문은 버린다) · null 상태 없음. */
export type ContainerChipState = DockerContainerState | "unrecognized" | null;

/** 받은 상태 낱말 → 칩에 싣는 상태. */
export function containerChipStateOf(state: string | null): ContainerChipState {
  if (state === null) return null;
  return (DOCKER_CONTAINER_STATES as readonly string[]).includes(state) ? state as DockerContainerState : "unrecognized";
}

/** running 실행 중 · idle_slot 블루/그린의 쉬는 자리 · stopped 멈춤(문제) · unknown 상태 모름(값이 오래됐거나 상태가 없거나 목록 밖의 낱말이다). */
export type ContainerChipKind = "running" | "idle_slot" | "stopped" | "unknown";

export interface ContainerChip {
  name: string;
  /** 도커의 닫힌 목록의 낱말 · 목록 밖이면 unrecognized(원문을 싣지 않는다) · 없으면 null */
  state: ContainerChipState;
  kind: ContainerChipKind;
  /** 통신 수집이 이 컨테이너를 읽지 못했다(`<컨테이너>:unreadable`) */
  unreadable: boolean;
}

export interface ServiceGroup {
  /** `<서버>/<서비스>` — 그 밖은 `<서버>/` */
  key: string;
  server: string;
  /** 통신의 서비스 이름 — null 은 "그 밖" */
  service: string | null;
  /** 칩들 — null 은 "컨테이너 정보 없음"(목록이 없다) */
  containers: ContainerChip[] | null;
}

export interface ServerBox {
  server: string;
  /** "서버 9" 꼴 — 표에 없는 서버는 이름 그대로 */
  label: string;
  /** 자원 지표가 이 서버의 값을 오래됐다고 했다(stale) — 흐리게 · 칩은 상태 모름 */
  stale: boolean;
  /** 마지막 수신부터 몇 분(내림) — 모르면 null */
  staleMinutes: number | null;
  /** 자원 지표가 이 서버의 값의 낡음(stale)을 주지 않았다 — 상자에 그 사실을 적고 칩은 상태 모름 */
  freshnessUnknown: boolean;
  /** 이 서버의 컨테이너 목록을 받았다 */
  containersKnown: boolean;
  groups: ServiceGroup[];
  /** 통신 수집이 읽지 못한 컨테이너 가운데 칩으로 찾지 못한 것(목록이 없을 때) — 상자에 글로 */
  unreadableContainers: string[];
  /** 지금 넘어 있는 서버 단위의 자원 규칙(디스크 · 메모리 · CPU · 끊김) — "unknown" 자원 지표는 받았으나 발화의 칸이 없음 · null 이 서버의 자원 지표를 받지 못함 */
  ruleFiring: TrafficFiringRuleView[] | "unknown" | null;
}

/** entry 바깥 · 엣지 · ambiguous_server 여러 서버에 있어 가르지 못함 · unknown_server 어느 서버에도 없음. */
export type OutsideNodeKind = "entry" | "ambiguous_server" | "unknown_server";

export interface OutsideNode {
  key: string;
  name: string;
  kind: OutsideNodeKind;
}

export type ServerMapLineEnd = { kind: "group"; key: string } | { kind: "outside"; key: string };

/** 선의 색 — normal 오류 없음(또는 모름) · warning 오류율 0 초과 · danger 5% 이상. */
export type ServerMapLineTone = "normal" | "warning" | "danger";

export interface ServerMapLine {
  /** 그림 안에서 하나 — `<부른 쪽>→<받는 쪽>:<갈래>@<받은 서버>` */
  key: string;
  /** 표의 줄과 같은 열쇠 `<부른 쪽>→<받는 쪽>:<갈래>` */
  edgeKey: string;
  caller: string;
  service: string;
  trafficClass: TrafficClassName;
  /** 받은 서버(서버별 몫 · 이름으로 정한 곳) — 상자 밖 마디로 가면 null */
  server: string | null;
  from: ServerMapLineEnd;
  to: ServerMapLineEnd;
  count: number;
  fillingCount: number;
  completeness: EdgeCompleteness;
  errorRate: number | null;
  p95: TrafficQuantile | null;
  tone: ServerMapLineTone;
  /** 굵기 0~3 — 그 그림의 헬스 아닌 선 가운데 가장 많은 수에 대한 로그 눈금(헬스는 0) */
  weight: 0 | 1 | 2 | 3;
  /** 선 위의 글(표와 같은 꼴) — 첫 줄 요청 수, 둘째 줄 95% · 오류율(둘 다 없으면 둘째 줄 없음) */
  label: string[];
}

export interface TrafficServerMap {
  boxes: ServerBox[];
  outsideNodes: OutsideNode[];
  lines: ServerMapLine[];
  /** 컨테이너가 그때의 값인 시각 — 받지 못했으면 null */
  containersAt: string | null;
  /** 자원 지표를 받지 못한 까닭 — 받았으면 null */
  containersFailure: UpstreamFailureReason | null;
  /** 서버별 몫이 없는 선이 있다(옛 관측 서버) */
  byServerMissing: boolean;
  /** 서버별 몫이 없어 여러 서버에 있는데 한 곳으로 그린 받는 쪽 서비스 */
  mergedServices: string[];
}

/** 오류율이 이 값 이상이면 문제의 색. */
export const LINE_DANGER_ERROR_RATE = 0.05;

const SLOT_SUFFIXES = ["-blue", "-green"] as const;

/** 블루/그린 자리의 바탕 이름(`front-app-green` → `front-app`) — 자리가 아니면 null. */
export function slotBaseOf(containerName: string): string | null {
  for (const suffix of SLOT_SUFFIXES) {
    if (containerName.endsWith(suffix) && containerName.length > suffix.length) return containerName.slice(0, -suffix.length);
  }
  return null;
}

/** 컨테이너 → 통신의 서비스 이름(묶음) — compose 프로젝트에서 앞머리를 떼고 예외의 표를 거친다. 통신의 서비스 이름이 아니면 null("그 밖"). */
export function serviceOfContainer(container: Pick<TrafficContainerView, "name" | "project">, serviceNames: ReadonlySet<string>): string | null {
  if (container.project === null) return null;
  const project = container.project.startsWith(COMPOSE_PROJECT_PREFIX) ? container.project.slice(COMPOSE_PROJECT_PREFIX.length) : container.project;
  const service = project === CI_CD_PROJECT ? CI_CD_CONTAINER_SERVICES[container.name] : PROJECT_SERVICE_NAMES[project] ?? project;
  return service !== undefined && serviceNames.has(service) ? service : null;
}

/** "서버 9" 꼴 — 차례의 표에 있는 서버만(이름의 끝 수), 그 밖은 이름 그대로. */
export function serverLabelOf(server: string): string {
  const match = /-(\d+)$/.exec(server);
  return TRAFFIC_SERVER_ORDER.includes(server) && match !== null ? `서버 ${match[1]}` : server;
}

function orderIndex(order: readonly string[], name: string): number {
  const index = order.indexOf(name);
  return index === -1 ? order.length : index;
}

/** 표의 차례 → 그 밖은 글자순. */
function byOrder(order: readonly string[]) {
  return (left: string, right: string) => orderIndex(order, left) - orderIndex(order, right) || (left < right ? -1 : left > right ? 1 : 0);
}

/** 칩의 갈래 — 값이 오래된 서버 · 상태 없음 · 목록 밖의 낱말이면 상태 모름(fresh 가 아니면 실행 중의 색을 쓰지 않는다). */
function chipKindOf(container: TrafficContainerView, siblings: readonly TrafficContainerView[], fresh: boolean): ContainerChipKind {
  const state = containerChipStateOf(container.state);
  if (!fresh || state === null || state === "unrecognized") return "unknown";
  if (container.state === "running") return "running";
  const base = slotBaseOf(container.name);
  const otherSlotRunning = base !== null && siblings.some((other) => other.name !== container.name && slotBaseOf(other.name) === base && other.state === "running");
  return container.state === "exited" && otherSlotRunning ? "idle_slot" : "stopped";
}

function toneOf(errorRate: number | null): ServerMapLineTone {
  if (errorRate === null || errorRate === 0) return "normal";
  return errorRate >= LINE_DANGER_ERROR_RATE ? "danger" : "warning";
}

/** 굵기 — 요청 수(채워짐 + 채우는 중)의 로그 눈금을 넷으로. 가장 많은 선이 3, 0건이면 0. */
export function lineWeightOf(total: number, maximum: number): 0 | 1 | 2 | 3 {
  if (total <= 0 || maximum <= 0) return 0;
  const ratio = Math.log1p(Math.min(total, maximum)) / Math.log1p(maximum);
  return Math.min(3, Math.floor(ratio * 4)) as 0 | 1 | 2 | 3;
}

/** 선 위의 글 — 표와 같은 꼴(formatEdgeCount · formatQuantile · formatErrorRate). */
function lineLabelOf(statistics: { count: number; fillingCount: number; completeness: EdgeCompleteness; p95: TrafficQuantile | null; errorRate: number | null }): string[] {
  const second = statistics.p95 === null && statistics.errorRate === null ? [] : [`95% ${formatQuantile(statistics.p95)} · 오류 ${formatErrorRate(statistics.errorRate)}`];
  return [formatEdgeCount(statistics), ...second];
}

interface BoxDraft {
  server: string;
  stale: boolean;
  staleMinutes: number | null;
  freshnessUnknown: boolean;
  containersKnown: boolean;
  groups: Map<string | null, ServiceGroup>;
  unreadableContainers: string[];
  ruleFiring: TrafficFiringRuleView[] | "unknown" | null;
}

export function buildTrafficServerMap(view: TrafficMapView): TrafficServerMap {
  const isOutsideName = (name: string) => OUTSIDE_TRAFFIC_NAMES.includes(name);
  const serviceNames = new Set([...KNOWN_TRAFFIC_NAMES, ...view.edges.flatMap((edge) => [edge.caller, edge.service])].filter((name) => !isOutsideName(name)));
  const drafts = new Map<string, BoxDraft>();
  const boxOf = (server: string): BoxDraft => {
    let draft = drafts.get(server);
    if (draft === undefined) {
      draft = { server, stale: false, staleMinutes: null, freshnessUnknown: false, containersKnown: false, groups: new Map(), unreadableContainers: [], ruleFiring: null };
      drafts.set(server, draft);
    }
    return draft;
  };
  const groupOf = (server: string, service: string | null): ServiceGroup => {
    const box = boxOf(server);
    let group = box.groups.get(service);
    if (group === undefined) {
      group = { key: `${server}/${service ?? ""}`, server, service, containers: null };
      box.groups.set(service, group);
    }
    return group;
  };

  // 1. 자원 지표의 컨테이너 — 서버마다 묶음 · 칩
  const containers = view.containers;
  if (containers.ok) {
    for (const entry of containers.servers) {
      const box = boxOf(entry.server);
      box.stale = entry.stale === true;
      box.freshnessUnknown = entry.stale === null;
      box.staleMinutes = entry.stale === true && entry.ageMilliseconds !== null ? Math.max(0, Math.floor(entry.ageMilliseconds / 60_000)) : null;
      box.containersKnown = entry.containers !== null;
      box.ruleFiring = containers.firing === null ? "unknown"
        : containers.firing.filter((rule) => rule.server === entry.server && SERVER_RULE_NAMES.includes(rule.rule));
      const fresh = entry.stale === false;
      for (const container of entry.containers ?? []) {
        const group = groupOf(entry.server, serviceOfContainer(container, serviceNames));
        group.containers = [...(group.containers ?? []), {
          name: container.name, state: containerChipStateOf(container.state), kind: chipKindOf(container, entry.containers ?? [], fresh), unreadable: false,
        }];
      }
    }
  }
  // 2. 통신이 아는 서버 — 수집 상태의 서버 · 선의 서버별 몫(받는 쪽 묶음)
  for (const server of view.servers) boxOf(server.server);
  for (const edge of view.edges) {
    if (isOutsideName(edge.service)) continue;
    for (const share of edge.byServer ?? []) groupOf(share.server, edge.service);
  }
  // 3. 어디에도 묶음이 없는 선의 서비스 — 이름의 표(집 서버)로
  const groupsOf = (service: string): ServiceGroup[] => [...drafts.values()].sort((left, right) => byOrder(TRAFFIC_SERVER_ORDER)(left.server, right.server))
    .flatMap((box) => { const group = box.groups.get(service); return group === undefined ? [] : [group]; });
  for (const service of serviceNames) {
    const named = view.edges.some((edge) => edge.caller === service || edge.service === service);
    if (named && groupsOf(service).length === 0) for (const server of SERVICE_HOME_SERVERS[service] ?? []) groupOf(server, service);
  }
  // 4. 통신을 읽지 못한 컨테이너 — 칩에 표시(칩이 없으면 상자에 글로)
  for (const server of view.servers) {
    const box = boxOf(server.server);
    for (const missing of server.missing) {
      const match = /^(.+):unreadable$/.exec(missing);
      if (match === null) continue;
      const chip = [...box.groups.values()].flatMap((group) => group.containers ?? []).find((candidate) => candidate.name === match[1]);
      if (chip !== undefined) chip.unreadable = true;
      else if (!box.unreadableContainers.includes(match[1])) box.unreadableContainers.push(match[1]);
    }
  }

  // 5. 선 — 받는 쪽은 서버별 몫, 부른 쪽은 한 서버에만 있는 묶음
  const outsideNodes = new Map<string, OutsideNode>();
  const outsideEnd = (name: string, kind: OutsideNodeKind): ServerMapLineEnd => {
    const key = kind === "entry" ? name : `${name}?${kind}`;
    if (!outsideNodes.has(key)) outsideNodes.set(key, { key, name, kind });
    return { kind: "outside", key };
  };
  const mergedServices = new Set<string>();
  const callerEnd = (caller: string): ServerMapLineEnd => {
    if (isOutsideName(caller)) return outsideEnd(caller, "entry");
    const groups = groupsOf(caller);
    if (groups.length === 1) return { kind: "group", key: groups[0].key };
    return outsideEnd(caller, groups.length === 0 ? "unknown_server" : "ambiguous_server");
  };
  const heaviest = Math.max(0, ...view.edges.filter((edge) => edge.trafficClass !== "health")
    .flatMap((edge) => (edge.byServer ?? [edge]).map((statistics) => statistics.count + statistics.fillingCount)));
  const lines: ServerMapLine[] = [];
  for (const edge of view.edges) {
    const edgeKey = `${edge.caller}→${edge.service}:${edge.trafficClass}`;
    const from = callerEnd(edge.caller);
    type Receiver = { server: string | null; to: ServerMapLineEnd; statistics: typeof edge };
    let receivers: Receiver[];
    if (isOutsideName(edge.service)) {
      receivers = [{ server: null, to: outsideEnd(edge.service, "entry"), statistics: edge }];
    } else if (edge.byServer !== undefined) {
      receivers = edge.byServer.length === 0 ? [{ server: null, to: outsideEnd(edge.service, "unknown_server"), statistics: edge }]
        : edge.byServer.map((share) => ({ server: share.server, to: { kind: "group", key: groupOf(share.server, edge.service).key }, statistics: { ...edge, ...share } }));
    } else {
      const groups = groupsOf(edge.service);
      if (groups.length > 1) mergedServices.add(edge.service);
      receivers = [groups.length === 0 ? { server: null, to: outsideEnd(edge.service, "unknown_server"), statistics: edge }
        : { server: groups[0].server, to: { kind: "group", key: groups[0].key }, statistics: edge }];
    }
    for (const { server, to, statistics } of receivers) {
      const completeness = completenessOf(statistics);
      lines.push({
        key: `${edgeKey}@${server ?? ""}`, edgeKey, caller: edge.caller, service: edge.service, trafficClass: edge.trafficClass, server, from, to,
        count: statistics.count, fillingCount: statistics.fillingCount, completeness, errorRate: statistics.errorRate, p95: statistics.p95,
        tone: toneOf(statistics.errorRate),
        weight: edge.trafficClass === "health" ? 0 : lineWeightOf(statistics.count + statistics.fillingCount, heaviest),
        label: lineLabelOf({ ...statistics, completeness }),
      });
    }
  }

  const boxes: ServerBox[] = [...drafts.values()].sort((left, right) => byOrder(TRAFFIC_SERVER_ORDER)(left.server, right.server)).map((draft) => ({
    server: draft.server, label: serverLabelOf(draft.server), stale: draft.stale, staleMinutes: draft.staleMinutes, freshnessUnknown: draft.freshnessUnknown,
    containersKnown: draft.containersKnown,
    unreadableContainers: draft.unreadableContainers,
    ruleFiring: draft.ruleFiring,
    groups: [...draft.groups.values()]
      .sort((left, right) => (left.service === null ? 1 : 0) - (right.service === null ? 1 : 0) || byOrder(SERVICE_GROUP_ORDER)(left.service ?? "", right.service ?? ""))
      .map((group) => ({ ...group, containers: group.containers === null ? null : [...group.containers].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) })),
  }));
  const outsideOrder = ["edge", "outside"];
  return {
    boxes,
    outsideNodes: [...outsideNodes.values()].sort((left, right) => byOrder(outsideOrder)(left.name, right.name) || (left.key < right.key ? -1 : 1)),
    lines,
    containersAt: containers.ok ? containers.readAt : null,
    containersFailure: containers.ok ? null : containers.reason,
    byServerMissing: view.edges.some((edge) => edge.byServer === undefined),
    mergedServices: [...mergedServices].sort(byOrder(SERVICE_GROUP_ORDER)),
  };
}
