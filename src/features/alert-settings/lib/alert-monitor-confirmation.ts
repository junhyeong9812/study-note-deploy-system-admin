/** 감시 대상 편집의 확인 값(순수 — 키는 부르는 쪽이 준다). 재배포(rc1) · 상한(cc1)의 확인 값과 같은 방식:
 * HMAC-SHA256(세션 서명 키) · 용도 줄이 서명에 들어 있어 세션 토큰 · 다른 확인 값과 서로 바꿔 끼워지지 않는다 · 5분 · 상태를 두지 않는다.
 *
 * 꼴: `am1.<만든 시각(epoch 밀리초, 10진 1~16자리)>.<서명(base64url, 43자)>` — 계정 · 동작 · 내용 · 판 번호는 싣지 않는다(서명에만 든다).
 * 서명 = HMAC-SHA256(세션 서명 키, 아래 일곱 줄을 "\n" 으로 이은 글):
 *   ALERT_MONITOR_CONFIRMATION_PURPOSE · "am1" · 계정 · 만든 시각(10진) · 동작(add · edit · remove · restore) · 그때의 최신 판 번호(10진) · 내용
 *   내용(subject)은 부르는 쪽이 정한 글(폼의 칸을 차례로 이은 것) — 줄바꿈이 들어도 마지막 줄이라 앞의 줄과 섞이지 않는다.
 *   판 번호를 묶는 까닭: 확인 화면이 본 판과 다른 판으로 쓰지 못하게(확인한 뒤 그 판이 바뀌었으면 알림 서버의 409 가 막는다).
 * 통하는 때: 0 <= 지금 - 만든 시각 < ALERT_MONITOR_CONFIRMATION_LIFETIME_MILLISECONDS.
 * 단순화: 5분 안에는 같은 확인 값을 다시 쓸 수 있다(기존 쓰기 동작 넷과 같은 수준 — 명세 "뒤로 미룬 것"), 진짜 한 번만 쓰이게 하려면 쓴 값을 기억하는 저장소가 필요하다. */
import { createHmac, timingSafeEqual } from "node:crypto";

export const ALERT_MONITOR_CONFIRMATION_PURPOSE = "alert-monitor-confirmation";
export const ALERT_MONITOR_CONFIRMATION_VERSION = "am1";
export const ALERT_MONITOR_CONFIRMATION_LIFETIME_MILLISECONDS = 5 * 60 * 1000;
/** 이보다 긴 값은 해석하지 않고 거절한다. */
export const ALERT_MONITOR_CONFIRMATION_MAX_LENGTH = 128;

export type AlertMonitorAction = "add" | "edit" | "remove" | "restore";

export interface AlertMonitorConfirmationFields {
  /** 세션의 계정(ADMIN_USER) */
  account: string;
  /** epoch 밀리초 */
  issuedAt: number;
  action: AlertMonitorAction;
  /** 무엇을 바꾸는가 — 부르는 쪽이 정한 글 */
  subject: string;
  /** 확인 화면을 만들 때 알림 서버에 저장된 최신 판 번호 */
  baseRevision: number;
}

export type AlertMonitorConfirmationCheck =
  | { ok: true; issuedAt: number }
  /** malformed: 꼴이 아님 · mismatch: 서명이 맞지 않음(계정 · 동작 · 내용 · 판 번호 · 키가 다름, 미래 시각 포함) · expired: 서명은 맞으나 5분이 지났다 */
  | { ok: false; reason: "malformed" | "mismatch" | "expired" };

const ISSUED_AT_PATTERN = /^\d{1,16}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function sign(signingKey: string, fields: AlertMonitorConfirmationFields): string {
  const lines = [
    ALERT_MONITOR_CONFIRMATION_PURPOSE, ALERT_MONITOR_CONFIRMATION_VERSION, fields.account, String(fields.issuedAt),
    fields.action, String(fields.baseRevision), fields.subject,
  ];
  return createHmac("sha256", signingKey).update(lines.join("\n")).digest("base64url");
}

/** 빈 키 · 음수 시각이면 예외. */
export function issueAlertMonitorConfirmation(signingKey: string, fields: AlertMonitorConfirmationFields): string {
  if (signingKey.trim().length === 0) throw new Error("alert monitor confirmation signing key is empty");
  if (!Number.isSafeInteger(fields.issuedAt) || fields.issuedAt < 0) throw new Error("invalid issuedAt");
  return `${ALERT_MONITOR_CONFIRMATION_VERSION}.${fields.issuedAt}.${sign(signingKey, fields)}`;
}

export function verifyAlertMonitorConfirmation(
  token: unknown, signingKey: string, expected: Omit<AlertMonitorConfirmationFields, "issuedAt">, now: number,
): AlertMonitorConfirmationCheck {
  if (typeof token !== "string" || token.length === 0 || token.length > ALERT_MONITOR_CONFIRMATION_MAX_LENGTH) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [version, issuedAtText, signature] = parts;
  if (version !== ALERT_MONITOR_CONFIRMATION_VERSION || !ISSUED_AT_PATTERN.test(issuedAtText) || !SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, reason: "malformed" };
  }
  if (signingKey.trim().length === 0) return { ok: false, reason: "mismatch" };
  const issuedAt = Number(issuedAtText);
  const expectedSignature = Buffer.from(sign(signingKey, { ...expected, issuedAt }));
  const actualSignature = Buffer.from(signature);
  // 인코딩된 글자끼리 비교한다 — base64url 마지막 글자의 남는 비트만 바꾼 변조도 거절된다(다른 확인 값과 같은 방식)
  if (expectedSignature.length !== actualSignature.length || !timingSafeEqual(expectedSignature, actualSignature)) return { ok: false, reason: "mismatch" };
  if (issuedAt > now) return { ok: false, reason: "mismatch" };   // 시계가 거꾸로 — 통하는 창 밖
  if (now - issuedAt >= ALERT_MONITOR_CONFIRMATION_LIFETIME_MILLISECONDS) return { ok: false, reason: "expired" };
  return { ok: true, issuedAt };
}
