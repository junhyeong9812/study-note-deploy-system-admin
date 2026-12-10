/** 감시 대상의 편집 · 되돌리기의 서버 쪽 진입(명세 ⑦ A3) — POST /api/alert-settings/monitors/{add,edit,remove} · /api/alert-settings/revisions/restore.
 * 폼은 스크립트 없이 보낸다(urlencoded · 4KB · 칸마다 하나 · 아는 칸만).
 * 차례(앞 단계가 거절하면 뒤 단계가 없다 — 배포된 서버에서는 세션이 없으면 middleware 가 이보다 먼저 401):
 *   출처(isAllowedOrigin — 403 JSON origin_rejected) → 세션(requireApiSession — 401 JSON)
 *   → 계정 이름(requested_by = requestedByFor(ADMIN_USER) — null 이면 422 HTML)
 *   → 설정(ALERT_URL · ALERT_SETTINGS_SECRET — 요청을 만들 수 없으면 503 HTML. ALERT_SECRET 으로 대신하지 않는다)
 *   → 입력(본문의 꼴 400 · 칸의 꼴 422 — 알림 서버의 검사를 대신하지 않고 뻔한 것만).
 * 두 걸음(확인 값 칸이 없으면 첫 걸음):
 *   ① 첫 걸음 — GET /settings(고를 수 있는 주소 설정 · 저장된 최신 판) → 최신 판의 목록(GET /settings/revisions/{최신})에 한 가지 변경을 얹어 본다
 *     → 더하기 · 고치기는 probe 로 그 주소를 한 번 불러 본 결과, 빼기는 GET /monitors(ALERT_SECRET — 읽기만)로 지금 장애인가, 되돌리기는 그 판과 지금의 차이
 *     → 확인 화면(200) + 확인 값(am1 — 계정 · 동작 · 내용 · 그때의 최신 판 번호 · 5분). 빼기 · 되돌리기는 비밀번호 칸(이 걸음에서는 비밀번호를 보지 않는다).
 *   ② 둘째 걸음 — 확인 값(틀림 400 · 낡음 410 — 비밀번호보다 먼저: 잠금 횟수를 쓰지 않게) → 빼기 · 되돌리기는 비밀번호(로그인과 같은 흐름 — 틀리면 잠금 횟수에 든다)
 *     → 더하기 · 고치기 · 빼기는 확인 화면이 본 판(base_revision)의 목록을 다시 읽어 한 가지 변경만 얹은 목록 전체를 POST /settings/revisions 한 번,
 *       되돌리기는 POST /settings/revisions/{id}/restore 한 번(목록을 스스로 만들지 않는다). probe 는 다시 부르지 않는다. 그사이 다른 판이 생겼으면 알림 서버가 409.
 * 응답(HTML · no-store · 스크립트 없음 · 모든 갈래에 "알림 설정으로 돌아가기"): 확인 화면 200 · 저장됨 200 · 그사이 바뀜 409 · 검사 실패 422 · 바뀐 것 없음 422 ·
 *   확인 값 틀림 400 · 낡음 410 · 비밀번호 틀림 401 · 잠김 423 · 설정 없음 503 · 비밀값 다름 502 · 닿지 않음 502 · 모름 504("저장됐을 수도 있다") · 판 기능을 쓸 수 없음 503.
 * 로그: 한 요청에 한 줄 `alert-monitor:<결과> account=<계정> action=<동작> target=<이름|-> revision=<새 판|->`(고치기로 이름이 바뀌면 뒤에 ` name=<새 이름>` · 되돌리기는 ` source=<판>`) —
 *   비밀값 · 알림 서버의 주소 · 비밀번호 · 확인 값 · 알림 서버의 원문은 싣지 않는다. 그 요청의 추적 ID 범위에서 돈다(로그 줄 · 알림 서버 호출의 X-Request-Id). */
import "server-only";
import {
  ALERT_SETTINGS_PATH, ALERT_SETTINGS_SECRET_HEADER, canBuildRequest, createAlertSettingsClient,
  type AlertFieldError, type AlertMonitorLine, type AlertProbeResult, type AlertRevisionWriteResult, type AlertSettingsClient,
} from "@/features/alert-settings/lib/alert-settings-client";
import {
  issueAlertMonitorConfirmation, verifyAlertMonitorConfirmation, type AlertMonitorAction,
} from "@/features/alert-settings/lib/alert-monitor-confirmation";
import { resultPage } from "@/features/alert-settings/server/alert-test-send";
import { clientIpOrUnknown } from "@/features/auth/lib/client-ip";
import { isAllowedOrigin } from "@/features/auth/lib/origin";
import { loginService } from "@/features/auth/server/login-service";
import { requireApiSession } from "@/features/auth/server/require-session";
import { requestedByFor } from "@/features/deploy-redeploy/lib/redeploy-requester";
import { escapeHtml, readBoundedBody } from "@/features/deploy-redeploy/server/redeploy-accept";
import { formatKoreanTime } from "@/features/deploys/lib/deploy-format";
import { parseMonitors } from "@/features/status/lib/status-overview";
import { readServerConfig, sessionSigningKey, type ServerConfig } from "@/shared/config/server-config";
import { log } from "@/shared/lib/logger";
import { inRequestScope } from "@/shared/lib/request-id";
import { currentRequestId } from "@/shared/lib/request-scope";
import { errorResponse } from "@/shared/lib/responses";
import { getUpstream, isHttpBaseUrl, upstreamUrl } from "@/shared/lib/upstream-fetch";
import type { UpstreamFailure } from "@/shared/lib/upstream-result";

/** 본문(application/x-www-form-urlencoded) 상한. */
export const ALERT_MONITOR_BODY_MAX_BYTES = 4_096;
const FORM_MEDIA_TYPE = "application/x-www-form-urlencoded";

const ACTION_PATHS: Record<AlertMonitorAction, string> = {
  add: "/api/alert-settings/monitors/add",
  edit: "/api/alert-settings/monitors/edit",
  remove: "/api/alert-settings/monitors/remove",
  restore: "/api/alert-settings/revisions/restore",
};
/** 첫 걸음의 칸(화면의 폼이 보내는 것 — 이 차례로 확인 값의 내용 · 숨은 칸이 된다). */
const FIRST_FIELDS: Record<AlertMonitorAction, readonly string[]> = {
  add: ["name", "address_variable", "path", "expect"],
  edit: ["target", "name", "address_variable", "path", "expect"],
  remove: ["target"],
  restore: ["revision"],
};
const NEEDS_PASSWORD: Record<AlertMonitorAction, boolean> = { add: false, edit: false, remove: true, restore: true };
const ACTION_WORDS: Record<AlertMonitorAction, string> = { add: "더하기", edit: "고치기", remove: "빼기", restore: "되돌리기" };

// 알림 서버의 검사(A1 의 계약)와 같은 꼴 — 뻔한 것만 어드민이 먼저 거절한다(주소 설정이 서버에 있는가 · 풀어 쓴 주소가 읽히는가는 알림 서버가 본다)
const NAME_PATTERN = /^[a-z0-9-]{1,40}$/;
const PATH_PATTERN = /^\/[A-Za-z0-9._~/-]{0,200}$/;
const ADDRESS_VARIABLE_PATTERN = /^MONITOR_[A-Z0-9_]+_URL$/;
const REVISION_PATTERN = /^[1-9][0-9]{0,9}$/;
const EXPECTATIONS: readonly string[] = ["status", "components"];

/** 칸의 이름 → 사람의 말. 모르는 칸은 받은 글 그대로(무력화). */
const FIELD_LABELS: Record<string, string> = {
  name: "이름", address_variable: "주소 설정", path: "경로", expect: "정상의 기준", monitors: "목록", requested_by: "보낸 사람",
};
/** 검사 실패의 code → 사람의 말(알림 서버의 errors[] 와 어드민의 앞선 검사가 함께 쓴다). 모르는 code 는 받은 글 그대로(무력화). */
const ERROR_MESSAGES: Record<string, string> = {
  invalid_name: "이름은 영문 소문자 · 숫자 · - 로 1~40자입니다",
  duplicate_name: "같은 이름의 감시 대상이 이미 있습니다",
  invalid_address_variable: "고를 수 있는 주소 설정(MONITOR_*_URL)이 아닙니다",
  unknown_address_variable: "알림 서버에 없는 주소 설정입니다",
  invalid_path: "경로의 꼴이 맞지 않습니다 — / 로 시작하고 영문 · 숫자 · . _ ~ / - 만 200자까지(.. · // · 질의 · ${…} 없이)",
  invalid_expect: "정상의 기준이 맞지 않습니다(status · components)",
  invalid_count: "감시 대상은 1 ~ 40개여야 합니다",
  unreadable_revision: "읽을 수 없는 판으로는 되돌릴 수 없습니다",
  invalid_requested_by: "보낸 사람의 이름이 맞지 않습니다",
};

interface LogSubject {
  account: string;
  action: AlertMonitorAction;
  target: string | null;
  revision: number | null;
  /** 고치기의 새 이름(대상과 다를 때만) */
  newName: string | null;
  /** 되돌리기의 판 */
  source: number | null;
}

function logOutcome(subject: LogSubject, outcome: string, level: "info" | "warning" = "warning") {
  const newName = subject.newName === null ? "" : ` name=${subject.newName}`;
  const source = subject.source === null ? "" : ` source=${subject.source}`;
  void log(currentRequestId(),
    `alert-monitor:${outcome} account=${subject.account} action=${subject.action} target=${subject.target ?? "-"} revision=${subject.revision ?? "-"}${newName}${source}`, level);
}

/** 폼의 칸 — 첫 걸음의 칸(values) · 둘째 걸음이면 확인 화면이 본 판 번호와 확인 값 · 비밀번호(없으면 ""). */
interface ChangeForm {
  values: Record<string, string>;
  baseRevision: number | null;
  confirmation: string | null;
  password: string;
}

/** 매체 종류가 정확히 urlencoded(뒤의 ; 매개변수는 허용 · 접두 일치는 거절)이고 4KB · UTF-8 안이면 그 칸, 아니면 null. */
async function readFormFields(request: Request): Promise<URLSearchParams | null> {
  if ((request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== FORM_MEDIA_TYPE) {
    request.body?.cancel().catch(() => undefined);
    return null;
  }
  const bytes = await readBoundedBody(request, ALERT_MONITOR_BODY_MAX_BYTES);
  if (bytes === null) return null;
  try {
    return new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

/** 칸마다 하나 · 아는 칸만 · 첫 걸음의 칸은 모두 · 확인 값과 판 번호는 함께(둘 다 있거나 둘 다 없거나). 대상 · 판 번호는 꼴까지(우리 화면의 폼이 아니면 400). */
function parseChangeForm(action: AlertMonitorAction, fields: URLSearchParams): ChangeForm | null {
  const names = [...fields.keys()];
  if (new Set(names).size !== names.length) return null;
  const allowed = [...FIRST_FIELDS[action], "base_revision", "confirmation", "password"];
  if (names.some((name) => !allowed.includes(name))) return null;
  if (FIRST_FIELDS[action].some((name) => !fields.has(name))) return null;
  if (fields.has("base_revision") !== fields.has("confirmation")) return null;
  const values = Object.fromEntries(FIRST_FIELDS[action].map((name) => [name, fields.get(name) ?? ""]));
  if ("target" in values && !NAME_PATTERN.test(values.target)) return null;
  if ("revision" in values && !REVISION_PATTERN.test(values.revision)) return null;
  const base = fields.get("base_revision");
  if (base !== null && !REVISION_PATTERN.test(base)) return null;
  return { values, baseRevision: base === null ? null : Number(base), confirmation: fields.get("confirmation"), password: fields.get("password") ?? "" };
}

/** 더하기 · 고치기의 새 줄. */
function lineOf(values: Record<string, string>): AlertMonitorLine {
  return { name: values.name, address_variable: values.address_variable, path: values.path, expect: values.expect };
}

/** 어드민이 먼저 거절하는 뻔한 것(더하기 · 고치기) — 틀린 것 전부. */
function inputErrors(line: AlertMonitorLine): AlertFieldError[] {
  const errors: AlertFieldError[] = [];
  if (!NAME_PATTERN.test(line.name)) errors.push({ index: null, field: "name", code: "invalid_name" });
  if (!ADDRESS_VARIABLE_PATTERN.test(line.address_variable)) errors.push({ index: null, field: "address_variable", code: "invalid_address_variable" });
  if (!PATH_PATTERN.test(line.path) || line.path.includes("..") || line.path.includes("//")) errors.push({ index: null, field: "path", code: "invalid_path" });
  if (!EXPECTATIONS.includes(line.expect)) errors.push({ index: null, field: "expect", code: "invalid_expect" });
  return errors;
}

function sameLine(left: AlertMonitorLine, right: AlertMonitorLine): boolean {
  return left.name === right.name && left.address_variable === right.address_variable && left.path === right.path && left.expect === right.expect;
}

/** 알림 서버의 "같은 목록" 견주기와 같다 — 줄의 모음(차례 무시). */
function sameLines(left: AlertMonitorLine[], right: AlertMonitorLine[]): boolean {
  return left.length === right.length && left.every((line) => right.some((other) => sameLine(line, other)))
    && right.every((line) => left.some((other) => sameLine(line, other)));
}

type ChangeOutcome =
  | { kind: "changed"; lines: AlertMonitorLine[]; before: AlertMonitorLine | null; after: AlertMonitorLine | null }
  | { kind: "stale" }
  | { kind: "no_change" }
  | { kind: "rejected"; errors: AlertFieldError[] };

/** 목록에 한 가지 변경만 얹는다(한 번에 한 대상) — 더하기는 끝에, 고치기는 그 자리(차례 그대로), 빼기는 그 줄만. 대상이 목록에 없으면 stale. */
function applyChange(action: Exclude<AlertMonitorAction, "restore">, values: Record<string, string>, lines: AlertMonitorLine[]): ChangeOutcome {
  if (action === "add") {
    const line = lineOf(values);
    if (lines.some((each) => each.name === line.name)) return { kind: "rejected", errors: [{ index: null, field: "name", code: "duplicate_name" }] };
    return { kind: "changed", lines: [...lines, line], before: null, after: line };
  }
  const index = lines.findIndex((each) => each.name === values.target);
  if (index < 0) return { kind: "stale" };
  if (action === "remove") {
    if (lines.length === 1) return { kind: "rejected", errors: [{ index: null, field: "monitors", code: "invalid_count" }] };
    return { kind: "changed", lines: lines.filter((_line, each) => each !== index), before: lines[index], after: null };
  }
  const line = lineOf(values);
  if (sameLine(line, lines[index])) return { kind: "no_change" };
  if (line.name !== values.target && lines.some((each) => each.name === line.name)) {
    return { kind: "rejected", errors: [{ index: null, field: "name", code: "duplicate_name" }] };
  }
  return { kind: "changed", lines: lines.map((each, at) => (at === index ? line : each)), before: lines[index], after: line };
}

// ---- 화면 조각(받은 글은 모두 escapeHtml) ----

function maskedAddress(line: AlertMonitorLine): string {
  return `\${${line.address_variable}}${line.path}`;
}

function linesTableHtml(rows: [string | null, AlertMonitorLine][]): string {
  const withTitle = rows.some(([title]) => title !== null);
  const body = rows.map(([title, line]) => `<tr>${withTitle ? `<th scope="row">${escapeHtml(title ?? "")}</th>` : ""}`
    + `<td>${escapeHtml(line.name)}</td><td>${escapeHtml(maskedAddress(line))}</td><td>${escapeHtml(line.expect)}</td></tr>`).join("");
  return `<table><thead><tr>${withTitle ? "<th scope=\"col\"></th>" : ""}<th scope="col">이름</th><th scope="col">주소(가린 꼴)</th>`
    + `<th scope="col">정상의 기준</th></tr></thead><tbody>${body}</tbody></table>`;
}

function errorsHtml(errors: AlertFieldError[], lines: AlertMonitorLine[] | null): string {
  if (errors.length === 0) return "<p>알림 서버가 까닭을 주지 않았습니다.</p>";
  const items = errors.map((error) => {
    const where = error.index !== null && lines !== null && error.index < lines.length ? `${lines[error.index].name} — ` : "";
    const label = FIELD_LABELS[error.field] ?? error.field;
    const message = ERROR_MESSAGES[error.code] ?? `알림 서버의 검사 코드 ${error.code}`;
    return `<li>${escapeHtml(`${where}${label}: ${message}`)}</li>`;
  });
  return `<ul>${items.join("")}</ul>`;
}

/** 확인 화면의 폼 — 숨은 칸(첫 걸음의 칸 · 판 번호 · 확인 값) + 빼기 · 되돌리기는 비밀번호 칸. */
function confirmationFormHtml(action: AlertMonitorAction, values: Record<string, string>, baseRevision: number, confirmation: string): string {
  const hidden = (name: string, value: string) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
  const password = NEEDS_PASSWORD[action]
    ? "<p><label for=\"alert-monitor-password\">비밀번호(로그인 비밀번호)</label> "
      + "<input id=\"alert-monitor-password\" type=\"password\" name=\"password\" autocomplete=\"current-password\" required></p>"
    : "";
  const button = NEEDS_PASSWORD[action] ? `비밀번호를 확인하고 ${ACTION_WORDS[action]}` : "저장";
  return `<form method="post" action="${escapeHtml(ACTION_PATHS[action])}">`
    + FIRST_FIELDS[action].map((name) => hidden(name, values[name])).join("")
    + hidden("base_revision", String(baseRevision)) + hidden("confirmation", confirmation)
    + `${password}<p><button type="submit">${escapeHtml(button)}</button></p></form>`;
}

/** 한 번 불러 본 결과 — 어느 쪽이어도 저장할 수 있다. 너무 잦거나 불러 보지 못했으면 "불러 본 결과"라고 하지 않는다. */
function probeHtml(result: Extract<AlertProbeResult, { kind: "probed" | "too_soon" | "failed" }>): string {
  switch (result.kind) {
    case "probed":
      return result.healthy
        ? "<p>불러 본 결과: <strong>정상</strong>.</p>"
        : `<p>불러 본 결과: <strong>정상이 아님</strong> — 사유: ${escapeHtml(result.reason ?? "알 수 없음")}.</p>`
          + "<p>그래도 저장할 수 있습니다(지금 죽어 있는 대상을 등록할 수도 있습니다 — 저장하면 다음 감시 바퀴부터 장애로 셉니다).</p>";
    case "too_soon":
      return `<p>너무 잦아 불러 보지 못했습니다(알림 서버는 5초에 한 번만 불러 봅니다${result.retryAfterSeconds === null ? "" : ` — ${result.retryAfterSeconds}초 뒤`}). `
        + "그래도 저장할 수 있습니다.</p>";
    case "failed":
      return "<p>불러 보지 못했습니다(알림 서버의 답을 받지 못했습니다). 그래도 저장할 수 있습니다.</p>";
  }
}

// ---- 갈래 화면 ----

interface Context {
  config: ServerConfig;
  action: AlertMonitorAction;
  subject: LogSubject;
  client: AlertSettingsClient;
  requestedBy: string;
}

function notConfiguredPage(): Response {
  return resultPage(503, "알림 서버 설정이 없습니다",
    "어드민 서버의 알림 서버 설정용 비밀값(ALERT_SETTINGS_SECRET)이 없거나 쓸 수 없는 글자이거나, ALERT_URL 을 쓸 수 없어 바꾸지 않았습니다.");
}

function storeUnavailablePage(context: Context): Response {
  logOutcome(context.subject, "store_unavailable");
  return resultPage(503, "판 기능을 쓸 수 없습니다",
    "알림 서버에 저장된 판이 없거나 판 저장소를 쓸 수 없습니다(판 기능 전의 알림 서버일 수도 있습니다). 아무것도 쓰지 않았습니다 — 감시는 그대로 돕니다.");
}

function stalePage(context: Context, detail: string): Response {
  logOutcome(context.subject, "stale");
  return resultPage(409, "그사이 바뀌었습니다", `${detail} 아무것도 쓰지 않았습니다 — 알림 설정을 다시 보고 처음부터 하세요.`, "", "알림 설정으로 돌아가 다시 보기");
}

function noChangePage(context: Context): Response {
  logOutcome(context.subject, "no_change");
  return resultPage(422, "바뀐 것이 없습니다", "지금 저장된 최신 판과 같은 목록이라 새 판을 만들지 않았습니다.");
}

function rejectedPage(context: Context, errors: AlertFieldError[], lines: AlertMonitorLine[] | null, outcome = "rejected"): Response {
  logOutcome(context.subject, outcome);
  return resultPage(422, "검사를 통과하지 못했습니다", "아래 칸이 맞지 않아 아무것도 쓰지 않았습니다.", errorsHtml(errors, lines));
}

/** 읽기(GET)의 실패 → 결과 화면. 판 경로의 503 은 판 기능을 쓸 수 없음. 아무것도 쓰지 않았다. */
function readFailurePage(context: Context, failure: UpstreamFailure, revisionPath: boolean): Response {
  if (revisionPath && failure.reason === "unavailable") return storeUnavailablePage(context);
  if (failure.reason === "unauthorized") {
    logOutcome(context.subject, "unauthorized");
    return resultPage(502, "알림 서버가 설정 비밀값을 받지 않았습니다", "두 서버의 ALERT_SETTINGS_SECRET 이 같은지 확인하세요. 아무것도 쓰지 않았습니다.");
  }
  if (failure.reason === "unreachable" || failure.reason === "timeout") {
    logOutcome(context.subject, "unreachable");
    return resultPage(502, "알림 서버에 닿지 않았습니다", `알림 서버의 답을 받지 못했습니다(${failure.message}). 아무것도 쓰지 않았습니다.`);
  }
  logOutcome(context.subject, `read_failed upstream=${failure.reason}${failure.status !== undefined ? ` status=${failure.status}` : ""}`);
  return resultPage(502, "알림 서버의 답을 읽지 못했습니다", `${failure.message}${failure.status !== undefined ? ` (HTTP ${failure.status})` : ""}. 아무것도 쓰지 않았습니다.`);
}

/** 새 판 · 되돌리기의 답 → 로그 한 줄 + 결과 화면. */
function responseForWrite(context: Context, result: AlertRevisionWriteResult, lines: AlertMonitorLine[] | null): Response {
  switch (result.kind) {
    case "created":
      context.subject.revision = result.revision;
      logOutcome(context.subject, "saved", "info");
      return resultPage(200, `저장했습니다 — 판 ${result.revision}`, `판 ${result.revision} 은 다음 감시 바퀴(30초 안)에 적용됩니다. 적용되면 설정 변경 알림이 한 건 나갑니다.`);
    case "stale":
      return stalePage(context, `확인한 뒤 다른 판이 저장되었습니다${result.latestRevision === null ? "" : `(지금 최신 판 ${result.latestRevision})`}.`);
    case "rejected":
      return rejectedPage(context, result.errors, lines);
    case "no_change":
      return noChangePage(context);
    case "not_found":
      logOutcome(context.subject, "not_found");
      return resultPage(404, "그 판이 없습니다", "되돌리려던 판을 알림 서버에서 찾지 못했습니다. 아무것도 쓰지 않았습니다.");
    case "store_unavailable":
      return storeUnavailablePage(context);
    case "not_configured":
      logOutcome(context.subject, "not_configured");
      return notConfiguredPage();
    case "unauthorized":
      return readFailurePage(context, { ok: false, reason: "unauthorized", message: "" }, false);
    case "unreachable":
      logOutcome(context.subject, "unreachable");
      return resultPage(502, "알림 서버에 닿지 않았습니다", "알림 서버에 연결하지 못했습니다(요청이 나가지 않았습니다). 아무것도 쓰지 않았습니다.");
    case "unknown":
      logOutcome(context.subject, `unknown${result.status !== undefined ? ` status=${result.status}` : ""}`);
      return resultPage(504, "저장됐을 수도 있습니다 — 판의 기록을 확인하세요",
        `알림 서버의 답을 받지 못했거나(5초 기한 · 연결이 끊김) 알림 서버가 오류로 답했습니다${result.status !== undefined ? ` (HTTP ${result.status})` : ""}. `
        + "같은 요청을 다시 보내지 않았습니다 — 알림 설정의 판의 기록에서 새 판이 생겼는지 확인하세요.");
    case "unexpected":
      logOutcome(context.subject, `unexpected status=${result.status}`);
      return resultPage(502, "바꾸지 못했습니다", `알림 서버가 예상하지 못한 응답을 했습니다 (HTTP ${result.status}). 알림 서버의 판과 어드민의 판이 맞는지 확인하세요.`);
  }
}

// ---- 첫 걸음 ----

function confirmationOf(context: Context, values: Record<string, string>, baseRevision: number): string {
  return issueAlertMonitorConfirmation(sessionSigningKey(), {
    account: context.config.adminUser, issuedAt: Date.now(), action: context.action, subject: subjectOf(context.action, values), baseRevision,
  });
}

/** 확인 값의 내용 — 첫 걸음의 칸을 차례로 이은 글. */
function subjectOf(action: AlertMonitorAction, values: Record<string, string>): string {
  return FIRST_FIELDS[action].map((name) => values[name]).join("\n");
}

/** 도는 판의 대상마다 지금 장애인가(이름 → 장애면 시작 시각 · 아니면 null) — 알림 서버의 GET /monitors(ALERT_SECRET 길 · 읽기만) 한 번.
 * 읽지 못하면 null(빼기 · 되돌리기를 막지 않는다). 도는 판에 없는 이름(저장됐지만 적용 전)은 맵에 없다. */
async function monitorStatuses(config: ServerConfig): Promise<Map<string, { down: boolean; since: string | null }> | null> {
  if (config.alertSecret.length === 0) return null;
  const response = await getUpstream(upstreamUrl(config.alertUrl, "/monitors"), {
    fetch: (input, init) => fetch(input, init), headers: { "X-Alert-Secret": config.alertSecret },
  });
  if (!response.ok || response.status !== 200) return null;
  const view = parseMonitors(response);
  if (view === null) return null;
  return new Map(view.monitors.map((monitor) => [monitor.name, { down: monitor.status === "DOWN", since: monitor.downSince }]));
}

const STATUS_UNREADABLE_HTML = "<p>지금 상태를 읽지 못했습니다(장애 중인지 확인하지 못했습니다).</p>";

/** 빠지는 대상이 지금 장애면 한 줄 — 이름과 시작 시각(한국 시각 · 꼴이 틀리면 받은 글 그대로)이 같은 줄. */
function closingHtml(name: string, since: string | null): string {
  const from = since === null ? "" : ` · ${formatKoreanTime(since)} 부터`;
  return `<p><strong>진행 중인 장애가 감시에서 뺌으로 닫힙니다</strong> — ${escapeHtml(`${name}${from}`)} (설정 변경 알림에 함께 적힙니다).</p>`;
}

async function firstStep(context: Context, values: Record<string, string>): Promise<Response> {
  const { action, client } = context;
  // 더하기 · 고치기 — 뻔한 것은 알림 서버를 부르기 전에
  if (action === "add" || action === "edit") {
    const errors = inputErrors(lineOf(values));
    if (errors.length > 0) return rejectedPage(context, errors, null, "invalid_input");
  }
  const settings = await client.readMonitorSettings();
  if (!settings.ok) return readFailurePage(context, settings, false);
  const { latestRevision, addressVariables } = settings.value.revisionState;
  if (latestRevision === null) return storeUnavailablePage(context);
  if ((action === "add" || action === "edit") && (addressVariables === null || !addressVariables.includes(values.address_variable))) {
    return rejectedPage(context, [{ index: null, field: "address_variable", code: "unknown_address_variable" }], null, "invalid_input");
  }

  if (action === "restore") return restoreFirstStep(context, values, latestRevision);

  const latest = await client.readRevision(latestRevision);
  if (!latest.ok) return readFailurePage(context, latest, true);
  if (latest.value === null) return stalePage(context, `저장된 최신 판(판 ${latestRevision})을 찾지 못했습니다.`);
  if (latest.value.monitors === null) {
    logOutcome(context.subject, "latest_unreadable");
    return resultPage(422, "최신 판을 읽을 수 없습니다", `저장된 최신 판(판 ${latestRevision})의 목록이 깨져 있어 한 대상만 바꿀 수 없습니다. 읽을 수 있는 앞 판으로 되돌린 뒤 다시 하세요.`);
  }
  const change = applyChange(action, values, latest.value.monitors);
  if (change.kind === "stale") return stalePage(context, `${ACTION_WORDS[action]}려던 대상이 저장된 최신 판(판 ${latestRevision})에 없습니다.`);
  if (change.kind === "no_change") return noChangePage(context);
  if (change.kind === "rejected") return rejectedPage(context, change.errors, null);

  const form = confirmationFormHtml(action, values, latestRevision, confirmationOf(context, values, latestRevision));
  if (action === "remove") {
    const removed = change.before!;
    const statuses = await monitorStatuses(context.config);
    const status = statuses?.get(removed.name);
    const statusHtml = statuses === null ? STATUS_UNREADABLE_HTML
      : status === undefined ? "<p>아직 적용 전이라 상태가 없습니다(도는 판에 없는 대상입니다).</p>"
        : status.down ? closingHtml(removed.name, status.since) : "";
    logOutcome(context.subject, "confirmation_required", "info");
    return resultPage(200, "감시 대상을 뺍니다 — 비밀번호를 다시 확인합니다",
      `판 ${latestRevision} 의 목록에서 아래 대상을 뺀 새 판을 만듭니다. 로그인 비밀번호를 넣으면 저장합니다(5분 안에).`,
      linesTableHtml([[null, removed]]) + statusHtml + form);
  }
  const probe = await client.probe(change.after!);
  if (probe.kind === "rejected") return rejectedPage(context, probe.errors, null);
  if (probe.kind === "unauthorized") return readFailurePage(context, { ok: false, reason: "unauthorized", message: "" }, false);
  if (probe.kind === "not_configured") {
    logOutcome(context.subject, "not_configured");
    return notConfiguredPage();
  }
  const table = action === "add" ? linesTableHtml([[null, change.after!]]) : linesTableHtml([["지금", change.before!], ["바뀐 뒤", change.after!]]);
  logOutcome(context.subject, "confirmation_required", "info");
  return resultPage(200, action === "add" ? "감시 대상을 더합니다 — 확인" : "감시 대상을 고칩니다 — 확인",
    `판 ${latestRevision} 의 목록에 아래 변경만 얹은 새 판을 만듭니다. 저장하면 다음 감시 바퀴(30초 안)에 적용됩니다(5분 안에 저장하세요).`,
    table + probeHtml(probe) + form);
}

async function restoreFirstStep(context: Context, values: Record<string, string>, latestRevision: number): Promise<Response> {
  const { client } = context;
  const id = Number(values.revision);
  const target = await client.readRevision(id);
  if (!target.ok) return readFailurePage(context, target, true);
  if (target.value === null) {
    logOutcome(context.subject, "not_found");
    return resultPage(404, "그 판이 없습니다", `판 ${id} 을 알림 서버에서 찾지 못했습니다. 아무것도 쓰지 않았습니다.`);
  }
  if (target.value.monitors === null) return rejectedPage(context, [{ index: null, field: "monitors", code: "unreadable_revision" }], null);
  const targetLines = target.value.monitors;
  const latest = await client.readRevision(latestRevision);
  if (!latest.ok) return readFailurePage(context, latest, true);
  const currentLines = latest.value?.monitors ?? null;
  if (currentLines !== null && sameLines(currentLines, targetLines)) return noChangePage(context);

  let differenceHtml = `<p>저장된 최신 판(판 ${latestRevision})을 읽을 수 없어 차이를 보일 수 없습니다.</p>`;
  let statusHtml = "";
  if (currentLines !== null) {
    const names = (lines: AlertMonitorLine[]) => new Set(lines.map((line) => line.name));
    const added = targetLines.filter((line) => !names(currentLines).has(line.name)).map((line) => line.name);
    const removed = currentLines.filter((line) => !names(targetLines).has(line.name)).map((line) => line.name);
    const changed = targetLines.filter((line) => currentLines.some((other) => other.name === line.name && !sameLine(other, line))).map((line) => line.name);
    const item = (title: string, list: string[]) => `<li>${escapeHtml(`${title}: ${list.length === 0 ? "없음" : list.join(", ")}`)}</li>`;
    differenceHtml = `<p>저장된 최신(판 ${latestRevision})과의 차이:</p><ul>${item("더함", added)}${item("뺌", removed)}${item("고침", changed)}</ul>`;
    // 빠지는 대상 가운데 지금 장애인 것마다 한 줄(빼기와 같은 문구)
    if (removed.length > 0) {
      const statuses = await monitorStatuses(context.config);
      statusHtml = statuses === null ? STATUS_UNREADABLE_HTML : removed.flatMap((name) => {
        const status = statuses.get(name);
        return status?.down ? [closingHtml(name, status.since)] : [];
      }).join("");
    }
  }
  logOutcome(context.subject, "confirmation_required", "info");
  return resultPage(200, `판 ${id} 로 되돌립니다 — 비밀번호를 다시 확인합니다`,
    `판 ${id} 의 목록으로 새 판을 만듭니다(판은 지우지 않습니다). 로그인 비밀번호를 넣으면 저장합니다(5분 안에).`,
    differenceHtml + statusHtml + `<p>되돌린 뒤의 목록(판 ${id}):</p>` + linesTableHtml(targetLines.map((line): [null, AlertMonitorLine] => [null, line]))
      + confirmationFormHtml(context.action, values, latestRevision, confirmationOf(context, values, latestRevision)));
}

// ---- 둘째 걸음 ----

async function secondStep(request: Request, context: Context, form: ChangeForm & { baseRevision: number; confirmation: string }): Promise<Response> {
  const { action, config, client, subject } = context;
  // 확인 값 — 틀리면 비밀번호를 보지 않는다(잠금 횟수가 늘지 않는다)
  const check = verifyAlertMonitorConfirmation(form.confirmation, sessionSigningKey(), {
    account: config.adminUser, action, subject: subjectOf(action, form.values), baseRevision: form.baseRevision,
  }, Date.now());
  if (!check.ok) {
    logOutcome(subject, `confirmation_${check.reason}`);
    if (check.reason === "expired") return resultPage(410, "확인한 지 5분이 지났습니다 — 다시 확인하세요", "아무것도 쓰지 않았습니다. 알림 설정에서 처음부터 다시 하세요.");
    return resultPage(400, "확인 값이 맞지 않습니다", "확인 화면에서 본 내용 · 판과 보낸 것이 다릅니다. 아무것도 쓰지 않았습니다 — 알림 설정에서 처음부터 다시 하세요.");
  }
  // 빼기 · 되돌리기 — 비밀번호(로그인 흐름 그대로: 잠금 판정 · 시도 기록 · 임시 제한). 흐름이 만든 세션 토큰은 쓰지 않는다(쿠키를 놓지 않는다).
  if (NEEDS_PASSWORD[action]) {
    const sameForm = confirmationFormHtml(action, form.values, form.baseRevision, form.confirmation);
    if (form.password.length === 0) {
      logOutcome(subject, "password_required");
      return resultPage(401, "비밀번호를 다시 넣어야 합니다", `${ACTION_WORDS[action]}는 로그인 비밀번호를 다시 확인합니다.`, sameForm);
    }
    const { flow } = loginService();
    if (flow === null) {
      logOutcome(subject, "password_unavailable");
      return resultPage(401, "비밀번호를 확인할 수 없습니다", "로그인 설정이 없어 비밀번호를 확인하지 못했습니다. 아무것도 쓰지 않았습니다.");
    }
    const login = await flow.login({
      id: config.adminUser, password: form.password, ip: clientIpOrUnknown(request.headers),
      userAgent: request.headers.get("user-agent") ?? "", origin: request.headers.get("origin"), requestId: currentRequestId(),
    });
    if (login.kind !== "success") {
      logOutcome(subject, `password_${login.kind}`);
      if (login.kind === "locked") return resultPage(423, "잠겨 있습니다", "비밀번호를 여러 번 틀려 잠겼습니다. 로그인과 같은 잠금입니다 — 풀린 뒤에 다시 시도하세요.");
      if (login.kind === "rate_limited") return resultPage(429, "비밀번호 확인이 너무 잦습니다", "잠시 뒤 다시 시도하세요.");
      return resultPage(401, "비밀번호가 맞지 않습니다", "로그인 비밀번호를 다시 넣어 주세요. 틀린 입력은 로그인의 잠금 횟수에 듭니다.", sameForm);
    }
  }
  if (action === "restore") {
    return responseForWrite(context, await client.restoreRevision(Number(form.values.revision), context.requestedBy, form.baseRevision), null);
  }
  // 확인 화면이 본 판의 목록을 다시 읽어 한 가지 변경만 얹는다 — 그 판이 더는 최신이 아니면 알림 서버가 409 로 막는다
  const base = await client.readRevision(form.baseRevision);
  if (!base.ok) return readFailurePage(context, base, true);
  if (base.value === null || base.value.monitors === null) return stalePage(context, `확인 화면이 본 판(판 ${form.baseRevision})을 다시 읽지 못했습니다.`);
  const change = applyChange(action, form.values, base.value.monitors);
  if (change.kind === "stale") return stalePage(context, `${ACTION_WORDS[action]}려던 대상이 판 ${form.baseRevision} 에 없습니다.`);
  if (change.kind === "no_change") return noChangePage(context);
  if (change.kind === "rejected") return rejectedPage(context, change.errors, null);
  return responseForWrite(context, await client.createRevision(context.requestedBy, form.baseRevision, change.lines), change.lines);
}

export async function alertMonitorChangeResponse(request: Request, action: AlertMonitorAction): Promise<Response> {
  return inRequestScope(async () => {
    const config = readServerConfig();
    const requestedBy = requestedByFor(config.adminUser);
    const subject: LogSubject = {
      account: requestedBy !== null ? config.adminUser : "(not_allowed)", action, target: null, revision: null, newName: null, source: null,
    };

    // 1 출처 — 로그인 · 다른 쓰기 동작과 같은 검사
    if (!isAllowedOrigin(request.headers.get("origin"), config.adminOrigin)) {
      logOutcome(subject, "origin_rejected");
      return errorResponse(403, "origin_rejected");
    }
    // 2 세션
    const session = await requireApiSession();
    if (session instanceof Response) {
      logOutcome(subject, "unauthenticated");
      return session;
    }
    // 3 계정 이름 — requested_by 로 쓸 수 없으면 알림 서버를 부르지 않는다
    if (requestedBy === null) {
      logOutcome(subject, "account_not_allowed");
      return resultPage(422, "이 계정 이름으로는 감시 대상을 바꿀 수 없습니다", "보낸 사람으로 남기는 이름(admin:계정)은 영문 · 숫자 · . _ - 만 받습니다. 계정 이름(ADMIN_USER)을 바꾼 뒤 다시 시도하세요.");
    }
    // 4 설정 — 설정용 비밀값만(ALERT_SECRET 으로 대신하지 않는다)
    if (!isHttpBaseUrl(config.alertUrl) || config.alertSettingsSecret.length === 0
      || !canBuildRequest(upstreamUrl(config.alertUrl, ALERT_SETTINGS_PATH), { [ALERT_SETTINGS_SECRET_HEADER]: config.alertSettingsSecret })) {
      logOutcome(subject, "not_configured");
      return notConfiguredPage();
    }
    // 5 입력의 꼴
    const fields = await readFormFields(request);
    const form = fields === null ? null : parseChangeForm(action, fields);
    if (form === null) {
      logOutcome(subject, "malformed");
      return resultPage(400, "요청의 꼴이 맞지 않습니다", "알림 설정 화면의 폼으로만 바꿀 수 있습니다. 화면을 다시 열어 주세요.");
    }
    const named = form.values.target ?? form.values.name;
    subject.target = named !== undefined && NAME_PATTERN.test(named) ? named : null;
    subject.source = action === "restore" ? Number(form.values.revision) : null;
    if (action === "edit" && form.values.name !== form.values.target && NAME_PATTERN.test(form.values.name)) subject.newName = form.values.name;

    const context: Context = {
      config, action, subject, requestedBy,
      client: createAlertSettingsClient({ baseUrl: config.alertUrl, settingsSecret: config.alertSettingsSecret, fetch: (input, init) => fetch(input, init) }),
    };
    if (form.confirmation === null || form.baseRevision === null) return firstStep(context, form.values);
    return secondStep(request, context, { ...form, baseRevision: form.baseRevision, confirmation: form.confirmation });
  });
}
