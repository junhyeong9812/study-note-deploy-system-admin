/** 가입 신청 바꾸기의 서버 쪽 진입(POST /api/accounts/change) — 승인 · 거절 · 정지 · 정지 풀기 · 삭제. 폼은 스크립트 없이 보낸다(urlencoded).
 * 차례(앞 단계가 거절하면 뒤 단계의 호출이 없다 — 배포된 서버에서는 세션이 없으면 middleware 가 이보다 먼저 401):
 *   출처(403 JSON origin_rejected) → 세션(401 JSON) → 본문의 꼴(400) · 할 수 있는 바꿈인가(422) → 설정(503)
 *   → 목록을 서버가 다시 읽는다(읽지 못하면 바꾸지 않는다 — 503) → 로그인이 꺼져 있는가(409) · 그 계정이 있는가(404) · 설정으로 허용한 계정인가(409) · 화면이 본 상태 그대로인가(409)
 *   → 비밀번호를 묻는 일(needsPassword — 승인 · 정지 풀기 · 삭제)이면 두 걸음:
 *     ① 확인 값이 없으면 확인 화면 200(비밀번호가 함께 와도 보지 않는다)
 *     ② 확인 값(account-change-confirmation — 꼴 400 · 다른 것의 확인 값 409 · 5분 지남 410) → 비밀번호(로그인과 같은 흐름 — 빈 · 틀림 401 · 잠김 423 · 잦음 429,
 *        세션 쿠키를 놓지 않는다). 확인 값이 틀리면 비밀번호를 보지 않는다(잠금 횟수가 늘지 않는다)
 *   → backend 에 한 번 보낸다(다시 보내지 않는다). 거절 · 정지는 확인 값 · 비밀번호가 와도 보지 않고 곧바로 여기로 온다.
 * 로그: 한 번에 한 줄 `account-change:<결과> account=<주인 계정> action=<일|-> target=<계정 번호|-> from=<본 상태|->`.
 *   GitHub 이름 · 비밀번호 · 확인 값 · 비밀값 · backend 의 주소는 로그에 싣지 않는다. */
import "server-only";
import { createAccountAdminClient, isAccountAdminConfigured, type AccountAdminClient, type AccountChangeResult } from "@/features/accounts/lib/account-admin-client";
import { issueAccountConfirmation, verifyAccountConfirmation } from "@/features/accounts/lib/account-change-confirmation";
import {
  ACCOUNTS_PATH, ACCOUNT_ACTIONS, ACCOUNT_CHANGE_ACTION, ACCOUNT_SECRET_MISMATCH_TEXT, ACCOUNT_STATUS_TITLES, blockConfiguredAccountText, githubLoginText, needsPassword,
  parseAccountChangeForm, type Account, type AccountAction, type AccountChangeForm, type AccountStatus,
} from "@/features/accounts/lib/accounts";
import { clientIpOrUnknown } from "@/features/auth/lib/client-ip";
import { isAllowedOrigin } from "@/features/auth/lib/origin";
import { loginService } from "@/features/auth/server/login-service";
import { requireApiSession } from "@/features/auth/server/require-session";
import { readLimitsFields } from "@/features/claude-usage/server/claude-limits-change";
import { requestedByFor } from "@/features/deploy-redeploy/lib/redeploy-requester";
import { escapeHtml } from "@/features/deploy-redeploy/server/redeploy-accept";
import { formatKoreanTime } from "@/features/deploys/lib/deploy-format";
import { readServerConfig, sessionSigningKey } from "@/shared/config/server-config";
import { log } from "@/shared/lib/logger";
import { inRequestScope } from "@/shared/lib/request-id";
import { currentRequestId } from "@/shared/lib/request-scope";
import { NO_STORE_HEADERS, errorResponse } from "@/shared/lib/responses";

interface LogSubject {
  account: string;
  form: AccountChangeForm | null;
}

function logOutcome(subject: LogSubject, outcome: string, level: "info" | "warning" = "warning") {
  const { form } = subject;
  void log(currentRequestId(),
    `account-change:${outcome} account=${subject.account} action=${form?.action ?? "-"} target=${form?.accountId ?? "-"} from=${form?.from ?? "-"}`, level);
}

/** 결과 화면 — 서버에서 그린 최소한의 HTML(스크립트 없음) · 화면으로 돌아가는 링크. */
function resultPage(status: number, title: string, detail: string, extraHtml = ""): Response {
  const html = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
    + "<title>가입 신청 · study-note 어드민</title></head>"
    + "<body style=\"font-family: system-ui, sans-serif; line-height: 1.6; margin: 0;\">"
    + "<main style=\"max-width: 40rem; margin: 0 auto; padding: 1.5rem 1rem; overflow-wrap: anywhere;\">"
    + `<h1 style="font-size: 1.25rem;">${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>${extraHtml}`
    + `<p><a href="${ACCOUNTS_PATH}">가입 신청 화면으로 돌아가기</a></p>`
    + "</main></body></html>";
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS } });
}

/** 어느 계정인가 — 이름은 서버가 방금 읽은 목록의 것(폼의 글이 아니다). */
function accountHtml(account: Account): string {
  const rows: [string, string][] = [
    ["GitHub 이름", githubLoginText(account.githubLogin)], ["GitHub 번호", String(account.githubId)],
    ["신청 시각", formatKoreanTime(account.appliedAt)], ["지금 상태", ACCOUNT_STATUS_TITLES[account.status]],
  ];
  return `<ul>${rows.map(([title, value]) => `<li>${escapeHtml(title)}: <strong><bdi>${escapeHtml(value)}</bdi></strong></li>`).join("")}</ul>`;
}

type PasswordAction = Exclude<AccountAction, "reject" | "suspend">;

const CONFIRMATION_TEXTS: Readonly<Record<PasswordAction, { title: string; detail: string }>> = {
  approve: { title: "이 사람을 승인할까요?", detail: "승인하면 GitHub 으로 로그인해 여러 기기에서 같은 학습 기록을 쓸 수 있습니다." },
  resume: { title: "정지를 풀까요?", detail: "풀면 다시 로그인해 남아 있는 학습 기록을 이어서 쓸 수 있습니다." },
  delete: { title: "이 계정을 삭제할까요? 되돌릴 수 없습니다", detail: "계정과 이 사람의 학습 기록을 사이트에서 모두 지웁니다. 지운 뒤에는 이 사람이 다시 신청할 수 있습니다." },
};

const DONE_TEXTS: Readonly<Record<AccountAction, { title: string; detail: string }>> = {
  approve: { title: "승인했습니다", detail: "이 사람은 이제 다시 로그인해 쓸 수 있습니다. 승인을 따로 알리지는 않습니다." },
  reject: { title: "거절했습니다", detail: "이 계정으로는 다시 신청할 수 없습니다. 나중에 승인할 수 있습니다." },
  suspend: { title: "정지했습니다", detail: "모든 기기의 로그인이 끊겼습니다. 학습 기록은 남아 있습니다." },
  resume: { title: "정지를 풀었습니다", detail: "이 사람은 다시 로그인해 쓸 수 있습니다." },
  delete: { title: "삭제했습니다", detail: "계정과 학습 기록을 지웠습니다." },
};

/** 결과 화면은 색 토큰을 읽지 않는 맨 HTML 이라 --danger 의 밝은 값을 그대로 쓴다. */
const DANGER_BUTTON_STYLE = " style=\"color: #b91c1c; border: 1px solid #b91c1c; background: #ffffff; border-radius: 6px; padding: 0.25rem 0.75rem; font-weight: 600;\"";

/** 확인 화면의 폼 — 숨은 칸(계정 번호 · 본 상태 · 할 일 · 확인 값)과 비밀번호 칸. */
function confirmationFormHtml(form: AccountChangeForm, confirmation: string): string {
  const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  return `<form method="post" action="${ACCOUNT_CHANGE_ACTION}">`
    + hidden("account_id", String(form.accountId)) + hidden("from", form.from) + hidden("action", form.action) + hidden("confirmation", confirmation)
    + "<p><label for=\"account-change-password\">비밀번호(로그인 비밀번호)</label> "
    + "<input id=\"account-change-password\" type=\"password\" name=\"password\" autocomplete=\"current-password\" required></p>"
    + `<p><button type="submit"${form.action === "delete" ? DANGER_BUTTON_STYLE : ""}>비밀번호를 확인하고 ${ACCOUNT_ACTIONS[form.action].label}</button></p>`
    + "</form>";
}

/** backend 의 답 → 응답. */
async function responseForChange(result: AccountChangeResult, subject: LogSubject, action: AccountAction, account: Account, client: AccountAdminClient): Promise<Response> {
  if (result.kind === "done") {
    logOutcome(subject, "done", "info");
    const { title, detail } = DONE_TEXTS[action];
    return resultPage(200, title, detail, `<p>GitHub 이름: <strong><bdi>${escapeHtml(githubLoginText(account.githubLogin))}</bdi></strong></p>`);
  }
  if (result.kind === "unknown") {
    logOutcome(subject, `unknown${result.status !== undefined ? ` status=${result.status}` : ""}`);
    return resultPage(504, "바뀌었는지 모릅니다 — 다시 읽어 확인하세요",
      `backend 의 답을 받지 못했거나 backend 가 오류로 답했습니다${result.status !== undefined ? ` (HTTP ${result.status})` : ""}. 그래도 바뀌었을 수 있습니다. 같은 요청을 다시 보내지 않았습니다 — 화면을 다시 열어 상태를 확인하세요.`);
  }
  logOutcome(subject, `rejected code=${result.code} status=${result.status}`);
  switch (result.code) {
    case "account_not_found": return notFoundPage();
    case "allowed_by_configuration": return refusedByConfigurationPage(client, account.status);
    case "status_changed": return statusChangedPage();
    case "transition_not_allowed": return transitionNotAllowedPage();
    case "unauthorized":
      return resultPage(502, "바꾸지 못했습니다", ACCOUNT_SECRET_MISMATCH_TEXT);
    default:
      return resultPage(502, "바꾸지 못했습니다", `backend 가 요청을 거절했습니다 (HTTP ${result.status}). backend 의 판과 어드민의 판이 맞는지 확인하세요.`);
  }
}

/** 단추를 두 번 누르면 브라우저는 둘째 응답만 보일 수 있다 — 첫 요청이 바꾼 것을 남이 바꾼 것처럼 말하지 않는다. */
const MAYBE_ALREADY_DONE_TEXT = "이 요청으로는 바꾸지 않았습니다. 방금 누른 것이 이미 처리됐을 수 있습니다. 화면을 다시 열어 확인하세요.";

function notFoundPage(): Response {
  return resultPage(404, "그 계정이 없습니다", MAYBE_ALREADY_DONE_TEXT);
}

function allowedByConfigurationPage(status: AccountStatus): Response {
  return resultPage(409, "설정으로 허용한 계정입니다", `허용 목록에 든 동안에는 여기서 바꾸거나 지울 수 없습니다. ${blockConfiguredAccountText(status)} 아무것도 바꾸지 않았습니다.`);
}

function loginUnavailablePage(): Response {
  return resultPage(409, "로그인이 꺼져 있어 바꿀 수 없습니다",
    "사이트의 로그인 설정이 비었거나 꼴이 틀리면 누가 주인인지 알 수 없어 승인 · 거절 · 정지 · 삭제를 모두 막습니다. backend 의 로그인 설정을 고친 뒤 다시 하세요. 아무것도 바꾸지 않았습니다.");
}

/** 다시 읽은 뒤에 backend 가 allowed_by_configuration 으로 거절한 때 — 허용 목록의 계정과 로그인이 꺼진 것이 같은 낱말이라 목록을 한 번 더 읽어 가른다. */
async function refusedByConfigurationPage(client: AccountAdminClient, status: AccountStatus): Promise<Response> {
  const latest = await client.list();
  if (!latest.ok) {
    return resultPage(409, "backend 의 설정 때문에 바꿀 수 없습니다", "설정으로 허용한 계정이거나 로그인이 꺼져 있습니다. 아무것도 바꾸지 않았습니다. 화면을 다시 열어 확인하세요.");
  }
  return latest.value.loginAvailable ? allowedByConfigurationPage(status) : loginUnavailablePage();
}

function statusChangedPage(): Response {
  return resultPage(409, "지금 상태가 화면에서 본 것과 다릅니다", MAYBE_ALREADY_DONE_TEXT);
}

function transitionNotAllowedPage(): Response {
  return resultPage(422, "할 수 없는 바꿈입니다", "그 상태의 계정에는 할 수 없는 일입니다. 아무것도 바꾸지 않았습니다.");
}

/** 두 걸음 — 확인 값과 비밀번호가 모두 맞으면 null, 아니면 그 응답. */
async function confirmationResponse(request: Request, subject: LogSubject, form: AccountChangeForm, account: Account, adminUser: string): Promise<Response | null> {
  const signingKey = sessionSigningKey();
  const expected = { adminAccount: adminUser, accountId: account.id, action: form.action, status: account.status, statusChangedAt: account.statusChangedAt };
  const freshConfirmation = () => accountHtml(account) + confirmationFormHtml(form, issueAccountConfirmation(signingKey, expected, Date.now()));
  if (form.confirmation.length === 0) {
    logOutcome(subject, "confirmation_required", "info");
    const { title, detail } = CONFIRMATION_TEXTS[form.action as PasswordAction];
    return resultPage(200, title, `${detail} 로그인 비밀번호를 넣으면 바꿉니다(5분 안에).`, freshConfirmation());
  }
  const check = verifyAccountConfirmation(form.confirmation, signingKey, expected, Date.now());
  if (!check.ok) {
    logOutcome(subject, `confirmation_${check.reason}`);
    const again = `아래 계정이 맞는지 보고 다시 확인하세요(${ACCOUNT_ACTIONS[form.action].label}).`;
    if (check.reason === "malformed") return resultPage(400, "요청의 꼴이 맞지 않습니다", "확인 값이 맞지 않습니다. 화면을 다시 열어 주세요.");
    if (check.reason === "expired") return resultPage(410, "확인한 지 5분이 지났습니다 — 다시 확인하세요", again, freshConfirmation());
    return resultPage(409, "확인한 것과 다릅니다 — 다시 확인하세요", again, freshConfirmation());
  }
  const sameForm = accountHtml(account) + confirmationFormHtml(form, form.confirmation);
  if (form.password.length === 0) {
    logOutcome(subject, "password_required");
    return resultPage(401, "비밀번호를 다시 넣어야 합니다", `${ACCOUNT_ACTIONS[form.action].label}에는 로그인 비밀번호를 다시 확인합니다.`, sameForm);
  }
  const { flow } = loginService();
  if (flow === null) {
    logOutcome(subject, "password_unavailable");
    return resultPage(401, "비밀번호를 확인할 수 없습니다", "로그인 설정이 없어 비밀번호를 확인하지 못했습니다.");
  }
  // 흐름이 만든 세션 토큰은 쓰지 않는다(쿠키를 놓지 않는다)
  const login = await flow.login({
    id: adminUser, password: form.password, ip: clientIpOrUnknown(request.headers),
    userAgent: request.headers.get("user-agent") ?? "", origin: request.headers.get("origin"), requestId: currentRequestId(),
  });
  if (login.kind === "success") return null;
  logOutcome(subject, `password_${login.kind}`);
  if (login.kind === "locked") return resultPage(423, "잠겨 있습니다", "비밀번호를 여러 번 틀려 잠겼습니다. 로그인과 같은 잠금입니다 — 풀린 뒤에 다시 시도하세요.");
  if (login.kind === "rate_limited") return resultPage(429, "비밀번호 확인이 너무 잦습니다", "잠시 뒤 다시 시도하세요.");
  return resultPage(401, "비밀번호가 맞지 않습니다", "로그인 비밀번호를 다시 넣어 주세요. 틀린 입력은 로그인의 잠금 횟수에 듭니다.", sameForm);
}

export async function accountChangeResponse(request: Request): Promise<Response> {
  return inRequestScope(async () => {
    const config = readServerConfig();
    const subject: LogSubject = { account: requestedByFor(config.adminUser) !== null ? config.adminUser : "(not_allowed)", form: null };

    if (!isAllowedOrigin(request.headers.get("origin"), config.adminOrigin)) {
      logOutcome(subject, "origin_rejected");
      return errorResponse(403, "origin_rejected");
    }
    const session = await requireApiSession();
    if (session instanceof Response) {
      logOutcome(subject, "unauthenticated");
      return session;
    }
    const fields = await readLimitsFields(request);
    const parsed = fields === null ? null : parseAccountChangeForm(fields);
    if (parsed === null || !parsed.ok) {
      const reason = parsed?.reason ?? "malformed";
      logOutcome(subject, reason);
      if (reason === "transition_not_allowed") return transitionNotAllowedPage();
      return resultPage(400, "요청의 꼴이 맞지 않습니다", "가입 신청 화면의 단추로만 바꿀 수 있습니다. 화면을 다시 열어 주세요.");
    }
    const { form } = parsed;
    subject.form = form;
    if (!isAccountAdminConfigured(config.backendUrl, config.accountAdminSecret)) {
      logOutcome(subject, "not_configured");
      return resultPage(503, "설정 없음", "어드민 서버에 ACCOUNT_ADMIN_SECRET 이 없거나 쓸 수 없어 바꿀 수 없습니다.");
    }
    const client = createAccountAdminClient({ baseUrl: config.backendUrl, secret: config.accountAdminSecret, fetch: (input, init) => fetch(input, init) });
    const current = await client.list();
    if (!current.ok) {
      logOutcome(subject, `accounts_unreadable upstream=${current.reason}`);
      return resultPage(503, "지금 상태를 읽지 못해 바꿀 수 없습니다", `${current.reason === "unauthorized" ? ACCOUNT_SECRET_MISMATCH_TEXT : `backend: ${current.message}.`} 아무것도 바꾸지 않았습니다.`);
    }
    if (!current.value.loginAvailable) {
      logOutcome(subject, "login_unavailable");
      return loginUnavailablePage();
    }
    const account = current.value.accounts.find((each) => each.id === form.accountId);
    if (account === undefined) {
      logOutcome(subject, "account_not_found");
      return notFoundPage();
    }
    if (account.allowedByConfiguration) {
      logOutcome(subject, "allowed_by_configuration");
      return allowedByConfigurationPage(account.status);
    }
    if (account.status !== form.from) {
      logOutcome(subject, "status_changed");
      return statusChangedPage();
    }
    if (needsPassword(form.action)) {
      const response = await confirmationResponse(request, subject, form, account, config.adminUser);
      if (response !== null) return response;
    }
    const { to } = ACCOUNT_ACTIONS[form.action];
    const result = to === null ? await client.remove(account.id, form.from) : await client.changeStatus(account.id, form.from, to);
    return responseForChange(result, subject, form.action, account, client);
  });
}
