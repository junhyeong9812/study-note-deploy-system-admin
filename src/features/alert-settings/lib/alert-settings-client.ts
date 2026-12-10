/** 알림 서버의 설정 클라이언트(순수 — 설정 · 비밀값을 읽지 않는다. 기준 주소 · 설정용 비밀값은 부르는 쪽이 준다). 알림 서버의 설정 경로만 쓴다(명세 ⑦ A2 · A3 · 7-1 · A1 의 계약).
 *
 * - readSettings(): GET <base>/settings · 머리글 X-Alert-Settings-Secret — getUpstream(5초 · redirect:"manual" · no-store · 호출자 · 요청 ID) 그대로.
 *   2xx 가 아닌 상태는 failureForHttpStatus, 봉투 `{success:true,data:{…}}` 가 아니면 unparseable. 봉투 안은 칸마다 읽는다 —
 *   모르는 칸은 옮기지 않고, 아는 칸이 빠지거나 꼴이 다르면 그 칸만 null(화면이 "알 수 없음").
 * - readMonitorSettings(): 같은 GET /settings 한 번 — readSettings 의 칸에 판의 칸(revisionState: 도는 판 · 저장된 최신 판 · 비상과 까닭 · 고를 수 있는 주소 설정의 이름)을 더한다.
 * - listRevisions() · readRevision(id): GET /settings/revisions · GET /settings/revisions/{id}(같은 GET — 5초). 한 판이 없으면(404) value null.
 * - createRevision · restoreRevision · probe: POST 한 번(다시 보내지 않는다 · 기한 5초 · redirect:"manual" · 호출자 · 요청 ID). 결과의 갈래는 아래 꼴들.
 *   "닿지 않음"(unreachable)은 연결을 맺지 못했을 때만 — 기한 넘김 · 보낸 뒤 끊김 · cause 없는 실패 · 5xx(store_unavailable 의 503 밖) · 2xx 인데 꼴이 틀림은 모름(unknown — 저장됐을 수도 있다).
 * - testSend(requestedBy): POST <base>/settings/test-send 한 번(다시 보내지 않는다) · 본문 {"requested_by"} · 기한 ALERT_TEST_SEND_TIMEOUT_MILLISECONDS(본문까지).
 *   결과: sent(채널마다 — 알림 서버가 준 차례 · 가린 사유 그대로) · too_soon(429 — 남은 초) · unauthorized(401) ·
 *   unreachable(연결을 맺지 못함 — 보내지 않았다) · unknown(기한 넘김 · 보낸 뒤 끊김 · cause 없는 실패 · 5xx · 2xx 인데 꼴이 틀림 — 보냈을 수도 있다) ·
 *   unexpected(그 밖의 4xx · 3xx — 상태만). 실패의 결과에 알림 서버의 원문 · 주소 · 비밀값이 없다.
 * - 모든 호출은 요청을 만들 수 없으면(비밀값에 머리글로 실을 수 없는 글자 · 기준 주소에 계정 정보) 부르지 않고 설정 없음
 *   (읽기 not_configured · 쓰기 kind not_configured — 아무것도 나가지 않았다).
 * 알림 서버는 우리 서비스라 모든 호출이 `X-Caller-Service: admin` 과 그 요청의 `X-Request-Id` 를 싣는다. `X-Alert-Secret`(ALERT_SECRET)은 싣지 않는다. */
import type { FetchLike, TimeoutSignalFactory } from "@/features/auth/lib/types";
import { isConnectFailure } from "@/features/deploy-redeploy/lib/redeploy-accept-client";
import { withCallerService } from "@/shared/lib/caller-service";
import { withRequestId } from "@/shared/lib/request-scope";
import { envelopeData, getUpstream, isNonNegativeInteger, isRecord, upstreamUrl } from "@/shared/lib/upstream-fetch";
import { UPSTREAM_TIMEOUT_MILLISECONDS, failureForHttpStatus, upstreamFailure, type UpstreamResult } from "@/shared/lib/upstream-result";

export const ALERT_SETTINGS_SECRET_HEADER = "X-Alert-Settings-Secret";
export const ALERT_SETTINGS_PATH = "/settings";
export const ALERT_TEST_SEND_PATH = "/settings/test-send";
export const ALERT_REVISIONS_PATH = "/settings/revisions";
export const ALERT_PROBE_PATH = "/settings/monitors/probe";
/** 시험 발송의 기한(본문까지) — 채널 셋을 차례로 보내는 동안 기다린다. 어드민 nginx 의 proxy_read_timeout 30초보다 짧게. 다른 호출은 5초 그대로. */
export const ALERT_TEST_SEND_TIMEOUT_MILLISECONDS = 28_000;

/** 감시 대상 한 줄 — 칸마다 글이 아니면 null. address 는 알림 서버가 가린 꼴(`${MONITOR_*_URL}/경로`). */
export interface AlertMonitor {
  name: string | null;
  expect: string | null;
  address: string | null;
}

export interface AlertChannel {
  kind: string | null;
  configured: boolean | null;
  /** 보내는 차례(설정 안 된 채널은 null) */
  order: number | null;
}

export interface AlertRules {
  failureThreshold: number | null;
  remindEverySeconds: number | null;
  eventSuppressSeconds: number | null;
  roundIntervalSeconds: number | null;
  summaryCron: string | null;
  summaryZone: string | null;
}

/** GET /settings 의 data — 목록 칸이 목록이 아니면 null, 규칙은 칸마다 null. */
export interface AlertSettings {
  monitors: AlertMonitor[] | null;
  channels: AlertChannel[] | null;
  rules: AlertRules;
  /** 이 자리가 감시를 맡고 있는가 */
  active: boolean | null;
}

/** 판의 칸(GET /settings — A1 이 더한 칸). 칸마다 꼴이 다르거나 빠지면 null. */
export interface AlertRevisionState {
  /** 도는 판(감시 파일로 돌면 null) */
  revision: number | null;
  /** 저장된 최신 판(판이 없거나 판 저장소를 쓸 수 없으면 null) */
  latestRevision: number | null;
  emergency: boolean | null;
  /** 비상의 까닭(알림 서버가 준 낱말 그대로 — 모르는 낱말일 수 있다) */
  emergencyReason: string | null;
  /** 고를 수 있는 주소 설정의 이름(값은 오지 않는다) — 목록이 아니거나 글이 아닌 것이 섞이면 null */
  addressVariables: string[] | null;
}

export interface AlertMonitorSettings extends AlertSettings {
  revisionState: AlertRevisionState;
}

/** 판의 목록 한 줄 — 칸 넷(A1). 주소 = 그 주소 설정의 값 + path(알림 서버만 안다). */
export interface AlertMonitorLine {
  name: string;
  address_variable: string;
  path: string;
  expect: string;
}

export interface AlertRevisionDifference {
  added: string[];
  removed: string[];
  changed: string[];
}

/** 판의 기록 한 줄(GET /settings/revisions). 읽을 수 없는 판은 readable false · 대상 수와 차이 null.
 * summary: 앞 판과의 차이 · "uncountable"(알림 서버가 null 을 줌 — 이 판이나 앞 판을 읽을 수 없어 세지 못함) · null(꼴이 맞지 않음). */
export interface AlertRevisionSummary {
  id: number;
  createdAt: string | null;
  createdBy: string | null;
  monitorCount: number | null;
  applied: boolean | null;
  readable: boolean;
  summary: AlertRevisionDifference | "uncountable" | null;
}

/** 한 판(GET /settings/revisions/{id}). 읽을 수 없는 판은 monitors null. */
export interface AlertRevision {
  id: number;
  readable: boolean;
  monitors: AlertMonitorLine[] | null;
}

/** 알림 서버의 검사 실패 한 건(422 validation_failed 의 errors[]) — index 는 목록의 줄(0 부터 · 목록 밖의 칸이면 null). 글은 알림 서버가 준 그대로(그릴 때 무력화). */
export interface AlertFieldError {
  index: number | null;
  field: string;
  code: string;
}

/** 새 판 · 되돌리기의 결과. */
export type AlertRevisionWriteResult =
  | { kind: "created"; revision: number }
  | { kind: "stale"; latestRevision: number | null }
  | { kind: "rejected"; errors: AlertFieldError[] }
  | { kind: "no_change" }
  | { kind: "not_found" }
  | { kind: "store_unavailable" }
  | { kind: "not_configured" }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "unknown"; status?: number }
  | { kind: "unexpected"; status: number };

/** 한 번 불러 보기의 결과 — failed 는 알림 서버의 답을 쓸 수 없을 때(닿지 않음 · 기한 · 그 밖의 상태). */
export type AlertProbeResult =
  | { kind: "probed"; healthy: boolean; reason: string | null }
  | { kind: "too_soon"; retryAfterSeconds: number | null }
  | { kind: "rejected"; errors: AlertFieldError[] }
  | { kind: "not_configured" }
  | { kind: "unauthorized" }
  | { kind: "failed"; status?: number };

export interface AlertTestSendOutcome {
  channel: string;
  delivered: boolean;
  /** 알림 서버가 가린 사유(성공이면 null) */
  reason: string | null;
}

export type AlertTestSendResult =
  | { kind: "sent"; results: AlertTestSendOutcome[] }
  | { kind: "too_soon"; retryAfterSeconds: number | null }
  | { kind: "not_configured" }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "unknown"; status?: number }
  | { kind: "unexpected"; status: number };

export interface AlertSettingsClientOptions {
  baseUrl: string;
  settingsSecret: string;
  fetch: FetchLike;
  timeoutSignal?: TimeoutSignalFactory;
}

export interface AlertSettingsClient {
  readSettings(): Promise<UpstreamResult<AlertSettings>>;
  readMonitorSettings(): Promise<UpstreamResult<AlertMonitorSettings>>;
  listRevisions(): Promise<UpstreamResult<AlertRevisionSummary[]>>;
  /** 그 판이 없으면 value null */
  readRevision(id: number): Promise<UpstreamResult<AlertRevision | null>>;
  createRevision(requestedBy: string, baseRevision: number, monitors: AlertMonitorLine[]): Promise<AlertRevisionWriteResult>;
  restoreRevision(id: number, requestedBy: string, baseRevision: number): Promise<AlertRevisionWriteResult>;
  probe(line: Omit<AlertMonitorLine, "name">): Promise<AlertProbeResult>;
  testSend(requestedBy: string): Promise<AlertTestSendResult>;
}

function defaultTimeoutSignal(milliseconds: number): AbortSignal {
  return AbortSignal.timeout(milliseconds);
}

/** 이 주소 · 머리글로 요청을 만들 수 있는가 — 머리글 값의 글자 · 주소의 계정 정보는 fetch 가 보내기 전에 거절한다(그 예외를 "보냈을 수도"와 섞지 않게 미리 본다). */
export function canBuildRequest(url: string, headers: Record<string, string>): boolean {
  try {
    new Request(url, { headers });
    return true;
  } catch {
    return false;
  }
}

// ---- 꼴 읽기 ----

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function integerOrNull(value: unknown): number | null {
  return isNonNegativeInteger(value) ? value : null;
}

function monitorOf(value: unknown): AlertMonitor {
  const row = isRecord(value) ? value : {};
  return { name: textOrNull(row.name), expect: textOrNull(row.expect), address: textOrNull(row.address) };
}

function channelOf(value: unknown): AlertChannel {
  const row = isRecord(value) ? value : {};
  return { kind: textOrNull(row.kind), configured: typeof row.configured === "boolean" ? row.configured : null, order: integerOrNull(row.order) };
}

function rulesOf(value: unknown): AlertRules {
  const rules = isRecord(value) ? value : {};
  return {
    failureThreshold: integerOrNull(rules.failure_threshold), remindEverySeconds: integerOrNull(rules.remind_every_seconds),
    eventSuppressSeconds: integerOrNull(rules.event_suppress_seconds), roundIntervalSeconds: integerOrNull(rules.round_interval_seconds),
    summaryCron: textOrNull(rules.summary_cron), summaryZone: textOrNull(rules.summary_zone),
  };
}

function settingsOf(data: Record<string, unknown>): AlertSettings {
  return {
    monitors: Array.isArray(data.monitors) ? data.monitors.map(monitorOf) : null,
    channels: Array.isArray(data.channels) ? data.channels.map(channelOf) : null,
    rules: rulesOf(data.rules),
    active: typeof data.active === "boolean" ? data.active : null,
  };
}

function positiveIntegerOrNull(value: unknown): number | null {
  return isNonNegativeInteger(value) && value > 0 ? value : null;
}

function textListOrNull(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((each) => typeof each === "string") ? value as string[] : null;
}

function revisionStateOf(data: Record<string, unknown>): AlertRevisionState {
  return {
    revision: positiveIntegerOrNull(data.revision), latestRevision: positiveIntegerOrNull(data.latest_revision),
    emergency: typeof data.emergency === "boolean" ? data.emergency : null, emergencyReason: textOrNull(data.emergency_reason),
    addressVariables: textListOrNull(data.address_variables),
  };
}

function differenceOf(value: unknown): AlertRevisionDifference | null {
  if (!isRecord(value)) return null;
  const added = textListOrNull(value.added);
  const removed = textListOrNull(value.removed);
  const changed = textListOrNull(value.changed);
  return added === null || removed === null || changed === null ? null : { added, removed, changed };
}

/** 번호가 없는 줄은 그릴 수도 되돌릴 수도 없다 — 그런 줄이 있으면 목록 전체를 unparseable 로 본다(null). */
function revisionSummaryOf(value: unknown): AlertRevisionSummary | null {
  if (!isRecord(value)) return null;
  const id = positiveIntegerOrNull(value.id);
  if (id === null) return null;
  return {
    id, createdAt: textOrNull(value.created_at), createdBy: textOrNull(value.created_by), monitorCount: integerOrNull(value.monitor_count),
    applied: typeof value.applied === "boolean" ? value.applied : null, readable: value.readable === true,
    summary: value.summary === null ? "uncountable" : differenceOf(value.summary),
  };
}

/** 줄의 칸 넷이 모두 글이어야 한다(아니면 null — 그 목록으로는 새 판을 만들지 않는다). 가린 주소(address) 등 다른 칸은 옮기지 않는다. */
function monitorLineOf(value: unknown): AlertMonitorLine | null {
  if (!isRecord(value)) return null;
  const { name, address_variable: addressVariable, path, expect } = value;
  if (typeof name !== "string" || typeof addressVariable !== "string" || typeof path !== "string" || typeof expect !== "string") return null;
  return { name, address_variable: addressVariable, path, expect };
}

/** 한 판 — 읽을 수 있다는데 줄의 꼴이 틀리면 null(unparseable). */
function revisionOf(data: Record<string, unknown>): AlertRevision | null {
  const id = positiveIntegerOrNull(data.id);
  if (id === null) return null;
  if (data.readable !== true) return { id, readable: false, monitors: null };
  if (!Array.isArray(data.monitors)) return null;
  const monitors = data.monitors.map(monitorLineOf);
  return monitors.some((line) => line === null) ? null : { id, readable: true, monitors: monitors as AlertMonitorLine[] };
}

function fieldErrorOf(value: unknown): AlertFieldError {
  const row = isRecord(value) ? value : {};
  return { index: integerOrNull(row.index), field: textOrNull(row.field) ?? "", code: textOrNull(row.code) ?? "" };
}

/** 422 의 본문 → 검사 실패(validation_failed — errors[]) · 바뀐 것 없음(no_change) · 그 밖(null). */
function validationOf(json: unknown): { kind: "rejected"; errors: AlertFieldError[] } | { kind: "no_change" } | null {
  const error = isRecord(json) && isRecord(json.error) ? json.error : null;
  if (error?.code === "no_change") return { kind: "no_change" };
  if (error?.code !== "validation_failed") return null;
  return { kind: "rejected", errors: Array.isArray(error.errors) ? error.errors.map(fieldErrorOf) : [] };
}

function errorCodeOf(json: unknown): unknown {
  return isRecord(json) && isRecord(json.error) ? json.error.code : undefined;
}

function revisionWriteResultFor(status: number, json: unknown): AlertRevisionWriteResult {
  if (status === 201) {
    const revision = isRecord(json) && json.success === true && isRecord(json.data) ? positiveIntegerOrNull(json.data.revision) : null;
    return revision === null ? { kind: "unknown", status } : { kind: "created", revision };
  }
  if (status >= 200 && status < 300) return { kind: "unknown", status };
  // 503 은 알림 서버가 store_unavailable 이라고 말할 때만 "쓰지 않음" — 그 밖의 5xx 는 쓴 뒤의 오류일 수 있다
  if (status === 503 && errorCodeOf(json) === "store_unavailable") return { kind: "store_unavailable" };
  if (status >= 500) return { kind: "unknown", status };
  if (status === 409 && errorCodeOf(json) === "stale_revision") {
    const error = (json as { error: Record<string, unknown> }).error;
    return { kind: "stale", latestRevision: positiveIntegerOrNull(error.latest_revision) };
  }
  if (status === 404) return { kind: "not_found" };
  if (status === 401) return { kind: "unauthorized" };
  if (status === 422) return validationOf(json) ?? { kind: "unexpected", status };
  return { kind: "unexpected", status };
}

function probeResultFor(status: number, json: unknown, headers: Headers): AlertProbeResult {
  if (status === 200) {
    const data = isRecord(json) && json.success === true && isRecord(json.data) ? json.data : null;
    if (data !== null && typeof data.healthy === "boolean" && (data.reason === null || data.reason === undefined || typeof data.reason === "string")) {
      return { kind: "probed", healthy: data.healthy, reason: typeof data.reason === "string" ? data.reason : null };
    }
    return { kind: "failed", status };
  }
  if (status === 429) return { kind: "too_soon", retryAfterSeconds: retryAfterOf(json, headers) };
  if (status === 401) return { kind: "unauthorized" };
  const validation = status === 422 ? validationOf(json) : null;
  return validation?.kind === "rejected" ? validation : { kind: "failed", status };
}

function outcomeOf(value: unknown): AlertTestSendOutcome | null {
  if (!isRecord(value) || typeof value.channel !== "string" || typeof value.delivered !== "boolean") return null;
  if (value.reason !== null && typeof value.reason !== "string") return null;
  return { channel: value.channel, delivered: value.delivered, reason: value.reason };
}

/** 429 의 남은 초 — 본문의 error.retry_after_seconds, 없으면 Retry-After 머리글(초). 둘 다 없으면 null. */
function retryAfterOf(json: unknown, headers: Headers): number | null {
  const fromBody = isRecord(json) && isRecord(json.error) ? json.error.retry_after_seconds : undefined;
  if (isNonNegativeInteger(fromBody)) return fromBody;
  const header = headers.get("retry-after");
  return header !== null && /^\d{1,6}$/.test(header) ? Number(header) : null;
}

function testSendResultFor(status: number, json: unknown, headers: Headers): AlertTestSendResult {
  if (status === 200) {
    const data = isRecord(json) && json.success === true && isRecord(json.data) ? json.data : null;
    const outcomes = data !== null && Array.isArray(data.results) ? data.results.map(outcomeOf) : null;
    return outcomes === null || outcomes.some((outcome) => outcome === null)
      ? { kind: "unknown" } : { kind: "sent", results: outcomes as AlertTestSendOutcome[] };
  }
  if (status >= 200 && status < 300) return { kind: "unknown" };
  // 5xx 는 보냈는지 모른다 — 채널에 보낸 뒤에 오류로 답할 수 있다. "보내지 않음"은 연결을 맺지 못했을 때만.
  if (status >= 500) return { kind: "unknown", status };
  if (status === 429) return { kind: "too_soon", retryAfterSeconds: retryAfterOf(json, headers) };
  if (status === 401) return { kind: "unauthorized" };
  return { kind: "unexpected", status };   // 그 밖의 4xx · 3xx
}

/** POST 한 번의 결과 — 요청을 만들 수 없음 · 연결을 맺지 못함 · 그 밖의 실패(모름) · 받은 응답(본문을 다 읽지 못했으면 bodyRead false · json null). */
type SettingsPostOutcome =
  | { kind: "not_configured" }
  | { kind: "unreachable" }
  | { kind: "unknown" }
  | { kind: "response"; status: number; headers: Headers; json: unknown; bodyRead: boolean };

/** 설정 경로에 POST 한 번 — 기한(본문까지) · redirect:"manual" · no-store · 호출자 · 요청 ID · 설정용 비밀값. 다시 보내지 않는다. */
async function postSettings(options: AlertSettingsClientOptions, path: string, body: unknown, timeoutMilliseconds: number): Promise<SettingsPostOutcome> {
  const url = upstreamUrl(options.baseUrl, path);
  const settingsHeaders = { [ALERT_SETTINGS_SECRET_HEADER]: options.settingsSecret };
  if (!canBuildRequest(url, settingsHeaders)) return { kind: "not_configured" };
  const headers = withRequestId(withCallerService({ Accept: "application/json", "Content-Type": "application/json", ...settingsHeaders }));
  const signal = (options.timeoutSignal ?? defaultTimeoutSignal)(timeoutMilliseconds);
  let response: Response;
  try {
    response = await options.fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal, redirect: "manual", cache: "no-store" });
  } catch (error) {
    return isConnectFailure(error, signal) ? { kind: "unreachable" } : { kind: "unknown" };
  }
  try {
    const text = await response.text();
    let json: unknown = null;
    try { json = JSON.parse(text) as unknown; } catch { json = null; }
    return { kind: "response", status: response.status, headers: response.headers, json, bodyRead: true };
  } catch {
    return { kind: "response", status: response.status, headers: response.headers, json: null, bodyRead: false };
  }
}

export function createAlertSettingsClient(options: AlertSettingsClientOptions): AlertSettingsClient {
  const settingsHeaders = { [ALERT_SETTINGS_SECRET_HEADER]: options.settingsSecret };
  /** 설정 경로 GET 한 번 → 봉투의 data(2xx 밖 · 봉투가 아니면 실패). 404 는 notFound 가 있으면 그 값. */
  async function readData(path: string): Promise<UpstreamResult<Record<string, unknown>> | { ok: true; notFound: true }> {
    const url = upstreamUrl(options.baseUrl, path);
    if (!canBuildRequest(url, settingsHeaders)) return upstreamFailure("not_configured");
    const response = await getUpstream(url, { fetch: options.fetch, timeoutSignal: options.timeoutSignal, headers: settingsHeaders });
    if (!response.ok) return response;
    if (response.status === 404) return { ok: true, notFound: true };
    if (response.status !== 200) return failureForHttpStatus(response.status);
    const data = envelopeData(response);
    return data === undefined ? upstreamFailure("unparseable") : { ok: true, value: data };
  }
  async function readSettingsData(): Promise<UpstreamResult<Record<string, unknown>>> {
    const data = await readData(ALERT_SETTINGS_PATH);
    return "notFound" in data ? failureForHttpStatus(404) : data;
  }
  async function writeRevision(path: string, body: unknown): Promise<AlertRevisionWriteResult> {
    const posted = await postSettings(options, path, body, UPSTREAM_TIMEOUT_MILLISECONDS);
    if (posted.kind !== "response") return posted;
    // 상태는 받았는데 본문이 끊겼다 — 2xx · 5xx 는 썼는지 모른다, 그 밖은 상태로 가른다
    if (!posted.bodyRead && (posted.status < 300 || posted.status >= 500)) return { kind: "unknown", status: posted.status };
    return revisionWriteResultFor(posted.status, posted.json);
  }
  return {
    async readSettings() {
      const data = await readSettingsData();
      return data.ok ? { ok: true, value: settingsOf(data.value) } : data;
    },
    async readMonitorSettings() {
      const data = await readSettingsData();
      return data.ok ? { ok: true, value: { ...settingsOf(data.value), revisionState: revisionStateOf(data.value) } } : data;
    },
    async listRevisions() {
      const data = await readData(ALERT_REVISIONS_PATH);
      if ("notFound" in data) return failureForHttpStatus(404);
      if (!data.ok) return data;
      const rows = Array.isArray(data.value.revisions) ? data.value.revisions.map(revisionSummaryOf) : null;
      return rows === null || rows.some((row) => row === null) ? upstreamFailure("unparseable") : { ok: true, value: rows as AlertRevisionSummary[] };
    },
    async readRevision(id) {
      const data = await readData(`${ALERT_REVISIONS_PATH}/${id}`);
      if ("notFound" in data) return { ok: true, value: null };
      if (!data.ok) return data;
      const revision = revisionOf(data.value);
      return revision === null ? upstreamFailure("unparseable") : { ok: true, value: revision };
    },
    createRevision(requestedBy, baseRevision, monitors) {
      // 줄의 칸 넷만 싣는다(가린 주소 · 그 밖의 칸 없음)
      const lines = monitors.map(({ name, address_variable: addressVariable, path, expect }) => ({ name, address_variable: addressVariable, path, expect }));
      return writeRevision(ALERT_REVISIONS_PATH, { requested_by: requestedBy, base_revision: baseRevision, monitors: lines });
    },
    restoreRevision(id, requestedBy, baseRevision) {
      return writeRevision(`${ALERT_REVISIONS_PATH}/${id}/restore`, { requested_by: requestedBy, base_revision: baseRevision });
    },
    async probe({ address_variable: addressVariable, path, expect }) {
      const posted = await postSettings(options, ALERT_PROBE_PATH, { address_variable: addressVariable, path, expect }, UPSTREAM_TIMEOUT_MILLISECONDS);
      if (posted.kind === "not_configured") return posted;
      if (posted.kind !== "response") return { kind: "failed" };
      return probeResultFor(posted.status, posted.json, posted.headers);
    },
    async testSend(requestedBy) {
      const posted = await postSettings(options, ALERT_TEST_SEND_PATH, { requested_by: requestedBy }, ALERT_TEST_SEND_TIMEOUT_MILLISECONDS);
      if (posted.kind !== "response") return posted;
      // 상태는 받았는데 본문이 끊겼다 — 2xx 는 본문이 있어야 채널마다의 결과를 알 수 있어 모름, 그 밖은 상태로 가른다(5xx 는 모름)
      if (!posted.bodyRead && posted.status >= 200 && posted.status < 300) return { kind: "unknown" };
      return testSendResultFor(posted.status, posted.json, posted.headers);
    },
  };
}
