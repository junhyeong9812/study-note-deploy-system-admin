/** 승인 · 정지 풀기 · 삭제의 확인 값(순수 — 키는 부르는 쪽이 준다). 재배포(rc1) · Claude 상한(cc1)의 확인 값과 같은 방식:
 * HMAC-SHA256(세션 서명 키) · 용도 줄이 서명에 들어 있어 세션 토큰 · 다른 확인 값과 서로 바꿔 끼워지지 않는다 · 5분 · 상태를 두지 않는다.
 *
 * 꼴: `ac1.<만든 시각(epoch 밀리초, 10진 1~16자리)>.<서명(base64url, 43자)>` — 묶은 값은 싣지 않는다(서명에만 든다).
 * 서명하는 글(줄바꿈으로 이음): 용도 · "ac1" · 주인 계정 · 만든 시각 · 계정 번호 · 바꿀 일 · 본 상태 · 그 상태가 된 시각(없으면 "-")
 *   그 상태가 된 시각을 묶는 까닭: 정지를 푼 뒤 다시 정지했으면 상태의 낱말은 같아도 앞의 확인 값으로 다시 풀지 못하게.
 * 통하는 때: 0 <= 지금 - 만든 시각 < ACCOUNT_CONFIRMATION_LIFETIME_MILLISECONDS. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { ACCOUNT_CONFIRMATION_MAX_LENGTH, type AccountAction, type AccountStatus } from "@/features/accounts/lib/accounts";

export const ACCOUNT_CONFIRMATION_PURPOSE = "account-change-confirmation";
export const ACCOUNT_CONFIRMATION_VERSION = "ac1";
export const ACCOUNT_CONFIRMATION_LIFETIME_MILLISECONDS = 5 * 60 * 1000;

export interface AccountConfirmationSubject {
  /** 주인 계정(ADMIN_USER) */
  adminAccount: string;
  accountId: number;
  action: AccountAction;
  status: AccountStatus;
  statusChangedAt: string | null;
}

export type AccountConfirmationCheck =
  | { ok: true }
  /** malformed: 꼴이 아님 · mismatch: 서명이 맞지 않음(묶은 것이 하나라도 다름, 미래 시각 포함) · expired: 서명은 맞으나 5분이 지났다 */
  | { ok: false; reason: "malformed" | "mismatch" | "expired" };

const ISSUED_AT_PATTERN = /^\d{1,16}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function sign(signingKey: string, subject: AccountConfirmationSubject, issuedAt: number): string {
  const lines = [
    ACCOUNT_CONFIRMATION_PURPOSE, ACCOUNT_CONFIRMATION_VERSION, subject.adminAccount, String(issuedAt),
    String(subject.accountId), subject.action, subject.status, subject.statusChangedAt ?? "-",
  ];
  return createHmac("sha256", signingKey).update(lines.join("\n")).digest("base64url");
}

/** 빈 키 · 음수 시각이면 예외. */
export function issueAccountConfirmation(signingKey: string, subject: AccountConfirmationSubject, issuedAt: number): string {
  if (signingKey.trim().length === 0) throw new Error("account confirmation signing key is empty");
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0) throw new Error("invalid issuedAt");
  return `${ACCOUNT_CONFIRMATION_VERSION}.${issuedAt}.${sign(signingKey, subject, issuedAt)}`;
}

export function verifyAccountConfirmation(token: string, signingKey: string, expected: AccountConfirmationSubject, now: number): AccountConfirmationCheck {
  if (token.length > ACCOUNT_CONFIRMATION_MAX_LENGTH) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [version, issuedAtText, signature] = parts;
  if (version !== ACCOUNT_CONFIRMATION_VERSION || !ISSUED_AT_PATTERN.test(issuedAtText) || !SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, reason: "malformed" };
  }
  if (signingKey.trim().length === 0) return { ok: false, reason: "mismatch" };
  const issuedAt = Number(issuedAtText);
  // 인코딩된 글자끼리 비교한다 — base64url 마지막 글자의 남는 비트만 바꾼 변조도 거절된다
  const expectedSignature = Buffer.from(sign(signingKey, expected, issuedAt));
  const actualSignature = Buffer.from(signature);
  if (expectedSignature.length !== actualSignature.length || !timingSafeEqual(expectedSignature, actualSignature)) return { ok: false, reason: "mismatch" };
  if (issuedAt > now) return { ok: false, reason: "mismatch" };   // 시계가 거꾸로 — 통하는 창 밖
  if (now - issuedAt >= ACCOUNT_CONFIRMATION_LIFETIME_MILLISECONDS) return { ok: false, reason: "expired" };
  return { ok: true };
}
