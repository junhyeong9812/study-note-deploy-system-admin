/** 통신 지도가 함께 받는 감시의 출처 셋(순수 — 브라우저 조각도 이 파일을 쓴다: 서버 모듈 · 설정 · 클라이언트 · fetch 를 값으로 가져오지 않는다).
 * - 관측 서버 `GET /watch/rules`: 걸려 있는 자원 규칙의 수치 · 로그 무소식 감시의 대상과 상태(글자 규칙은 싣지 않는다 — 이름도).
 * - 알림 서버 `GET /monitors`: 헬스 감시마다 이름 · 상태(UP · DOWN · UNKNOWN) · DOWN 의 시작 · 까닭(주소 꼴은 가린다).
 * - 관측 서버 `GET /logs/stats`(시 단위 — 5분 주기): 서비스마다 로그가 들어온 마지막 시간대.
 * 출처마다 받았으면 값, 받지 못했으면 까닭 하나(조회마다 실패가 따로 갈린다 — 하나가 실패해도 나머지와 지도는 그대로).
 * 서버 쪽(관측 · 알림 서버의 응답을 옮긴 것)과 브라우저 쪽(흐름의 사건)이 같은 함수(parse*View)로 꼴을 본다 — 틀리면 그 출처만 받지 못한 것.
 * 받은 글자 가운데 화면에 실리는 것(감시의 까닭)은 maskUpstreamReason 을 지난다. 주소 · 비밀값 · 글자 규칙의 패턴은 싣지 않는다. */
import { parseIsoUtc } from "@/shared/lib/query-input";
import { maskUpstreamReason } from "@/shared/lib/upstream-reason";
import { UPSTREAM_FAILURE_MESSAGES, type UpstreamFailureReason } from "@/shared/lib/upstream-result";

/** 받았으면 값, 받지 못했으면 까닭(고정 낱말)과 받은 HTTP 상태(응답이 있었을 때 — 404 는 그 조회가 없는 옛 판). */
export type WatchReceived<Value> = { ok: true; value: Value } | { ok: false; reason: UpstreamFailureReason; status: number | null };

/** 관측 서버의 자원 규칙 — 이 차례(README "걸려 있는 감시 규칙"). 서버 단위는 디스크 둘 · 메모리 · CPU · 끊김, 컨테이너 단위는 재시작. */
export const RESOURCE_RULE_ORDER = ["disk_warning", "disk_critical", "memory", "cpu", "restarts", "silent"] as const;
export const SERVER_RULE_NAMES: readonly string[] = ["disk_warning", "disk_critical", "memory", "cpu", "silent"];
/** 규칙의 수치 칸(관측 서버의 이름 그대로) — 이 밖의 칸은 버린다. */
export const RESOURCE_RULE_NUMBER_FIELDS = [
  "threshold_pct", "resolve_margin_pct", "consecutive", "recent_ms", "for_ms", "resolve_pct", "resolve_for_ms", "increase", "window_ms", "after_ms",
] as const;
export type ResourceRuleNumberField = (typeof RESOURCE_RULE_NUMBER_FIELDS)[number];

export interface ResourceRuleView {
  rule: string;
  scope: "server" | "container";
  numbers: Partial<Record<ResourceRuleNumberField, number>>;
}

/** 로그 무소식 감시의 한 줄(서비스 하나 · 또는 전체 스트림). firing null = 판정한 적이 없다(모름). */
export interface LogSilentLine {
  thresholdMs: number;
  firing: boolean | null;
  since: string | null;
  lastReceivedAt: string | null;
}

export interface LogSilentServiceLine extends LogSilentLine {
  service: string;
  server: string;
}

export interface WatchRulesView {
  resourceRules: ResourceRuleView[];
  logSilent: {
    /** false = 판정 보류 중(firing 은 마지막 판정의 값이지 지금의 사실이 아니다) */
    judging: boolean;
    lastJudgedAt: string | null;
    services: LogSilentServiceLine[];
    all: LogSilentLine | null;
  };
}

export const MONITOR_STATES = ["UP", "DOWN", "UNKNOWN"] as const;
export type MonitorState = (typeof MONITOR_STATES)[number];

export interface WatchMonitorView {
  name: string;
  status: MonitorState;
  /** DOWN 의 시작(ISO) — 없으면 null */
  downSince: string | null;
  /** 마지막 확인의 까닭(가린 글자) — 없으면 "" */
  reason: string;
}

/** 로그의 시 단위 통계 — 서비스마다 로그가 들어온 마지막 시간대(그 시간대의 시작)와 기간 안의 건수. from · to 는 관측 서버가 쓴 기간. */
export interface LogHoursView {
  from: string;
  to: string;
  services: { service: string; lastHourAt: string; count: number }[];
}

export interface TrafficWatchSnapshot {
  rules: WatchReceived<WatchRulesView>;
  monitors: WatchReceived<WatchMonitorView[]>;
  logHours: WatchReceived<LogHoursView>;
}

/** 부르지 않은 때(첫 그림을 다른 길로 만든 경우)의 값 — 모두 받지 못한 것으로(지어 그리지 않는다). */
export const TRAFFIC_WATCH_NOT_READ: TrafficWatchSnapshot = {
  rules: { ok: false, reason: "unavailable", status: null },
  monitors: { ok: false, reason: "unavailable", status: null },
  logHours: { ok: false, reason: "unavailable", status: null },
};

/** 감시 이름의 꼴(알림 서버가 받는 꼴 — MonitorDefinition.kt) · 규칙 · 서비스 · 서버 이름의 꼴. */
export const MONITOR_NAME_PATTERN = /^[a-z0-9-]{1,40}$/;
const RULE_NAME_PATTERN = /^[a-z_]{1,32}$/;
export const WATCH_SERVICE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/;

type UnknownRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is UnknownRecord => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isIso = (value: unknown): value is string => typeof value === "string" && parseIsoUtc(value) !== null;
const isIsoOrNull = (value: unknown): value is string | null => value === null || isIso(value);
const isServiceName = (value: unknown): value is string => typeof value === "string" && WATCH_SERVICE_NAME_PATTERN.test(value);

/** 한 줄이라도 틀리면 null. */
function parseEvery<Item>(value: unknown, parse: (row: unknown) => Item | null): Item[] | null {
  if (!Array.isArray(value)) return null;
  const items: Item[] = [];
  for (const row of value) {
    const item = parse(row);
    if (item === null) return null;
    items.push(item);
  }
  return items;
}

function parseResourceRule(value: unknown): ResourceRuleView | null {
  if (!isRecord(value) || typeof value.rule !== "string" || !RULE_NAME_PATTERN.test(value.rule)) return null;
  if (value.scope !== "server" && value.scope !== "container") return null;
  const source = isRecord(value.numbers) ? value.numbers : null;
  if (source === null) return null;
  const numbers: Partial<Record<ResourceRuleNumberField, number>> = {};
  for (const field of RESOURCE_RULE_NUMBER_FIELDS) {
    const number = source[field];
    if (number === undefined) continue;
    if (typeof number !== "number" || !Number.isFinite(number) || number < 0) return null;
    numbers[field] = number;
  }
  return { rule: value.rule, scope: value.scope, numbers };
}

function parseLogSilentLine(value: unknown): LogSilentLine | null {
  if (!isRecord(value)) return null;
  const { thresholdMs, firing, since, lastReceivedAt } = value;
  if (!isCount(thresholdMs) || !(firing === null || typeof firing === "boolean") || !isIsoOrNull(since) || !isIsoOrNull(lastReceivedAt)) return null;
  return { thresholdMs, firing, since, lastReceivedAt };
}

function parseLogSilentServiceLine(value: unknown): LogSilentServiceLine | null {
  const line = parseLogSilentLine(value);
  if (line === null || !isRecord(value) || !isServiceName(value.service) || !isServiceName(value.server)) return null;
  return { service: value.service, server: value.server, ...line };
}

/** 규칙 조회의 꼴 — 서버 쪽(관측 서버의 응답을 옮긴 것)과 브라우저 쪽이 같은 함수. 틀리면 null. */
export function parseWatchRulesView(value: unknown): WatchRulesView | null {
  if (!isRecord(value) || !isRecord(value.logSilent)) return null;
  const resourceRules = parseEvery(value.resourceRules, parseResourceRule);
  const { judging, lastJudgedAt, all } = value.logSilent;
  if (resourceRules === null || typeof judging !== "boolean" || !isIsoOrNull(lastJudgedAt)) return null;
  const services = parseEvery(value.logSilent.services, parseLogSilentServiceLine);
  const allLine = all === null ? null : parseLogSilentLine(all);
  if (services === null || (all !== null && allLine === null)) return null;
  return { resourceRules, logSilent: { judging, lastJudgedAt, services, all: allLine } };
}

function parseMonitor(value: unknown): WatchMonitorView | null {
  if (!isRecord(value)) return null;
  const { name, status, downSince, reason } = value;
  if (typeof name !== "string" || !MONITOR_NAME_PATTERN.test(name) || typeof reason !== "string" || !isIsoOrNull(downSince)) return null;
  if (typeof status !== "string" || !(MONITOR_STATES as readonly string[]).includes(status)) return null;
  return { name, status: status as MonitorState, downSince, reason: maskUpstreamReason(reason) };
}

/** 헬스 감시 목록의 꼴 — 같은 이름 두 번이면 틀림. 까닭은 가린다(이미 가린 글자를 다시 지나도 같다). */
export function parseWatchMonitorsView(value: unknown): WatchMonitorView[] | null {
  const monitors = parseEvery(value, parseMonitor);
  if (monitors === null || new Set(monitors.map((monitor) => monitor.name)).size !== monitors.length) return null;
  return monitors;
}

/** 로그의 시 단위 통계의 꼴 — 서비스마다 한 줄. */
export function parseLogHoursView(value: unknown): LogHoursView | null {
  if (!isRecord(value) || !isIso(value.from) || !isIso(value.to)) return null;
  const services = parseEvery(value.services, (row) => (isRecord(row) && isServiceName(row.service) && isIso(row.lastHourAt) && isCount(row.count)
    ? { service: row.service, lastHourAt: row.lastHourAt, count: row.count } : null));
  if (services === null || new Set(services.map((line) => line.service)).size !== services.length) return null;
  return { from: value.from, to: value.to, services };
}

/** 받지 못한 까닭 — 아는 낱말과 HTTP 상태(정수 또는 null)만. */
function parseReceived<Value>(value: unknown, parse: (candidate: unknown) => Value | null): WatchReceived<Value> | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) {
    const parsed = parse(value.value);
    return parsed === null ? null : { ok: true, value: parsed };
  }
  if (value.ok !== false || typeof value.reason !== "string" || !Object.hasOwn(UPSTREAM_FAILURE_MESSAGES, value.reason)) return null;
  const { status } = value;
  if (status !== null && !(Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599)) return null;
  return { ok: false, reason: value.reason as UpstreamFailureReason, status: status as number | null };
}

/** 흐름의 사건에 실린 감시의 몫 — 출처 하나라도 꼴이 틀리면 null(사건 전체를 버린다 — 서버 쪽이 이미 같은 함수로 본 값이라 틀리면 깨진 사건이다). */
export function parseTrafficWatchSnapshot(value: unknown): TrafficWatchSnapshot | null {
  if (!isRecord(value)) return null;
  const rules = parseReceived(value.rules, parseWatchRulesView);
  const monitors = parseReceived(value.monitors, parseWatchMonitorsView);
  const logHours = parseReceived(value.logHours, parseLogHoursView);
  return rules === null || monitors === null || logHours === null ? null : { rules, monitors, logHours };
}
