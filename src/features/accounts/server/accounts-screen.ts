/** 가입 신청 화면의 서버 쪽 진입 — 세션 검증을 직접 부른 뒤에만 BACKEND_URL · ACCOUNT_ADMIN_SECRET 을 읽고 backend 를 한 번 부른다.
 * - loadAccountsScreen(): 세션이 없으면 /login. - accountsScreenResponse(request): GET /api/accounts — 세션이 없으면 401, 그 밖은 200 `{success:true,data}`(no-store).
 * 설정이 없으면 부르지 않고 not_configured. 읽지 못하면 앱 로그 1줄(이유 낱말과 상태 코드만). */
import "server-only";
import { createAccountAdminClient, isAccountAdminConfigured } from "@/features/accounts/lib/account-admin-client";
import type { AccountList } from "@/features/accounts/lib/accounts";
import { requireApiSession, requireSession } from "@/features/auth/server/require-session";
import { readServerConfig } from "@/shared/config/server-config";
import { log } from "@/shared/lib/logger";
import { inRequestScope } from "@/shared/lib/request-id";
import { currentRequestId } from "@/shared/lib/request-scope";
import { screenDataResponse, upstreamFailureLogLine } from "@/shared/lib/screen-responses";
import { upstreamFailure, type UpstreamResult } from "@/shared/lib/upstream-result";

/** 세션 검증을 마친 뒤에만 부른다. */
async function readAccounts(): Promise<UpstreamResult<AccountList>> {
  const config = readServerConfig();
  const result = isAccountAdminConfigured(config.backendUrl, config.accountAdminSecret)
    ? await createAccountAdminClient({ baseUrl: config.backendUrl, secret: config.accountAdminSecret, fetch: (input, init) => fetch(input, init) }).list()
    : upstreamFailure("not_configured");
  const logLine = upstreamFailureLogLine("accounts", "accounts", result);
  if (logLine !== null) void log(currentRequestId(), logLine, "warning");
  return result;
}

export async function loadAccountsScreen(): Promise<UpstreamResult<AccountList>> {
  return inRequestScope(async () => {
    await requireSession();
    return readAccounts();
  });
}

export async function accountsScreenResponse(_request: Request): Promise<Response> {
  return inRequestScope(async () => {
    const session = await requireApiSession();
    if (session instanceof Response) return session;
    return screenDataResponse(await readAccounts(), null);
  });
}
