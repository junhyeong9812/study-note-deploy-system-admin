/** 감시 대상 편집의 확인 값(명세 ⑦ "A3 의 계약" — "확인 값(지금 다른 쓰기 동작과 같은 꼴 — 동작 · 내용 · 그때의 최신 판 번호에 묶인 5분짜리)").
 * 재배포(rc1) · 상한(cc1)의 확인 값과 같은 방식: HMAC-SHA256(세션 서명 키) · 용도 줄이 서명에 들어 서로 바꿔 끼워지지 않는다 · 5분 · 상태 없음.
 * 꼴: `am1.<만든 시각(epoch 밀리초)>.<서명(base64url 43자)>` — 내용 · 계정은 싣지 않는다(서명에만 든다).
 * 묶이는 것: 계정 · 동작(add · edit · remove · restore) · 내용(subject — 부르는 쪽이 정한 글) · 그때의 최신 판 번호(baseRevision). 하나라도 다르면 mismatch.
 * 구현이 없으면 사례마다 import 가 실패한다(다른 파일의 사례는 그대로 돈다). */
import { describe, expect, it } from "vitest";
import { FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";

type Action = "add" | "edit" | "remove" | "restore";
interface Fields { account: string; issuedAt: number; action: Action; subject: string; baseRevision: number }
type Check = { ok: true; issuedAt: number } | { ok: false; reason: "malformed" | "mismatch" | "expired" };
interface ConfirmationModule {
  ALERT_MONITOR_CONFIRMATION_VERSION: string;
  ALERT_MONITOR_CONFIRMATION_LIFETIME_MILLISECONDS: number;
  issueAlertMonitorConfirmation: (signingKey: string, fields: Fields) => string;
  verifyAlertMonitorConfirmation: (token: unknown, signingKey: string, expected: Omit<Fields, "issuedAt">, now: number) => Check;
}

async function confirmationModule(): Promise<ConfirmationModule> {
  return (await import("@/features/alert-settings/lib/alert-monitor-confirmation")) as unknown as ConfirmationModule;
}

const ISSUED_AT = Date.UTC(2026, 11, 10, 5, 0, 0);
const FIELDS: Fields = { account: "fake-admin-id-zq", issuedAt: ISSUED_AT, action: "add", subject: "llm-new\nMONITOR_LLM_URL\n/health\nstatus", baseRevision: 3 };
const { issuedAt: _issuedAt, ...EXPECTED } = FIELDS;

describe("꼴 · 상수", () => {
  it("am1.<만든 시각>.<서명 43자> · 5분", async () => {
    const module = await confirmationModule();
    expect(module.ALERT_MONITOR_CONFIRMATION_VERSION).toBe("am1");
    expect(module.ALERT_MONITOR_CONFIRMATION_LIFETIME_MILLISECONDS).toBe(300_000);
    const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
    expect(token).toMatch(new RegExp(`^am1\\.${ISSUED_AT}\\.[A-Za-z0-9_-]{43}$`));
  });

  it("값에 계정 · 내용 · 판 번호가 글로 실리지 않는다(서명에만 든다)", async () => {
    const module = await confirmationModule();
    const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
    for (const word of ["fake-admin-id-zq", "llm-new", "MONITOR_LLM_URL", "add"]) expect(token).not.toContain(word);
  });

  it("빈 서명 키로는 만들지 않는다(예외)", async () => {
    const module = await confirmationModule();
    expect(() => module.issueAlertMonitorConfirmation("   ", FIELDS)).toThrow();
  });
});

describe("통하는 때 — 0 <= 지금 - 만든 시각 < 5분", () => {
  it("같은 묶음이면 만든 때 · 4분 59.999초 뒤에 통한다 / 5분 뒤는 expired", async () => {
    const module = await confirmationModule();
    const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
    expect(module.verifyAlertMonitorConfirmation(token, FAKE_SIGNING_KEY, EXPECTED, ISSUED_AT)).toEqual({ ok: true, issuedAt: ISSUED_AT });
    expect(module.verifyAlertMonitorConfirmation(token, FAKE_SIGNING_KEY, EXPECTED, ISSUED_AT + 299_999)).toEqual({ ok: true, issuedAt: ISSUED_AT });
    expect(module.verifyAlertMonitorConfirmation(token, FAKE_SIGNING_KEY, EXPECTED, ISSUED_AT + 300_000)).toEqual({ ok: false, reason: "expired" });
  });

  it("만든 시각이 지금보다 뒤(시계가 거꾸로)면 mismatch", async () => {
    const module = await confirmationModule();
    const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
    expect(module.verifyAlertMonitorConfirmation(token, FAKE_SIGNING_KEY, EXPECTED, ISSUED_AT - 1)).toEqual({ ok: false, reason: "mismatch" });
  });
});

describe("묶임 — 계정 · 동작 · 내용 · 판 번호 · 키 가운데 하나라도 다르면 mismatch", () => {
  const variants: [string, Partial<Omit<Fields, "issuedAt">>][] = [
    ["다른 계정", { account: "fake-other-admin" }],
    ["다른 동작(더하기의 확인 값으로 고치기)", { action: "edit" }],
    ["다른 동작(빼기 ↔ 되돌리기)", { action: "remove" }],
    ["다른 내용(경로 한 글자)", { subject: "llm-new\nMONITOR_LLM_URL\n/healtH\nstatus" }],
    ["다른 판 번호(3 → 2)", { baseRevision: 2 }],
    ["다른 판 번호(3 → 4)", { baseRevision: 4 }],
  ];
  for (const [label, change] of variants) {
    it(label, async () => {
      const module = await confirmationModule();
      const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
      expect(module.verifyAlertMonitorConfirmation(token, FAKE_SIGNING_KEY, { ...EXPECTED, ...change }, ISSUED_AT + 1_000)).toEqual({ ok: false, reason: "mismatch" });
    });
  }

  it("다른 키 · 빈 키 → mismatch", async () => {
    const module = await confirmationModule();
    const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
    expect(module.verifyAlertMonitorConfirmation(token, "fake-other-signing-key-for-tests-0000000000", EXPECTED, ISSUED_AT)).toEqual({ ok: false, reason: "mismatch" });
    expect(module.verifyAlertMonitorConfirmation(token, "", EXPECTED, ISSUED_AT)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("만든 시각을 바꿔 쓰면(5분을 늘리려고) mismatch", async () => {
    const module = await confirmationModule();
    const token = module.issueAlertMonitorConfirmation(FAKE_SIGNING_KEY, FIELDS);
    const forged = token.replace(`.${ISSUED_AT}.`, `.${ISSUED_AT + 600_000}.`);
    expect(module.verifyAlertMonitorConfirmation(forged, FAKE_SIGNING_KEY, EXPECTED, ISSUED_AT + 700_000)).toEqual({ ok: false, reason: "mismatch" });
  });
});

describe("꼴이 아닌 값 → malformed(서명을 보기 전에)", () => {
  it.each([
    ["글이 아님", 12345],
    ["빈 값", ""],
    ["너무 김", `am1.${ISSUED_AT}.${"A".repeat(600)}`],
    ["조각 수", `am1.${ISSUED_AT}`],
    ["시각이 수가 아님", "am1.abc.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["서명 길이", `am1.${ISSUED_AT}.AAAA`],
    ["상한의 확인 값(cc1) 바꿔 끼우기", `cc1.${ISSUED_AT}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`],
    ["재배포의 확인 값(rc1) 바꿔 끼우기", `rc1.adm-x.${ISSUED_AT}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`],
  ] as [string, unknown][])("%s", async (_label, token) => {
    const module = await confirmationModule();
    expect(module.verifyAlertMonitorConfirmation(token, FAKE_SIGNING_KEY, EXPECTED, ISSUED_AT)).toEqual({ ok: false, reason: "malformed" });
  });
});
