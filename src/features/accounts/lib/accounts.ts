/** 가입 신청의 낱말과 규칙(순수) — 상태 넷 · 할 수 있는 일 다섯 · 폼의 해석 · GitHub 이름을 보이는 법. 화면과 바꾸기가 함께 쓴다. */
import { LOGIN_PASSWORD_MAX_LENGTH } from "@/features/auth/lib/login-body";

export const ACCOUNTS_PATH = "/accounts";
export const ACCOUNT_CHANGE_ACTION = "/api/accounts/change";

export const ACCOUNT_STATUSES = ["pending", "approved", "rejected", "suspended"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const ACCOUNT_STATUS_TITLES: Readonly<Record<AccountStatus, string>> = { pending: "신청", approved: "이용 중", rejected: "거절", suspended: "정지" };

/** backend 의 401 — 비었거나 짧거나 다른 값을 backend 가 가르지 않는다. */
export const ACCOUNT_SECRET_MISMATCH_TEXT = "backend 와 비밀값이 맞지 않습니다. 두 서버의 ACCOUNT_ADMIN_SECRET 이 같은 값이고 32바이트 이상인지 확인하세요.";

export interface Account {
  id: number;
  githubId: number;
  /** 바깥에서 온 글 — 보일 때는 githubLoginText 로, 링크는 githubProfileHref 로만 만든다. */
  githubLogin: string | null;
  status: AccountStatus;
  appliedAt: string;
  statusChangedAt: string | null;
  /** 로그인한 때를 모르면 null — backend 는 신청할 때 이 값을 신청 시각으로 채운다. 설정으로 허용한 계정은 첫 로그인 때 줄이 생기므로 같아도 로그인한 때다. */
  lastLoginAt: string | null;
  /** 설정의 허용 목록에 있다고 아는 계정만 true — 로그인이 꺼져 있으면 backend 가 모두 true 로 내므로(누가 주인인지 모른다) 읽을 때 false 로 둔다. */
  allowedByConfiguration: boolean;
}

export interface AccountList {
  /** backend 가 준 차례 그대로 */
  accounts: Account[];
  pendingCount: number;
  /** 0 이면 신청을 받지 않는다 */
  pendingLimit: number;
  /** 거짓이면 backend 가 바꾸기와 삭제를 모두 거절한다 */
  loginAvailable: boolean;
  truncated: boolean;
}

export type AccountAction = "approve" | "reject" | "suspend" | "resume" | "delete";

interface AccountActionRule {
  label: string;
  from: readonly AccountStatus[];
  /** null 이면 상태를 바꾸는 것이 아니라 지운다 */
  to: AccountStatus | null;
}

export const ACCOUNT_ACTIONS: Readonly<Record<AccountAction, AccountActionRule>> = {
  approve: { label: "승인", from: ["pending", "rejected"], to: "approved" },
  reject: { label: "거절", from: ["pending"], to: "rejected" },
  suspend: { label: "정지", from: ["approved"], to: "suspended" },
  resume: { label: "정지 풀기", from: ["suspended"], to: "approved" },
  delete: { label: "삭제", from: ACCOUNT_STATUSES, to: null },
};

/** 비밀번호를 묻는 일 — 쓸 수 있게 하는 바꿈 전부와 되돌릴 수 없는 삭제. */
export function needsPassword(action: AccountAction): boolean {
  const { to } = ACCOUNT_ACTIONS[action];
  return to === "approved" || to === null;
}

export function actionsFor(status: AccountStatus): AccountAction[] {
  return (Object.keys(ACCOUNT_ACTIONS) as AccountAction[]).filter((action) => ACCOUNT_ACTIONS[action].from.includes(status));
}

/** 설정으로 허용한 계정을 막는 법 — 이미 승인된 계정은 허용 목록에서 빼도 승인이 남아 계속 쓴다. */
export function blockConfiguredAccountText(status: AccountStatus): string {
  return status === "approved"
    ? "승인도 된 계정이라 허용 목록에서 빼도 계속 쓸 수 있습니다. 막으려면 backend 설정의 허용 목록에서 뺀 뒤 이 화면에서 정지합니다."
    : "막으려면 backend 설정의 허용 목록에서 뺍니다.";
}

const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9-]{1,39}$/;

/** 이름의 꼴이 맞을 때만 프로필 주소 — 아니면 null(링크를 만들지 않는다). */
export function githubProfileHref(login: string | null): string | null {
  return login !== null && GITHUB_LOGIN_PATTERN.test(login) ? `https://github.com/${login}` : null;
}

/** 보이는 이름 — 보이지 않는 글자(제어 · 글의 방향을 바꾸는 글자)는 옆의 글을 바꿔 보이게 할 수 있어 U+FFFD 로 바꾼다. 이스케이프는 그리는 쪽이 한다. */
export function githubLoginText(login: string | null): string {
  return login === null || login.length === 0 ? "(이름 없음)" : login.replace(/\p{C}/gu, "\uFFFD");
}

/** 이보다 긴 확인 값은 해석하지 않는다. */
export const ACCOUNT_CONFIRMATION_MAX_LENGTH = 128;

export interface AccountChangeForm {
  accountId: number;
  /** 화면이 보인 상태 */
  from: AccountStatus;
  action: AccountAction;
  confirmation: string;
  password: string;
}

export type AccountChangeFormResult = { ok: true; form: AccountChangeForm } | { ok: false; reason: "malformed" | "transition_not_allowed" };

const ACCOUNT_ID_PATTERN = /^[1-9]\d{0,15}$/;
const REQUIRED_FIELDS = ["account_id", "from", "action"] as const;
const OPTIONAL_FIELDS = ["confirmation", "password"] as const;

/** 폼의 칸 — 아는 칸만 · 칸마다 하나. 확인 값과 비밀번호는 없으면 "". */
export function parseAccountChangeForm(fields: URLSearchParams): AccountChangeFormResult {
  const malformed: AccountChangeFormResult = { ok: false, reason: "malformed" };
  const names = [...fields.keys()];
  const known: readonly string[] = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS];
  if (new Set(names).size !== names.length || names.some((name) => !known.includes(name))) return malformed;
  const accountIdText = fields.get("account_id") ?? "";
  const from = ACCOUNT_STATUSES.find((status) => status === fields.get("from"));
  const action = (Object.keys(ACCOUNT_ACTIONS) as AccountAction[]).find((name) => name === fields.get("action"));
  const confirmation = fields.get("confirmation") ?? "";
  const password = fields.get("password") ?? "";
  if (!ACCOUNT_ID_PATTERN.test(accountIdText) || !Number.isSafeInteger(Number(accountIdText)) || from === undefined || action === undefined
    || confirmation.length > ACCOUNT_CONFIRMATION_MAX_LENGTH || password.length > LOGIN_PASSWORD_MAX_LENGTH) return malformed;
  if (!ACCOUNT_ACTIONS[action].from.includes(from)) return { ok: false, reason: "transition_not_allowed" };
  return { ok: true, form: { accountId: Number(accountIdText), from, action, confirmation, password } };
}
