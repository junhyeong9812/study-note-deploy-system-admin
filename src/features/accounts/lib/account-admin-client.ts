/** backend 의 가입 관리 API 클라이언트(순수 — 설정 · 비밀값을 읽지 않는다. 기준 주소와 비밀값은 부르는 쪽이 준다).
 * - list(): GET /internal/accounts — 5초. 응답의 아는 칸만 옮기고, 칸이 빠지거나 꼴이 틀리면 전체가 unparseable(빈 목록으로 메우지 않는다).
 * - changeStatus() · remove(): 한 번만 보낸다(기한 10초 — 본문까지). 답을 받지 못했거나 5xx 거나 200 인데 꼴이 틀리면 unknown —
 *   backend 가 쓴 뒤에 끊겼을 수 있어 "바뀌지 않았다"고 말할 수 없다.
 * 비밀값은 머리글 X-Account-Admin-Secret 으로만 싣는다. 오류 본문의 글 · 주소 · 예외 문구는 결과에 없다. */
import type { FetchLike, TimeoutSignalFactory } from "@/features/auth/lib/types";
import { ACCOUNT_STATUSES, type Account, type AccountList, type AccountStatus } from "@/features/accounts/lib/accounts";
import { canBuildRequest } from "@/features/alert-settings/lib/alert-settings-client";
import { withCallerService } from "@/shared/lib/caller-service";
import { withRequestId } from "@/shared/lib/request-scope";
import { envelopeData, getUpstream, isHttpBaseUrl, isNonNegativeInteger, isRecord, upstreamUrl } from "@/shared/lib/upstream-fetch";
import { failureForHttpStatus, upstreamFailure, type UpstreamResult } from "@/shared/lib/upstream-result";

export const ACCOUNT_ADMIN_SECRET_HEADER = "X-Account-Admin-Secret";
export const INTERNAL_ACCOUNTS_PATH = "/internal/accounts";
export const ACCOUNT_CHANGE_TIMEOUT_MILLISECONDS = 10_000;

/** backend 가 거절하는 낱말 → 그 상태 코드. 둘이 함께 맞을 때만 그 낱말로 읽는다(중간의 nginx 가 낸 404 는 "계정 없음"이 아니다). */
const REJECTION_STATUSES = {
  invalid_request: 400, account_not_found: 404, allowed_by_configuration: 409, status_changed: 409, transition_not_allowed: 422, unauthorized: 401,
} as const;
export type AccountRejectionCode = keyof typeof REJECTION_STATUSES | "unexpected";

export type AccountChangeResult =
  | { kind: "done" }
  | { kind: "rejected"; code: AccountRejectionCode; status: number }
  | { kind: "unknown"; status?: number };

export interface AccountAdminClientOptions {
  baseUrl: string;
  secret: string;
  fetch: FetchLike;
  timeoutSignal?: TimeoutSignalFactory;
}

export interface AccountAdminClient {
  list(): Promise<UpstreamResult<AccountList>>;
  changeStatus(accountId: number, from: AccountStatus, to: AccountStatus): Promise<AccountChangeResult>;
  remove(accountId: number, from: AccountStatus): Promise<AccountChangeResult>;
}

/** 부를 수 있는 설정인가 — 비밀값이 있고, 그 주소와 머리글로 요청을 만들 수 있다. */
export function isAccountAdminConfigured(baseUrl: string, secret: string): boolean {
  return isHttpBaseUrl(baseUrl) && secret.length > 0 && canBuildRequest(upstreamUrl(baseUrl, INTERNAL_ACCOUNTS_PATH), { [ACCOUNT_ADMIN_SECRET_HEADER]: secret });
}

function isAccountNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** 로그인한 때 — 설정으로 허용한 계정이 아니면 신청만 했거나 거절된 계정과, 신청 시각 그대로인 값은 로그인한 때가 아니다. */
function lastLoginOf(status: AccountStatus, appliedAt: string, lastLoginAt: string, allowedByConfiguration: boolean): string | null {
  if (allowedByConfiguration) return lastLoginAt;
  return status === "pending" || status === "rejected" || lastLoginAt === appliedAt ? null : lastLoginAt;
}

function accountOf(value: unknown, loginAvailable: boolean): Account | null {
  if (!isRecord(value)) return null;
  const {
    id, github_id: githubId, github_login: githubLogin, applied_at: appliedAt, status_changed_at: statusChangedAt, last_login_at: lastLoginAt,
    allowed_by_configuration: allowedByConfigurationValue,
  } = value;
  const status = ACCOUNT_STATUSES.find((each) => each === value.status);
  if (!isAccountNumber(id) || !isAccountNumber(githubId) || (githubLogin !== null && typeof githubLogin !== "string") || status === undefined
    || typeof appliedAt !== "string" || (statusChangedAt !== null && typeof statusChangedAt !== "string") || typeof lastLoginAt !== "string"
    || typeof allowedByConfigurationValue !== "boolean") return null;
  const allowedByConfiguration = loginAvailable && allowedByConfigurationValue;
  return {
    id, githubId, githubLogin, status, appliedAt, statusChangedAt,
    lastLoginAt: lastLoginOf(status, appliedAt, lastLoginAt, allowedByConfiguration), allowedByConfiguration,
  };
}

function accountListOf(data: Record<string, unknown> | undefined): AccountList | null {
  if (data === undefined || !Array.isArray(data.accounts) || !isNonNegativeInteger(data.pending_count) || !isNonNegativeInteger(data.pending_limit)
    || typeof data.login_available !== "boolean" || typeof data.truncated !== "boolean") return null;
  const accounts: Account[] = [];
  for (const row of data.accounts) {
    const account = accountOf(row, data.login_available);
    if (account === null) return null;
    accounts.push(account);
  }
  return { accounts, pendingCount: data.pending_count, pendingLimit: data.pending_limit, loginAvailable: data.login_available, truncated: data.truncated };
}

function rejectionOf(status: number, json: unknown): AccountRejectionCode {
  if (status === 401) return "unauthorized";
  const code = isRecord(json) && isRecord(json.error) ? json.error.code : undefined;
  const known = (Object.keys(REJECTION_STATUSES) as (keyof typeof REJECTION_STATUSES)[]).find((each) => each === code);
  return known !== undefined && REJECTION_STATUSES[known] === status ? known : "unexpected";
}

export function createAccountAdminClient(options: AccountAdminClientOptions): AccountAdminClient {
  const secretHeaders = { [ACCOUNT_ADMIN_SECRET_HEADER]: options.secret };

  /** 바꾸는 요청 한 번 — isDone 은 200 의 data 가 바랐던 결과인가. */
  async function send(method: "POST" | "DELETE", url: string, body: string | undefined, isDone: (data: Record<string, unknown>) => boolean): Promise<AccountChangeResult> {
    const signal = (options.timeoutSignal ?? ((milliseconds) => AbortSignal.timeout(milliseconds)))(ACCOUNT_CHANGE_TIMEOUT_MILLISECONDS);
    const contentType: Record<string, string> = body === undefined ? {} : { "Content-Type": "application/json" };
    let response: Response;
    try {
      response = await options.fetch(url, {
        method, headers: withRequestId(withCallerService({ Accept: "application/json", ...contentType, ...secretHeaders })), body, signal, redirect: "manual", cache: "no-store",
      });
    } catch {
      return { kind: "unknown" };
    }
    const { status } = response;
    let json: unknown = null;
    try {
      json = JSON.parse(await response.text()) as unknown;
    } catch {
      // 읽지 못한 본문은 상태만으로 가른다 — 200 이면 아래에서 unknown
    }
    if (status >= 500) return { kind: "unknown", status };
    if (status < 200 || status >= 300) return { kind: "rejected", code: rejectionOf(status, json), status };
    const data = isRecord(json) && json.success === true && isRecord(json.data) ? json.data : null;
    return status === 200 && data !== null && isDone(data) ? { kind: "done" } : { kind: "unknown", status };
  }

  return {
    async list() {
      const response = await getUpstream(upstreamUrl(options.baseUrl, INTERNAL_ACCOUNTS_PATH), {
        fetch: options.fetch, timeoutSignal: options.timeoutSignal, headers: secretHeaders,
      });
      if (!response.ok) return response;
      if (response.status !== 200) return failureForHttpStatus(response.status);
      const list = accountListOf(envelopeData(response));
      return list === null ? upstreamFailure("unparseable") : { ok: true, value: list };
    },
    changeStatus(accountId, from, to) {
      return send("POST", upstreamUrl(options.baseUrl, `${INTERNAL_ACCOUNTS_PATH}/${accountId}/status`), JSON.stringify({ from, to }), (data) => {
        const account = accountOf(data.account, true);
        return account !== null && account.id === accountId && account.status === to;
      });
    },
    remove(accountId, from) {
      return send("DELETE", upstreamUrl(options.baseUrl, `${INTERNAL_ACCOUNTS_PATH}/${accountId}`, [["from", from]]), undefined, (data) => data.deleted === true);
    },
  };
}
