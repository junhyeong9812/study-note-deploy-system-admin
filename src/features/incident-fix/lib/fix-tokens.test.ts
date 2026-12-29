/** 보내기(fp1) · 올리기(fu1)의 서명 값 — 묶은 칸이 하나라도 다르면 통하지 않는다. */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  FIX_TOKEN_LIFETIME_MILLISECONDS, issueFixPreviewToken, issueFixUploadToken, readFixPreviewToken, verifyFixPreviewToken, verifyFixUploadToken,
} from "@/features/incident-fix/lib/fix-tokens";
import { TEST_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const KEY = "fake-signing-key-for-tests-only-0000000000";
const NOW = Date.UTC(2026, 11, 30, 6, 0, 0);
const contents = { baseCommit: "a".repeat(40), boundary: "b".repeat(32), analysisRequestId: "adm-Analysis_1" };
const preview = { ...contents, incidentId: "errors:llm", incidentSince: null as string | null, testPath: TEST_PATH, promptDigest: "c".repeat(64), account: "admin" };
const upload = { incidentId: "errors:llm", requestId: "fix-attempt_1", fingerprint: "d".repeat(64), account: "admin" };
const malformed = { ok: false, reason: "malformed" };
const mismatch = { ok: false, reason: "mismatch" };
const expired = { ok: false, reason: "expired" };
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

  it("10분 안에서만 통한다 — 앞선 시각은 우리가 만든 것이 아니다", () => {
    for (const check of [(now: number) => readFixPreviewToken(issue(), now), (now: number) => verifyFixPreviewToken(issue(), KEY, preview, now)]) {
      expect(check(NOW + FIX_TOKEN_LIFETIME_MILLISECONDS - 1)).toMatchObject({ ok: true });
      expect(check(NOW + FIX_TOKEN_LIFETIME_MILLISECONDS)).toEqual(expired);
      expect(check(NOW - 1)).toEqual(mismatch);
    }
    expect(FIX_TOKEN_LIFETIME_MILLISECONDS).toBe(600_000);
  });

  it.each([
    ["문제", { incidentId: "errors:front" }], ["since", { incidentSince: "" }], ["분석 ID", { analysisRequestId: "adm-other" }], ["기준 커밋", { baseCommit: "e".repeat(40) }],
    ["표지", { boundary: "e".repeat(32) }], ["새 테스트 경로", { testPath: TEST_PATH.replace(".py", "_2.py") }], ["프롬프트", { promptDigest: "e".repeat(64) }], ["계정", { account: "other" }],
  ])("%s 이(가) 다르면 mismatch", (_label, change) => {
    expect(verifyFixPreviewToken(issue(), KEY, { ...preview, ...change }, NOW)).toEqual(mismatch);
  });

  it("값에 실린 칸만 바꿔 끼워도 mismatch — 부르는 쪽이 원래 값을 기대해도 같다", () => {
    const swapped = issue().replace(contents.baseCommit, "e".repeat(40));
    expect(verifyFixPreviewToken(swapped, KEY, preview, NOW)).toEqual(mismatch);
    expect(verifyFixPreviewToken(swapped, KEY, { ...preview, baseCommit: "e".repeat(40) }, NOW)).toEqual(mismatch);
  });

  it("서명의 끝 글자 · 다른 키 · 빈 키 → mismatch", () => {
    expect(verifyFixPreviewToken(withOtherEnd(issue()), KEY, preview, NOW)).toEqual(mismatch);
    expect(verifyFixPreviewToken(issue(), `${KEY}x`, preview, NOW)).toEqual(mismatch);
    expect(verifyFixPreviewToken(issue(), "", preview, NOW)).toEqual(mismatch);
  });

  it.each([
    ["없음", undefined], ["배열", [issue()]], ["빈 글", ""], ["다른 판", issue().replace("fp1", "fp2")], ["짧은 커밋", issue().replace("a".repeat(40), "a".repeat(39))],
    ["대문자 커밋", issue().replace("a".repeat(40), "A".repeat(40))], ["긴 표지", issue().replace("b".repeat(32), "b".repeat(33))], ["빈 분석 ID", issue().replace("adm-Analysis_1", "")],
    ["분석 ID 의 빗금", issue().replace("adm-Analysis_1", "adm/x")], ["끝의 줄바꿈", `${issue()}\n`], ["칸이 더 있음", `${issue()}.x`], ["짧은 서명", issue().slice(0, -1)],
  ])("꼴이 아님(%s) → malformed", (_label, token) => {
    expect(readFixPreviewToken(token, NOW)).toEqual(malformed);
    expect(verifyFixPreviewToken(token, KEY, preview, NOW)).toEqual(malformed);
  });

  it.each([["점이 든 분석 ID", { analysisRequestId: "a.b" }], ["짧은 커밋", { baseCommit: "abc" }], ["틀린 표지", { boundary: "x" }], ["음수 시각", { issuedAt: -1 }]])(
    "되읽지 못할 값은 만들지 않는다 — %s", (_label, change) => {
      expect(() => issue(change)).toThrow();
    });

  it("빈 키로는 만들지 않는다", () => {
    expect(() => issueFixPreviewToken(" ", { ...preview, issuedAt: NOW })).toThrow();
    expect(() => issueFixUploadToken("", { ...upload, issuedAt: NOW })).toThrow();
  });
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

  it.each([
    ["문제", { incidentId: "errors:front" }], ["시도 ID", { requestId: "fix-other" }], ["지문", { fingerprint: "e".repeat(64) }], ["계정", { account: "other" }],
  ])("%s 이(가) 다르면 mismatch", (_label, change) => {
    expect(verifyFixUploadToken(token, KEY, { ...upload, ...change }, NOW)).toEqual(mismatch);
  });

  it("10분이 지나면 expired · 앞선 시각 · 시각만 바꿈 · 끝 글자 · 빈 키 → mismatch", () => {
    expect(verifyFixUploadToken(token, KEY, upload, NOW + FIX_TOKEN_LIFETIME_MILLISECONDS - 1)).toEqual({ ok: true });
    expect(verifyFixUploadToken(token, KEY, upload, NOW + FIX_TOKEN_LIFETIME_MILLISECONDS)).toEqual(expired);
    expect(verifyFixUploadToken(token, KEY, upload, NOW - 1)).toEqual(mismatch);
    expect(verifyFixUploadToken(token.replace(String(NOW), String(NOW - 1)), KEY, upload, NOW)).toEqual(mismatch);
    expect(verifyFixUploadToken(withOtherEnd(token), KEY, upload, NOW)).toEqual(mismatch);
    expect(verifyFixUploadToken(token, "", upload, NOW)).toEqual(mismatch);
  });

  it("보내기 값은 올리기에 통하지 않는다", () => {
    const previewToken = issueFixPreviewToken(KEY, { ...preview, issuedAt: NOW });
    expect(verifyFixUploadToken(previewToken, KEY, upload, NOW)).toEqual(malformed);
    expect(verifyFixUploadToken(`fu1.${NOW}.${previewToken.split(".")[5]}`, KEY, upload, NOW)).toEqual(mismatch);
    expect(verifyFixUploadToken(`${token}\n`, KEY, upload, NOW)).toEqual(malformed);
  });
});
