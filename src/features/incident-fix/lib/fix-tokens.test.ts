/** 서명 값의 세부 — 서명이 묶는 줄의 차례 · 빈 키 · 되읽지 못할 칸. 통하고 통하지 않는 때는 fix-tokens.contract.test.ts 가 본다. */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  issueFixPreviewToken, issueFixUploadToken, readFixPreviewToken, verifyFixPreviewToken, verifyFixUploadToken,
} from "@/features/incident-fix/lib/fix-tokens";
import { TEST_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const KEY = "fake-signing-key-for-tests-only-0000000000";
const NOW = Date.UTC(2026, 11, 30, 6, 0, 0);
const contents = { baseCommit: "a".repeat(40), boundary: "b".repeat(32), analysisRequestId: "adm-Analysis_1" };
const preview = { ...contents, incidentId: "errors:llm", incidentSince: null as string | null, testPath: TEST_PATH, promptDigest: "c".repeat(64), account: "admin" };
const upload = { incidentId: "errors:llm", requestId: "fix-attempt_1", fingerprint: "d".repeat(64), account: "admin" };
const mismatch = { ok: false, reason: "mismatch" };
const hmac = (lines: string[], key = KEY) => createHmac("sha256", key).update(lines.join("\n")).digest("base64url");
const withOtherEnd = (token: string) => `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;

describe("fp1", () => {
  const issue = (change = {}) => issueFixPreviewToken(KEY, { ...preview, issuedAt: NOW, ...change });

  it("꼴과 서명이 묶는 줄", () => {
    const signature = hmac([
      "incident-fix-preview", "fp1", "errors:llm", "-", contents.analysisRequestId, contents.baseCommit, contents.boundary, TEST_PATH, preview.promptDigest, String(NOW), "admin",
    ]);
    expect(issue()).toBe(`fp1.${NOW}.${contents.baseCommit}.${contents.boundary}.${contents.analysisRequestId}.${signature}`);
  });

  it("서명을 보기 전에 꼴과 시각만으로 글을 다시 만들 칸을 읽는다", () => {
    expect(readFixPreviewToken(issue(), NOW)).toEqual({ ok: true, issuedAt: NOW, ...contents });
    expect(readFixPreviewToken(withOtherEnd(issue()), NOW)).toMatchObject({ ok: true });
  });

  it("앞선 시각은 만료가 아니라 mismatch 다 — 우리가 만든 것이 아니다", () => {
    expect(readFixPreviewToken(issue(), NOW - 1)).toEqual(mismatch);
    expect(verifyFixPreviewToken(issue(), KEY, preview, NOW - 1)).toEqual(mismatch);
  });

  it("값에 실린 칸만 바꿔 끼워도 mismatch — 부르는 쪽이 원래 값을 기대해도 같다", () => {
    const swapped = issue().replace(contents.baseCommit, "e".repeat(40));
    expect(verifyFixPreviewToken(swapped, KEY, preview, NOW)).toEqual(mismatch);
    expect(verifyFixPreviewToken(swapped, KEY, { ...preview, baseCommit: "e".repeat(40) }, NOW)).toEqual(mismatch);
  });

  it.each([["점이 든 분석 ID", { analysisRequestId: "a.b" }], ["짧은 커밋", { baseCommit: "abc" }], ["틀린 표지", { boundary: "x" }], ["음수 시각", { issuedAt: -1 }]])(
    "되읽지 못할 값은 만들지 않는다 — %s", (_label, change) => {
      expect(() => issue(change)).toThrow();
    });
});

it.each(["0", "00", "000"])("시각 앞에 %s 을 붙이면 malformed — 값 하나를 여러 번 쓰지 못한다", (zeros) => {
  const padded = (token: string) => token.replace(`.${NOW}.`, `.${zeros}${NOW}.`);
  const previewToken = padded(issueFixPreviewToken(KEY, { ...preview, issuedAt: NOW }));
  expect(readFixPreviewToken(previewToken, NOW)).toEqual({ ok: false, reason: "malformed" });
  expect(verifyFixPreviewToken(previewToken, KEY, preview, NOW)).toEqual({ ok: false, reason: "malformed" });
  expect(verifyFixUploadToken(padded(issueFixUploadToken(KEY, { ...upload, issuedAt: NOW })), KEY, upload, NOW)).toEqual({ ok: false, reason: "malformed" });
});

it("키가 비어 있으면 빈 키로 만든 서명도 통하지 않는다 — 누구나 만들 수 있는 값이다", () => {
  const previewLines = ["incident-fix-preview", "fp1", "errors:llm", "-", contents.analysisRequestId, contents.baseCommit, contents.boundary, TEST_PATH, preview.promptDigest, String(NOW), "admin"];
  const forgedPreview = `fp1.${NOW}.${contents.baseCommit}.${contents.boundary}.${contents.analysisRequestId}.${hmac(previewLines, "")}`;
  expect(verifyFixPreviewToken(forgedPreview, "", preview, NOW)).toEqual(mismatch);
  const forgedUpload = `fu1.${NOW}.${hmac(["incident-fix-upload", "fu1", "errors:llm", upload.requestId, upload.fingerprint, String(NOW), "admin"], "")}`;
  expect(verifyFixUploadToken(forgedUpload, "", upload, NOW)).toEqual(mismatch);
});

describe("fu1", () => {
  const token = issueFixUploadToken(KEY, { ...upload, issuedAt: NOW });

  it("꼴과 서명이 묶는 줄", () => {
    expect(token).toBe(`fu1.${NOW}.${hmac(["incident-fix-upload", "fu1", "errors:llm", upload.requestId, upload.fingerprint, String(NOW), "admin"])}`);
    expect(verifyFixUploadToken(token, KEY, upload, NOW)).toEqual({ ok: true });
  });

  it("앞선 시각은 만료가 아니라 mismatch 다", () => {
    expect(verifyFixUploadToken(token, KEY, upload, NOW - 1)).toEqual(mismatch);
  });
});
