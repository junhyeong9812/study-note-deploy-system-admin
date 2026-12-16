/** 통신 지도의 감시 출처 셋을 부르는 클라이언트(순수 — 설정을 읽지 않는다. 주소 · 비밀값은 부르는 쪽이 준다).
 * - 관측 서버 `GET <OBSERVE_URL>/watch/rules`(X-Observe-Secret) — README "걸려 있는 감시 규칙". 없는 판(404)은 받지 못함(status 404).
 * - 알림 서버 `GET <ALERT_URL>/monitors`(X-Alert-Secret) — 상태 화면과 같은 해석(parseMonitors — 까닭을 가린다).
 * - 관측 서버 `GET <OBSERVE_URL>/logs/stats`(X-Observe-Secret · 기간 없음 = 최근 24시간) — `counts[{hour, service, level, count}]` 를 서비스마다
 *   마지막 시간대 · 건수로 접는다(이름의 꼴이 아닌 서비스의 줄은 접지 않는다 — 어느 컨테이너에도 이어지지 않는다).
 * 호출마다 5초 기한 · GET · redirect:"manual" · no-store(getUpstream). 주소나 비밀값이 비면 부르지 않고 not_configured.
 * 응답의 해석은 신뢰 경계 — 옮긴 값을 브라우저와 같은 함수(traffic-watch-sources 의 parse*View)로 보고, 틀리면 그 조회만 unparseable. 던지지 않는다. */
import type { FetchLike, TimeoutSignalFactory } from "@/features/auth/lib/types";
import { parseMonitors } from "@/features/status/lib/status-overview";
import {
  RESOURCE_RULE_NUMBER_FIELDS, WATCH_SERVICE_NAME_PATTERN, parseLogHoursView, parseWatchMonitorsView, parseWatchRulesView,
  type LogHoursView, type WatchMonitorView, type WatchReceived, type WatchRulesView,
} from "@/features/traffic-map/lib/traffic-watch-sources";
import { parseIsoUtc } from "@/shared/lib/query-input";
import { envelopeData, getUpstream, isHttpBaseUrl, isNonNegativeInteger, isRecord, upstreamUrl, type UpstreamResponse } from "@/shared/lib/upstream-fetch";
import { failureForHttpStatus, upstreamFailure, type UpstreamFailure } from "@/shared/lib/upstream-result";

export const WATCH_RULES_PATH = "/watch/rules";
export const ALERT_MONITORS_PATH = "/monitors";
export const LOG_STATS_PATH = "/logs/stats";

export interface TrafficWatchClientOptions {
  observeUrl: string;
  observeSecret: string;
  alertUrl: string;
  alertSecret: string;
  fetch: FetchLike;
  timeoutSignal?: TimeoutSignalFactory;
}

export interface TrafficWatchClient {
  watchRules(): Promise<WatchReceived<WatchRulesView>>;
  monitors(): Promise<WatchReceived<WatchMonitorView[]>>;
  logHours(): Promise<WatchReceived<LogHoursView>>;
}

function failed(failure: UpstreamFailure): WatchReceived<never> {
  return { ok: false, reason: failure.reason, status: failure.status ?? null };
}

/** 관측 서버의 규칙 조회의 data → 화면의 꼴(칸 이름만 옮긴다 — 꼴은 parseWatchRulesView 가 본다). */
function watchRulesCandidate(data: Record<string, unknown>): unknown {
  const resourceRules = isRecord(data.resource_rules) ? data.resource_rules.rules : undefined;
  const logSilent = isRecord(data.log_silent) ? data.log_silent : undefined;
  if (!Array.isArray(resourceRules) || logSilent === undefined) return null;
  const silentLine = (row: unknown) => (isRecord(row)
    ? { thresholdMs: row.threshold_ms, firing: row.firing, since: row.since, lastReceivedAt: row.last_received_at } : row);
  return {
    resourceRules: resourceRules.map((row) => (isRecord(row)
      ? { rule: row.rule, scope: row.scope, numbers: Object.fromEntries(RESOURCE_RULE_NUMBER_FIELDS.filter((field) => row[field] !== undefined).map((field) => [field, row[field]])) }
      : row)),
    logSilent: {
      judging: logSilent.judging, lastJudgedAt: logSilent.last_judged_at,
      services: Array.isArray(logSilent.services)
        ? logSilent.services.map((row) => (isRecord(row) ? { service: row.service, server: row.server, ...silentLine(row) as object } : row)) : logSilent.services,
      all: logSilent.all === null ? null : silentLine(logSilent.all),
    },
  };
}

/** `/logs/stats` 의 data → 서비스마다 마지막 시간대 · 건수(건수 0 인 줄은 들어온 것이 아니다). 줄의 꼴이 틀리면 null. */
function logHoursCandidate(data: Record<string, unknown>): unknown {
  if (!Array.isArray(data.counts)) return null;
  const services = new Map<string, { lastHour: number; lastHourAt: string; count: number }>();
  for (const row of data.counts) {
    if (!isRecord(row) || typeof row.hour !== "string" || typeof row.service !== "string" || !isNonNegativeInteger(row.count)) return null;
    const hour = parseIsoUtc(row.hour);
    if (hour === null) return null;
    if (row.count === 0 || !WATCH_SERVICE_NAME_PATTERN.test(row.service)) continue;
    const known = services.get(row.service);
    if (known === undefined) services.set(row.service, { lastHour: hour, lastHourAt: row.hour, count: row.count });
    else services.set(row.service, { ...(hour > known.lastHour ? { lastHour: hour, lastHourAt: row.hour } : known), count: known.count + row.count });
  }
  return {
    from: data.from, to: data.to,
    services: [...services].map(([service, line]) => ({ service, lastHourAt: line.lastHourAt, count: line.count })).sort((left, right) => (left.service < right.service ? -1 : 1)),
  };
}

export function createTrafficWatchClient(options: TrafficWatchClientOptions): TrafficWatchClient {
  /** 한 번 부르고 2xx 의 봉투를 해석한다 — 설정이 비면 부르지 않는다 · 2xx 가 아니면 상태의 실패 · 꼴이 틀리거나 뜻밖의 예외는 unparseable. */
  const call = async <Value>(baseUrl: string, secretHeader: string, secret: string, path: string,
                             interpret: (response: UpstreamResponse) => Value | null): Promise<WatchReceived<Value>> => {
    if (!isHttpBaseUrl(baseUrl) || secret.length === 0) return failed(upstreamFailure("not_configured"));
    try {
      const response = await getUpstream(upstreamUrl(baseUrl, path), { fetch: options.fetch, timeoutSignal: options.timeoutSignal, headers: { [secretHeader]: secret } });
      if (!response.ok) return failed(response);
      if (response.status < 200 || response.status >= 300) return failed(failureForHttpStatus(response.status));
      const value = interpret(response);
      return value === null ? failed(upstreamFailure("unparseable")) : { ok: true, value };
    } catch {
      return failed(upstreamFailure("unparseable"));
    }
  };
  const enveloped = <Value>(candidate: (data: Record<string, unknown>) => unknown, parse: (value: unknown) => Value | null) => (response: UpstreamResponse) => {
    const data = envelopeData(response);
    return data === undefined ? null : parse(candidate(data));
  };
  return {
    watchRules: () => call(options.observeUrl, "X-Observe-Secret", options.observeSecret, WATCH_RULES_PATH, enveloped(watchRulesCandidate, parseWatchRulesView)),
    monitors: () => call(options.alertUrl, "X-Alert-Secret", options.alertSecret, ALERT_MONITORS_PATH, (response) => {
      const view = parseMonitors(response);
      return view === null ? null : parseWatchMonitorsView(view.monitors);
    }),
    logHours: () => call(options.observeUrl, "X-Observe-Secret", options.observeSecret, LOG_STATS_PATH, enveloped(logHoursCandidate, parseLogHoursView)),
  };
}
