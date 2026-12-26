/** 확인 값(ac1) — 묶은 칸이 하나라도 다르면 통하지 않는다 · 5분. */
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_CONFIRMATION_LIFETIME_MILLISECONDS, issueAccountConfirmation, verifyAccountConfirmation, type AccountConfirmationSubject,
} from "@/features/accounts/lib/account-change-confirmation";
import { issueClaudeLimitsConfirmation } from "@/features/claude-usage/lib/claude-limits-confirmation";
import { FAKE_ADMIN_ID, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";

const ISSUED_AT = Date.UTC(2026, 11, 26, 3, 0, 0);
const SUBJECT: AccountConfirmationSubject = {
  adminAccount: FAKE_ADMIN_ID, accountId: 11, action: "delete", status: "suspended", statusChangedAt: "2026-12-24T02:00:00Z",
};
const token = issueAccountConfirmation(FAKE_SIGNING_KEY, SUBJECT, ISSUED_AT);
const verify = (overrides: Partial<AccountConfirmationSubject> = {}, now = ISSUED_AT + 1000, value = token, key = FAKE_SIGNING_KEY) =>
  verifyAccountConfirmation(value, key, { ...SUBJECT, ...overrides }, now);

describe("확인 값", () => {
  it("같은 것을 5분 안에 확인하면 통한다 · 묶은 값은 싣지 않는다", () => {
    expect(verify()).toEqual({ ok: true });
    expect(token).toMatch(/^ac1\.\d+\.[A-Za-z0-9_-]{43}$/);
  });

  it.each([
    ["계정 번호", { accountId: 12 }],
    ["바꿀 일", { action: "resume" }],
    ["본 상태", { status: "approved" }],
    ["그 상태가 된 시각", { statusChangedAt: "2026-12-26T02:59:59Z" }],
    ["주인 계정", { adminAccount: "other-admin" }],
  ] as [string, Partial<AccountConfirmationSubject>][])("%s 이(가) 다르면 mismatch", (_label, overrides) => {
    expect(verify(overrides)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("만든 시각을 고쳐 수명을 늘리지 못한다", () => {
    const later = token.replace(String(ISSUED_AT), String(ISSUED_AT + 60_000));
    expect(verify({}, ISSUED_AT + 61_000, later)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("5분 직전은 통하고 5분이면 expired · 만든 시각보다 앞이면 mismatch", () => {
    expect(verify({}, ISSUED_AT + ACCOUNT_CONFIRMATION_LIFETIME_MILLISECONDS - 1)).toEqual({ ok: true });
    expect(verify({}, ISSUED_AT + ACCOUNT_CONFIRMATION_LIFETIME_MILLISECONDS)).toEqual({ ok: false, reason: "expired" });
    expect(verify({}, ISSUED_AT - 1)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("다른 키 · 빈 키는 통하지 않는다 · 빈 키로는 만들지 않는다", () => {
    expect(verify({}, ISSUED_AT, token, "fake-other-signing-key-for-tests-0000000000")).toEqual({ ok: false, reason: "mismatch" });
    expect(verify({}, ISSUED_AT, token, "")).toEqual({ ok: false, reason: "mismatch" });
    expect(() => issueAccountConfirmation(" ", SUBJECT, ISSUED_AT)).toThrow();
  });

  it("꼴이 아니면 malformed — Claude 상한의 확인 값도", () => {
    const limits = { enabled: true, total: { perDay: 1, perHour: 1 }, purposes: {} };
    const other = issueClaudeLimitsConfirmation(FAKE_SIGNING_KEY, { account: FAKE_ADMIN_ID, issuedAt: ISSUED_AT, beforeChangedAt: null, before: limits, after: limits });
    for (const value of ["", "x", `${token}.x`, `${token}A`, token.replace("ac1", "ac2"), other, "a".repeat(200)]) {
      expect(verify({}, ISSUED_AT, value), value).toEqual({ ok: false, reason: "malformed" });
    }
  });
});
