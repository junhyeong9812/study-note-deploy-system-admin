/** 테스트 전용 — 가짜 알림 서버: 감시 대상의 판(명세 ⑦ "A1 의 계약" — study-note-deploy-system-alert 의 settings/SettingsController.kt · MonitorRevisions.kt 의 응답 꼴 그대로).
 * 주소는 upstream-test-fakes 의 FAKE_ALERT_URL(문서용 도메인), 비밀값은 명백한 가짜. 받은 요청을 남기고, "METHOD /경로"(경로는 실제 경로 그대로 — 예 "GET /settings/revisions/3")로 답을 바꿔 끼운다.
 * - 설정 경로(/settings…): 머리글 X-Alert-Settings-Secret 이 맞아야 한다(아니면 401 `{success:false,error:{code:"unauthorized"}}` — 인증이 무엇보다 먼저).
 *   GET /settings · GET /settings/revisions · GET /settings/revisions/{id} · POST /settings/revisions · POST /settings/revisions/{id}/restore ·
 *   POST /settings/monitors/probe · POST /settings/test-send.
 * - GET /monitors: 머리글 X-Alert-Secret(ALERT_SECRET) — 대상마다 `{name,status:"UP"|"DOWN"|"UNKNOWN",down_since,reason}`(AlertController.kt).
 * - POST /events: 202(로그인 잠금 알림 — 비밀번호 재확인의 로그인 흐름이 부를 수 있다).
 * 새 판 · 되돌리기의 차례는 알림 서버와 같다: 저장소(503) → 낡은 base(409 stale_revision + latest_revision) → 검사(422 validation_failed · errors[]) → 같은 목록(422 no_change) → 201 {revision}.
 * 판은 덧붙이기만 한다(적용 표식은 바퀴가 채우는 것이라 가짜는 새 판을 적용 전으로 둔다 — 도는 판은 runningRevision 이 정한다). */
import { vi } from "vitest";
import { ALERT_SETTINGS_HEADER, FAKE_ALERT_SETTINGS_SECRET, alertSettingsData } from "@/features/alert-settings/lib/alert-settings-test-fakes";
import { FAKE_ALERT_SECRET, jsonBody, type RoutedFetchHandler } from "@/shared/lib/upstream-test-fakes";

/** 목록의 한 줄 — 칸 넷(A1). 가린 주소 = `${address_variable}` + path. */
export interface FakeMonitorLine { name: string; address_variable: string; path: string; expect: string }

export interface FakeRevision {
  id: number;
  created_at: string;
  created_by: string;
  /** null = 글이 깨진 판(readable:false) */
  monitors: FakeMonitorLine[] | null;
  applied: boolean;
}

/** 알림 서버의 설정에 있는 주소 설정의 이름(값은 내지 않는다 — 정렬된 이름). */
export const FAKE_ADDRESS_VARIABLES: readonly string[] = ["MONITOR_BACKEND_URL", "MONITOR_FRONT_URL", "MONITOR_LLM_URL"];

export function monitorLine(name: string, addressVariable: string, path: string, expect = "status"): FakeMonitorLine {
  return { name, address_variable: addressVariable, path, expect };
}

export const BACKEND_LINE = monitorLine("backend", "MONITOR_BACKEND_URL", "/actuator/health", "status");
export const BACKEND_DEPS_LINE = monitorLine("backend-deps", "MONITOR_BACKEND_URL", "/api/health/dependencies", "components");
export const LLM_LINE = monitorLine("llm", "MONITOR_LLM_URL", "/health", "status");
export const FRONT_ROOT_LINE = monitorLine("front", "MONITOR_FRONT_URL", "/", "status");
export const FRONT_LINE = monitorLine("front", "MONITOR_FRONT_URL", "/healthz", "status");

/** 판 셋 — 모두 적용됨 · 도는 판 = 저장된 최신 = 3.
 * 1(seed): backend · backend-deps · llm / 2: llm 을 빼고 front(/) 를 더함 / 3: front 의 경로를 /healthz 로 고침. */
export function defaultRevisions(): FakeRevision[] {
  return [
    { id: 1, created_at: "2026-12-10T00:00:00Z", created_by: "seed", monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, LLM_LINE], applied: true },
    { id: 2, created_at: "2026-12-10T01:00:00Z", created_by: "admin·fake-admin-id-zq", monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_ROOT_LINE], applied: true },
    { id: 3, created_at: "2026-12-10T02:00:00Z", created_by: "admin·fake-admin-id-zq", monitors: [BACKEND_LINE, BACKEND_DEPS_LINE, FRONT_LINE], applied: true },
  ];
}

const NAME = /^[a-z0-9-]{1,40}$/;
const PATH = /^\/[A-Za-z0-9._~/-]{0,200}$/;
const REVISION_NUMBER = /^[1-9][0-9]{0,9}$/;
const EXPECTATIONS = ["status", "components"];
const MAX_MONITORS = 40;

function failure(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return jsonBody({ success: false, error: { code, ...extra } }, status);
}

interface FieldError { index: number | null; field: string; code: string }

function validationFailed(errors: FieldError[]): Response {
  return failure(422, "validation_failed", { errors });
}

/** 알림 서버의 TestSend.neutralized 와 같은 꼴 — 글자 · 숫자 · 빈칸 · . _ - 밖은 `·`(`admin:계정` → `admin·계정`). */
export function neutralizedRequester(requestedBy: string): string {
  return requestedBy.normalize("NFC").replace(/[^\p{L}\p{N} ._-]/gu, "·");
}

function sameLines(left: FakeMonitorLine[], right: FakeMonitorLine[]): boolean {
  const key = (line: FakeMonitorLine) => JSON.stringify([line.name, line.address_variable, line.path, line.expect]);
  const leftKeys = new Set(left.map(key));
  const rightKeys = new Set(right.map(key));
  return leftKeys.size === rightKeys.size && [...leftKeys].every((each) => rightKeys.has(each));
}

function differenceOf(before: FakeMonitorLine[], after: FakeMonitorLine[]) {
  const old = new Map(before.map((line) => [line.name, line]));
  const now = new Map(after.map((line) => [line.name, line]));
  return {
    added: after.filter((line) => !old.has(line.name)).map((line) => line.name),
    removed: before.filter((line) => !now.has(line.name)).map((line) => line.name),
    changed: after.filter((line) => old.has(line.name) && JSON.stringify(old.get(line.name)) !== JSON.stringify(line)).map((line) => line.name),
  };
}

function lineOf(node: unknown): FakeMonitorLine {
  const row = typeof node === "object" && node !== null && !Array.isArray(node) ? node as Record<string, unknown> : {};
  const text = (field: string) => (typeof row[field] === "string" ? row[field] as string : "");
  return { name: text("name"), address_variable: text("address_variable"), path: text("path"), expect: text("expect") };
}

export type MonitorStatusWord = "UP" | "DOWN" | "UNKNOWN";

export interface FakeAlertMonitorServer {
  fetch: ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<Response>>>;
  revisions: FakeRevision[];
  /** 도는 판(null 이면 감시 파일로 돈다 — GET /settings 의 revision null) */
  runningRevision: number | null;
  emergencyReason: string | null;
  addressVariables: string[];
  /** false 면 판 경로가 503 store_unavailable · latest_revision null(판 표를 쓸 수 없는 자리) */
  revisionsAvailable: boolean;
  /** probe 의 답(검사를 통과했을 때) */
  probeResult: { healthy: boolean; reason: string | null };
  /** null 이 아니면 probe 가 429(남은 초) */
  probeRetryAfterSeconds: number | null;
  /** GET /monitors 에서 DOWN 인 이름 */
  downNames: string[];
  /** DOWN 인 대상의 down_since(알림 서버가 주는 UTC ISO) */
  downSince: string;
  /** GET /settings 의 data 에 덮어 얹는 칸 */
  settingsExtra: Record<string, unknown>;
  /** "METHOD /경로" → 답(정상 처리 대신 — 인증 검사도 건너뛴다). */
  override: Record<string, RoutedFetchHandler>;
  requests: { method: string; path: string; url: URL; headers: Headers; body: unknown; init: RequestInit }[];
  calls: (method: string, path: string) => FakeAlertMonitorServer["requests"];
  /** 쓰기 호출(POST /settings/revisions · POST /settings/revisions/{id}/restore) */
  writes: () => FakeAlertMonitorServer["requests"];
  probes: () => FakeAlertMonitorServer["requests"];
  latestRevision: () => number;
  /** 다른 사람이 그사이 판을 쓴 것처럼 — 새 판을 덧붙이고 번호를 돌려준다(적용 전). */
  addRevision: (monitors: FakeMonitorLine[], createdBy?: string) => number;
}

export function createFakeAlertMonitorServer(): FakeAlertMonitorServer {
  const server: FakeAlertMonitorServer = {
    fetch: vi.fn(),
    revisions: defaultRevisions(),
    runningRevision: 3,
    emergencyReason: null,
    addressVariables: [...FAKE_ADDRESS_VARIABLES],
    revisionsAvailable: true,
    probeResult: { healthy: true, reason: null },
    probeRetryAfterSeconds: null,
    downNames: [],
    downSince: "2026-12-10T05:40:00Z",
    settingsExtra: {},
    override: {},
    requests: [],
    calls: (method, path) => server.requests.filter((request) => request.method === method && request.path === path),
    writes: () => server.requests.filter((request) => request.method === "POST"
      && (request.path === "/settings/revisions" || /^\/settings\/revisions\/[^/]+\/restore$/.test(request.path))),
    probes: () => server.calls("POST", "/settings/monitors/probe"),
    latestRevision: () => server.revisions.reduce((latest, revision) => Math.max(latest, revision.id), 0),
    addRevision: (monitors, createdBy = "admin·someone-else") => {
      const id = server.latestRevision() + 1;
      server.revisions.push({ id, created_at: "2026-12-10T03:00:00Z", created_by: createdBy, monitors: structuredClone(monitors), applied: false });
      return id;
    },
  };

  const revisionOf = (id: number) => server.revisions.find((revision) => revision.id === id);

  const addressErrors = (addressVariable: string, path: string, expect: string): FieldError[] => {
    const errors: FieldError[] = [];
    if (!server.addressVariables.includes(addressVariable)) errors.push({ index: null, field: "address_variable", code: "unknown_address_variable" });
    if (!PATH.test(path) || path.includes("..") || path.includes("//")) errors.push({ index: null, field: "path", code: "invalid_path" });
    if (!EXPECTATIONS.includes(expect)) errors.push({ index: null, field: "expect", code: "invalid_expect" });
    return errors;
  };

  const validate = (lines: FakeMonitorLine[]): FieldError[] => {
    if (lines.length === 0 || lines.length > MAX_MONITORS) return [{ index: null, field: "monitors", code: "invalid_count" }];
    const errors: FieldError[] = [];
    const seen = new Set<string>();
    lines.forEach((line, index) => {
      if (!NAME.test(line.name)) errors.push({ index, field: "name", code: "invalid_name" });
      else if (seen.has(line.name)) errors.push({ index, field: "name", code: "duplicate_name" });
      seen.add(line.name);
      for (const error of addressErrors(line.address_variable, line.path, line.expect)) errors.push({ ...error, index });
    });
    return errors;
  };

  const create = (requestedBy: string, base: number, lines: FakeMonitorLine[]): Response => {
    if (!server.revisionsAvailable) return failure(503, "store_unavailable");
    const latest = server.latestRevision();
    if (base !== latest) return failure(409, "stale_revision", { latest_revision: latest });
    const trimmed = requestedBy.trim();
    const errors: FieldError[] = [
      ...(trimmed.length === 0 || [...trimmed].length > 200 ? [{ index: null, field: "requested_by", code: "invalid_requested_by" }] : []),
      ...validate(lines),
    ];
    if (errors.length > 0) return validationFailed(errors);
    const current = latest > 0 ? revisionOf(latest) : undefined;
    if (current?.monitors && sameLines(current.monitors, lines)) return failure(422, "no_change");
    const id = latest + 1;
    server.revisions.push({ id, created_at: "2026-12-10T05:00:00Z", created_by: neutralizedRequester(trimmed), monitors: structuredClone(lines), applied: false });
    return jsonBody({ success: true, data: { revision: id } }, 201);
  };

  const objectBody = (body: unknown): Record<string, unknown> | null =>
    (typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null);

  const settingsRoute = (method: string, path: string, body: unknown): Response => {
    if (method === "GET" && path === "/settings") {
      const running = server.runningRevision === null ? undefined : revisionOf(server.runningRevision);
      const monitors = running?.monitors
        ? running.monitors.map((line) => ({ name: line.name, expect: line.expect, address: `\${${line.address_variable}}${line.path}` }))
        : alertSettingsData().monitors;
      const latest = server.latestRevision();
      return jsonBody({ success: true, data: {
        ...alertSettingsData({ monitors }),
        revision: server.runningRevision,
        latest_revision: server.revisionsAvailable && latest > 0 ? latest : null,
        emergency: server.emergencyReason !== null,
        emergency_reason: server.emergencyReason,
        address_variables: [...server.addressVariables].sort(),
        ...server.settingsExtra,
      } });
    }
    if (method === "POST" && path === "/settings/test-send") {
      return jsonBody({ success: true, data: { results: [{ channel: "discord", delivered: true, reason: null }], rate_limit: { interval_seconds: 30, scope: "all_slots" } } });
    }
    if (method === "GET" && path === "/settings/revisions") {
      if (!server.revisionsAvailable) return failure(503, "store_unavailable");
      const rows = [...server.revisions].sort((left, right) => right.id - left.id).slice(0, 51);
      return jsonBody({ success: true, data: { revisions: rows.slice(0, 50).map((row, index) => {
        const before = index + 1 < rows.length ? rows[index + 1].monitors : [];
        const summary = row.monitors === null || before === null ? null : differenceOf(before, row.monitors);
        return { id: row.id, created_at: row.created_at, created_by: row.created_by, monitor_count: row.monitors?.length ?? null,
          applied: row.applied, readable: row.monitors !== null, summary };
      }) } });
    }
    const one = /^\/settings\/revisions\/([^/]+)$/.exec(path);
    if (method === "GET" && one !== null) {
      if (!server.revisionsAvailable) return failure(503, "store_unavailable");
      const row = REVISION_NUMBER.test(one[1]) ? revisionOf(Number(one[1])) : undefined;
      if (row === undefined) return failure(404, "not_found");
      return jsonBody({ success: true, data: {
        id: row.id, created_at: row.created_at, created_by: row.created_by, applied: row.applied, readable: row.monitors !== null,
        monitors: row.monitors?.map((line) => ({ ...line, address: `\${${line.address_variable}}${line.path}` })) ?? null,
      } });
    }
    if (method === "POST" && path === "/settings/revisions") {
      const node = objectBody(body);
      if (node === null) return failure(422, "invalid_request", { detail: "body" });
      if (typeof node.requested_by !== "string") return failure(422, "invalid_request", { detail: "requested_by" });
      if (!Number.isInteger(node.base_revision)) return failure(422, "invalid_request", { detail: "base_revision" });
      if (!Array.isArray(node.monitors)) return failure(422, "invalid_request", { detail: "monitors" });
      return create(node.requested_by, node.base_revision as number, node.monitors.map(lineOf));
    }
    const restore = /^\/settings\/revisions\/([^/]+)\/restore$/.exec(path);
    if (method === "POST" && restore !== null) {
      const node = objectBody(body);
      if (node === null) return failure(422, "invalid_request", { detail: "body" });
      if (typeof node.requested_by !== "string") return failure(422, "invalid_request", { detail: "requested_by" });
      if (!Number.isInteger(node.base_revision)) return failure(422, "invalid_request", { detail: "base_revision" });
      if (!REVISION_NUMBER.test(restore[1])) return failure(404, "not_found");
      if (!server.revisionsAvailable) return failure(503, "store_unavailable");
      const row = revisionOf(Number(restore[1]));
      if (row === undefined) return failure(404, "not_found");
      if (row.monitors === null) {
        if (node.base_revision !== server.latestRevision()) return failure(409, "stale_revision", { latest_revision: server.latestRevision() });
        return validationFailed([{ index: null, field: "monitors", code: "unreadable_revision" }]);
      }
      return create(node.requested_by, node.base_revision as number, row.monitors);
    }
    if (method === "POST" && path === "/settings/monitors/probe") {
      const node = objectBody(body);
      if (node === null) return failure(422, "invalid_request", { detail: "body" });
      for (const field of ["address_variable", "path", "expect"]) {
        if (typeof node[field] !== "string") return failure(422, "invalid_request", { detail: field });
      }
      const errors = addressErrors(node.address_variable as string, node.path as string, node.expect as string);
      if (errors.length > 0) return validationFailed(errors);
      if (server.probeRetryAfterSeconds !== null) {
        return new Response(JSON.stringify({
          success: false, error: { code: "too_soon", retry_after_seconds: server.probeRetryAfterSeconds },
          data: { rate_limit: { interval_seconds: 5, scope: "this_slot" } },
        }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(server.probeRetryAfterSeconds) } });
      }
      return jsonBody({ success: true, data: { healthy: server.probeResult.healthy, reason: server.probeResult.reason } });
    }
    return failure(404, "not_found");
  };

  server.fetch.mockImplementation(async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? {});
    let body: unknown = null;
    if (typeof init.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    server.requests.push({ method, path: url.pathname, url, headers, body, init });
    const override = server.override[`${method} ${url.pathname}`];
    if (override !== undefined) return override(url, init);
    if (method === "POST" && url.pathname === "/events") return jsonBody({ success: true, data: { sent: true, key: "admin:login_locked" } }, 202);
    if (method === "GET" && url.pathname === "/monitors") {
      if (headers.get("x-alert-secret") !== FAKE_ALERT_SECRET) return failure(401, "unauthorized");
      const running = server.runningRevision === null ? undefined : revisionOf(server.runningRevision);
      const names = (running?.monitors ?? []).map((line) => line.name);
      return jsonBody({ success: true, data: {
        monitors: names.map((name) => (server.downNames.includes(name)
          ? { name, status: "DOWN", down_since: server.downSince, reason: "status 503" }
          : { name, status: "UP", down_since: "", reason: "" })),
        last_round_at: "2026-12-10T04:30:00Z", undelivered: 0,
      } });
    }
    if (url.pathname === "/settings" || url.pathname.startsWith("/settings/")) {
      if (headers.get(ALERT_SETTINGS_HEADER) !== FAKE_ALERT_SETTINGS_SECRET) return failure(401, "unauthorized");
      return settingsRoute(method, url.pathname, body);
    }
    return failure(404, "not_found");
  });
  return server;
}
