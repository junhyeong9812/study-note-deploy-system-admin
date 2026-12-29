/** 사람이 본 것과 누른 것을 잇는 서명 값 — `fp1`(이 글을 보낸다) · `fu1`(이대로 PR 을 만든다).
 * - `fp1.<시각>.<기준 커밋>.<표지>.<분석 ID>.<서명>` · `fu1.<시각>.<서명>`. HMAC-SHA256 이고 10분 동안만 통한다.
 * - 묶은 칸이 하나라도 다르거나, 값의 한 글자가 바뀌었거나, 다른 용도의 값이면 통하지 않는다.
 * - fp1 은 서명을 보기 전에(글을 다시 만들기 전에) 꼴과 시각을 먼저 본다. 꼴이 틀리면 거기서 끝난다.
 * 함수의 이름과 칸의 이름은 계약에 없다. 아래 TokenFunctions 한 곳에만 적었으므로 다르면 여기만 맞춘다. 용도 줄의 글과 잇는 법도 계약에 없어 서명의 고정 벡터는 두지 않는다. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueRedeployConfirmation } from "@/features/deploy-redeploy/lib/redeploy-confirmation";
import * as fixTokens from "@/features/incident-fix/lib/fix-tokens";
import { issueAnalysisPreviewToken } from "@/features/incident-analysis/lib/analysis-preview-token";

interface PreviewFields {
  incidentId: string;
  incidentSince: string | null;
  analysisRequestId: string;
  baseCommit: string;
  boundary: string;
  testPath: string;
  promptDigest: string;
  account: string;
}
interface UploadFields {
  incidentId: string;
  attemptId: string;
  fingerprint: string;
  account: string;
}
type Refused = { ok: false; reason: "malformed" | "mismatch" | "expired" };
type PreviewParts = Pick<PreviewFields, "analysisRequestId" | "baseCommit" | "boundary">;

interface TokenFunctions {
  issueFixPreviewToken(signingKey: string, fields: PreviewFields & { issuedAt: number }): string;
  /** 꼴과 시각만 본다 — 통과하면 값에 실린 칸을 돌려준다 */
  readFixPreviewToken(token: unknown, now: number): ({ ok: true } & PreviewParts) | Refused;
  verifyFixPreviewToken(token: unknown, signingKey: string, expected: PreviewFields, now: number): { ok: true } | Refused;
  issueFixUploadToken(signingKey: string, fields: UploadFields & { issuedAt: number }): string;
  verifyFixUploadToken(token: unknown, signingKey: string, expected: UploadFields, now: number): { ok: true } | Refused;
}
const tokens = fixTokens as unknown as TokenFunctions;

const KEY = "fake-signing-key-for-tests-only-0000000000";
const NOW = Date.UTC(2026, 11, 30, 6, 0, 0);
const TEN_MINUTES = 10 * 60 * 1000;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const PREVIEW: PreviewFields = {
  incidentId: "errors:llm", incidentSince: "2026-12-30T05:40:00.000Z", analysisRequestId: "adm-Ab_9-xyzXYZ0123456789abc",
  baseCommit: "0123456789abcdef0123456789abcdef01234567", boundary: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
  testPath: "wrapper/src/test/test_incident_0a1b2c3d4e5f.py", promptDigest: sha256("보낼 글"), account: "admin:tester",
};
const UPLOAD: UploadFields = { incidentId: "errors:llm", attemptId: "fix-Ab_9-xyzXYZ0123456789", fingerprint: sha256("올릴 내용"), account: "admin:tester" };

const issuePreview = (change: Partial<PreviewFields> = {}, issuedAt = NOW, key = KEY) => tokens.issueFixPreviewToken(key, { ...PREVIEW, ...change, issuedAt });
const issueUpload = (change: Partial<UploadFields> = {}, issuedAt = NOW, key = KEY) => tokens.issueFixUploadToken(key, { ...UPLOAD, ...change, issuedAt });

/** 서버가 하는 차례 그대로 — 꼴과 시각을 보고, 값에 실린 칸으로 글을 다시 만든 뒤 서명을 본다. */
function checkPreview(token: unknown, known: Partial<PreviewFields> = {}, now = NOW, key = KEY): { ok: true } | Refused {
  const read = tokens.readFixPreviewToken(token, now);
  if (!read.ok) return read;
  const { analysisRequestId, baseCommit, boundary } = read;
  return tokens.verifyFixPreviewToken(token, key, { ...PREVIEW, analysisRequestId, baseCommit, boundary, ...known }, now);
}
const checkUpload = (token: unknown, known: Partial<UploadFields> = {}, now = NOW, key = KEY) => tokens.verifyFixUploadToken(token, key, { ...UPLOAD, ...known }, now);

const withPart = (token: string, index: number, value: string) => token.split(".").map((part, position) => (position === index ? value : part)).join(".");
/** 자리마다 다른 글자 하나로 바꾼 값들. 마지막 글자는 base64url 의 남는 비트만 바꾼 것도 잡도록 모든 글자로 바꾼다. */
function singleCharacterChanges(token: string): string[] {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const changes = Array.from(token, (character, index) => `${token.slice(0, index)}${character === "1" ? "2" : "1"}${token.slice(index + 1)}`);
  for (const character of alphabet) if (!token.endsWith(character)) changes.push(token.slice(0, -1) + character);
  return changes;
}

describe("fp1 — 이 글을 보낸다", () => {
  it("꼴 — 점으로 나눈 여섯 칸", () => {
    const parts = issuePreview().split(".");
    expect(parts.slice(0, 5)).toEqual(["fp1", String(NOW), PREVIEW.baseCommit, PREVIEW.boundary, PREVIEW.analysisRequestId]);
    expect(parts[5]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(parts).toHaveLength(6);
  });

  it("먼저 보는 단계가 값에 실린 칸을 돌려주고, 묶은 것이 모두 같으면 통한다", () => {
    expect(tokens.readFixPreviewToken(issuePreview(), NOW)).toMatchObject({
      ok: true, baseCommit: PREVIEW.baseCommit, boundary: PREVIEW.boundary, analysisRequestId: PREVIEW.analysisRequestId,
    });
    expect(checkPreview(issuePreview())).toMatchObject({ ok: true });
    expect(checkPreview(issuePreview({ incidentSince: null }), { incidentSince: null })).toMatchObject({ ok: true });
  });

  it.each([
    ["문제", { incidentId: "errors:front" }],
    ["since", { incidentSince: "2026-12-30T05:40:00.001Z" }],
    ["since 가 없음", { incidentSince: null }],
    ["새 테스트 경로", { testPath: "wrapper/src/test/test_incident_0a1b2c3d4e5f_2.py" }],
    ["프롬프트", { promptDigest: sha256("보낼 글 ") }],
    ["계정", { account: "admin:other" }],
    ["분석 ID", { analysisRequestId: "adm-other" }],
    ["기준 커밋", { baseCommit: "f".repeat(40) }],
    ["표지", { boundary: "f".repeat(32) }],
  ] as [string, Partial<PreviewFields>][])("%s이(가) 다르면 mismatch", (_label, change) => {
    expect(checkPreview(issuePreview(), change)).toEqual({ ok: false, reason: "mismatch" });
    expect(checkPreview(issuePreview(change), PREVIEW)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("since 의 없음 · 빈 글 · `-` 는 서로 다르다", () => {
    const values = [null, "", "-"];
    for (const issued of values) for (const known of values) {
      expect(checkPreview(issuePreview({ incidentSince: issued }), { incidentSince: known }).ok, `${issued} → ${known}`).toBe(issued === known);
    }
  });

  it.each([
    ["시각", 1, String(NOW - 1)], ["기준 커밋", 2, "f".repeat(40)], ["표지", 3, "f".repeat(32)], ["분석 ID", 4, "adm-other"],
  ] as [string, number, string][])("값 안의 %s 칸만 갈아 끼우면 mismatch — 값에 실린 칸으로 다시 만들어도", (_label, index, value) => {
    expect(checkPreview(withPart(issuePreview(), index, value))).toEqual({ ok: false, reason: "mismatch" });
  });

  it("어느 자리의 한 글자를 바꿔도 통하지 않는다", () => {
    const changes = singleCharacterChanges(issuePreview());
    expect(changes.length).toBeGreaterThan(150);
    for (const changed of changes) expect(checkPreview(changed).ok, changed).toBe(false);
  });

  it.each([
    ["기준 커밋이 39자", 2, "a".repeat(39)], ["기준 커밋이 41자", 2, "a".repeat(41)], ["기준 커밋이 대문자", 2, "A".repeat(40)], ["기준 커밋이 16진이 아님", 2, "g".repeat(40)],
    ["기준 커밋 자리에 경로", 2, "/".repeat(40)], ["기준 커밋 끝에 줄바꿈", 2, `${"a".repeat(40)}\n`],
    ["표지가 31자", 3, "a".repeat(31)], ["표지가 33자", 3, "a".repeat(33)], ["표지가 16진이 아님", 3, "z".repeat(32)], ["표지가 빔", 3, ""],
    ["분석 ID 가 빔", 4, ""], ["분석 ID 에 줄바꿈", 4, "adm-a\nb"], ["서명이 42자", 5, "a".repeat(42)], ["서명이 44자", 5, "a".repeat(44)],
    ["시각이 숫자가 아님", 1, "now"], ["시각이 빔", 1, ""], ["시각이 음수", 1, "-1"], ["옛 판", 0, "fp0"], ["올리기의 판", 0, "fu1"],
  ] as [string, number, string][])("%s이면 먼저 보는 단계에서 malformed — GitHub 을 부르기 전이다", (_label, index, value) => {
    expect(tokens.readFixPreviewToken(withPart(issuePreview(), index, value), NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it.each([undefined, null, 1, "", ".", ".....", ["fp1"], {}, "가".repeat(100_000)])("글이 아니거나 꼴이 아니면 malformed (%#)", (value) => {
    expect(tokens.readFixPreviewToken(value, NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("칸이 하나 많거나 적으면 malformed", () => {
    expect(tokens.readFixPreviewToken(`${issuePreview()}.x`, NOW)).toEqual({ ok: false, reason: "malformed" });
    expect(tokens.readFixPreviewToken(issuePreview().split(".").slice(0, 5).join("."), NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("10분에서 1밀리초 모자라면 통하고, 10분이면 먼저 보는 단계에서 expired 다", () => {
    expect(checkPreview(issuePreview(), {}, NOW + TEN_MINUTES - 1)).toMatchObject({ ok: true });
    expect(tokens.readFixPreviewToken(issuePreview(), NOW + TEN_MINUTES)).toEqual({ ok: false, reason: "expired" });
  });

  it("서명을 보는 단계만 불러도 만료된 값은 통하지 않는다", () => {
    expect(tokens.verifyFixPreviewToken(issuePreview(), KEY, PREVIEW, NOW + TEN_MINUTES).ok).toBe(false);
  });

  it("앞날의 시각은 통하지 않는다", () => {
    expect(checkPreview(issuePreview({}, NOW + 1)).ok).toBe(false);
  });
});

describe("fu1 — 이대로 PR 을 만든다", () => {
  it("꼴 — 점으로 나눈 세 칸이고 지문은 실리지 않는다", () => {
    expect(issueUpload()).toMatch(new RegExp(`^fu1\\.${NOW}\\.[A-Za-z0-9_-]{43}$`));
  });

  it("묶은 것이 모두 같으면 통한다", () => {
    expect(checkUpload(issueUpload())).toMatchObject({ ok: true });
  });

  it.each([
    ["문제", { incidentId: "errors:front" }],
    ["시도 ID", { attemptId: "fix-other" }],
    ["지문(내용 한 글자)", { fingerprint: sha256("올릴 내용.") }],
    ["지문의 뒤쪽 한 글자(브랜치에 드는 앞 8자는 같다)", { fingerprint: `${UPLOAD.fingerprint.slice(0, 63)}${UPLOAD.fingerprint.endsWith("0") ? "1" : "0"}` }],
    ["계정", { account: "admin:other" }],
  ] as [string, Partial<UploadFields>][])("%s이(가) 다르면 mismatch", (_label, change) => {
    expect(checkUpload(issueUpload(), change)).toEqual({ ok: false, reason: "mismatch" });
    expect(checkUpload(issueUpload(change))).toEqual({ ok: false, reason: "mismatch" });
  });

  it("어느 자리의 한 글자를 바꿔도 통하지 않는다", () => {
    const changes = singleCharacterChanges(issueUpload());
    expect(changes.length).toBeGreaterThan(100);
    for (const changed of changes) expect(checkUpload(changed).ok, changed).toBe(false);
  });

  it("시각만 새로 적어 늘리지 못한다", () => {
    const later = NOW + TEN_MINUTES;
    expect(checkUpload(withPart(issueUpload(), 1, String(later)), {}, later)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("10분에서 1밀리초 모자라면 통하고 10분이면 expired, 앞날의 시각은 통하지 않는다", () => {
    expect(checkUpload(issueUpload(), {}, NOW + TEN_MINUTES - 1)).toMatchObject({ ok: true });
    expect(checkUpload(issueUpload(), {}, NOW + TEN_MINUTES)).toEqual({ ok: false, reason: "expired" });
    expect(checkUpload(issueUpload({}, NOW + 1)).ok).toBe(false);
  });

  it.each([undefined, null, 1, "", "..", ["fu1"], {}, "가".repeat(100_000)])("글이 아니거나 꼴이 아니면 malformed (%#)", (value) => {
    expect(checkUpload(value)).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("다른 용도로 쓰지 못한다", () => {
  it("보내기의 값으로 올리지 못하고 올리기의 값으로 보내지 못한다", () => {
    expect(checkUpload(issuePreview()).ok).toBe(false);
    expect(checkPreview(issueUpload()).ok).toBe(false);
  });

  it("머리와 칸 수를 맞춰 서명만 옮겨 붙여도 통하지 않는다", () => {
    const previewSignature = issuePreview().split(".")[5];
    const uploadSignature = issueUpload().split(".")[2];
    expect(checkUpload(withPart(issueUpload(), 2, previewSignature))).toEqual({ ok: false, reason: "mismatch" });
    expect(checkPreview(withPart(issuePreview(), 5, uploadSignature))).toEqual({ ok: false, reason: "mismatch" });
  });

  it("같은 키로 만든 분석의 미리보기 값과 재배포의 확인 값의 서명도 통하지 않는다", () => {
    const analysis = issueAnalysisPreviewToken(KEY, {
      incidentId: PREVIEW.incidentId, promptDigest: PREVIEW.promptDigest, issuedAt: NOW, account: PREVIEW.account, incidentSince: PREVIEW.incidentSince,
    });
    const redeploy = issueRedeployConfirmation(KEY, {
      service: "llm", commitSha: PREVIEW.baseCommit, account: PREVIEW.account, issuedAt: NOW, requestId: "adm-test",
    });
    for (const token of [analysis, redeploy]) {
      const signature = token.split(".").at(-1)!;
      expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(checkPreview(token).ok).toBe(false);
      expect(checkUpload(token).ok).toBe(false);
      expect(checkPreview(withPart(issuePreview(), 5, signature)).ok).toBe(false);
      expect(checkUpload(withPart(issueUpload(), 2, signature)).ok).toBe(false);
    }
  });
});

describe("키", () => {
  it("다른 키로 만든 값은 mismatch", () => {
    expect(checkPreview(issuePreview({}, NOW, `${KEY}1`))).toEqual({ ok: false, reason: "mismatch" });
    expect(checkUpload(issueUpload({}, NOW, `${KEY}1`))).toEqual({ ok: false, reason: "mismatch" });
  });

  it.each(["", "   "])("빈 키(%j)로는 만들지 못하고, 빈 키로 보면 통하지 않는다", (key) => {
    expect(() => issuePreview({}, NOW, key)).toThrow();
    expect(() => issueUpload({}, NOW, key)).toThrow();
    expect(checkPreview(issuePreview(), {}, NOW, key).ok).toBe(false);
    expect(checkUpload(issueUpload(), {}, NOW, key).ok).toBe(false);
  });
});
