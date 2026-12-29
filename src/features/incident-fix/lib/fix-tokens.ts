/** 사람의 두 번 누름을 잇는 서명 값(순수 — 키와 지금은 부르는 쪽이 준다). 분석의 미리보기 값(ap2 — analysis-preview-token.ts)과 같은 방식이다.
 * - 보내기 `fp1.<시각>.<기준 커밋>.<표지>.<분석 ID>.<서명>`: 서명은 프롬프트의 해시까지 묶는다. 그 해시는 GitHub 을 읽어 글을 다시 만들어야 나오므로
 *   꼴과 시각은 readFixPreviewToken 으로 먼저 보고, 서명은 읽기가 끝난 뒤 verifyFixPreviewToken 으로 본다.
 * - 올리기 `fu1.<시각>.<서명>`: 서명은 올라갈 내용의 지문을 묶는다.
 * 서명 = HMAC-SHA256(세션 서명 키, 용도 · 판 · 묶는 칸들을 "\n" 으로 이은 글)의 base64url. 용도 줄이 달라 다른 서명 값과 바꿔 끼워지지 않는다.
 * 통하는 때: 0 <= 지금 - 만든 시각 < FIX_TOKEN_LIFETIME_MILLISECONDS. 한 번만 쓰게 하는 것은 부르는 쪽이다. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { sinceField } from "@/features/incident-analysis/lib/analysis-preview-token";

export const FIX_PREVIEW_PURPOSE = "incident-fix-preview";
export const FIX_PREVIEW_TOKEN_VERSION = "fp1";
export const FIX_UPLOAD_PURPOSE = "incident-fix-upload";
export const FIX_UPLOAD_TOKEN_VERSION = "fu1";
export const FIX_TOKEN_LIFETIME_MILLISECONDS = 10 * 60 * 1000;

/** 값 자체에 실리는 칸 — 글을 다시 만드는 데 쓴다. 서명을 보기 전에는 믿지 않는다. */
export interface FixPreviewTokenContents {
  baseCommit: string;
  boundary: string;
  analysisRequestId: string;
}

export interface FixPreviewTokenFields extends FixPreviewTokenContents {
  incidentId: string;
  /** 그 문제의 "언제부터"(없으면 null) */
  incidentSince: string | null;
  testPath: string;
  /** analysisPromptDigest(prompt) */
  promptDigest: string;
  issuedAt: number;
  account: string;
}

export interface FixUploadTokenFields {
  incidentId: string;
  /** 시도 ID */
  requestId: string;
  /** fixFingerprint 의 답 */
  fingerprint: string;
  issuedAt: number;
  account: string;
}

export type FixTokenRejection = { ok: false; reason: "malformed" | "mismatch" | "expired" };
export type FixPreviewTokenReading = ({ ok: true; issuedAt: number } & FixPreviewTokenContents) | FixTokenRejection;
export type FixTokenCheck = { ok: true } | FixTokenRejection;

/** 시각은 앞에 0 을 붙이지 못한다 — 서명은 수로 셈하므로, 받으면 글자만 다른 값이 여럿 통해 한 번 쓰기(값의 해시)를 비껴간다. */
const PREVIEW_TOKEN_PATTERN = /^fp1\.(0|[1-9]\d{0,15})\.([0-9a-f]{40})\.([0-9a-f]{32})\.([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{43})$/;
const UPLOAD_TOKEN_PATTERN = /^fu1\.(0|[1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/;

function signed(signingKey: string, lines: readonly string[]): string {
  return createHmac("sha256", signingKey).update(lines.join("\n")).digest("base64url");
}

function previewSignature(signingKey: string, fields: FixPreviewTokenFields): string {
  return signed(signingKey, [
    FIX_PREVIEW_PURPOSE, FIX_PREVIEW_TOKEN_VERSION, fields.incidentId, sinceField(fields.incidentSince), fields.analysisRequestId, fields.baseCommit,
    fields.boundary, fields.testPath, fields.promptDigest, String(fields.issuedAt), fields.account,
  ]);
}

function uploadSignature(signingKey: string, fields: FixUploadTokenFields): string {
  return signed(signingKey, [
    FIX_UPLOAD_PURPOSE, FIX_UPLOAD_TOKEN_VERSION, fields.incidentId, fields.requestId, fields.fingerprint, String(fields.issuedAt), fields.account,
  ]);
}

/** 인코딩된 글자끼리 비교한다 — base64url 마지막 글자의 남는 비트만 바꾼 변조도 거절된다. 빈 키의 서명은 누구나 만들 수 있어 늘 다르다. */
function isSameSignature(signingKey: string, expected: string, actual: string): boolean {
  if (signingKey.trim().length === 0) return false;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

/** 통하는 창 밖인 까닭(안이면 null). 앞선 시각은 우리가 만든 것이 아니다. */
function timeRejection(issuedAt: number, now: number): FixTokenRejection | null {
  if (issuedAt > now) return { ok: false, reason: "mismatch" };
  return now - issuedAt >= FIX_TOKEN_LIFETIME_MILLISECONDS ? { ok: false, reason: "expired" } : null;
}

function requireIssuable(signingKey: string, issuedAt: number): void {
  if (signingKey.trim().length === 0) throw new Error("fix token signing key is empty");
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0) throw new Error("invalid issuedAt");
}

/** 빈 키 · 시각이나 칸의 꼴이 틀리면 예외 — 되읽지 못할 값을 폼에 싣지 않는다. */
export function issueFixPreviewToken(signingKey: string, fields: FixPreviewTokenFields): string {
  requireIssuable(signingKey, fields.issuedAt);
  const token = [FIX_PREVIEW_TOKEN_VERSION, fields.issuedAt, fields.baseCommit, fields.boundary, fields.analysisRequestId, previewSignature(signingKey, fields)].join(".");
  if (!PREVIEW_TOKEN_PATTERN.test(token)) throw new Error("invalid fix preview token fields");
  return token;
}

/** 꼴과 시각만 본다(서명은 아직이다). */
export function readFixPreviewToken(token: unknown, now: number): FixPreviewTokenReading {
  const match = typeof token === "string" ? PREVIEW_TOKEN_PATTERN.exec(token) : null;
  if (match === null) return { ok: false, reason: "malformed" };
  const [, issuedAtText, baseCommit, boundary, analysisRequestId] = match;
  const issuedAt = Number(issuedAtText);
  return timeRejection(issuedAt, now) ?? { ok: true, issuedAt, baseCommit, boundary, analysisRequestId };
}

/** 꼴 → 시각 → 서명. expected 는 실제로 쓴 값이다 — 값에 실린 칸이 그것과 다르면 서명을 보지 않고도 다르다. */
export function verifyFixPreviewToken(token: unknown, signingKey: string, expected: Omit<FixPreviewTokenFields, "issuedAt">, now: number): FixTokenCheck {
  const reading = readFixPreviewToken(token, now);
  if (!reading.ok) return reading;
  const { issuedAt, baseCommit, boundary, analysisRequestId } = reading;
  const isSameContents = baseCommit === expected.baseCommit && boundary === expected.boundary && analysisRequestId === expected.analysisRequestId;
  const signature = (token as string).slice((token as string).lastIndexOf(".") + 1);
  if (!isSameContents || !isSameSignature(signingKey, previewSignature(signingKey, { ...expected, issuedAt }), signature)) return { ok: false, reason: "mismatch" };
  return { ok: true };
}

/** 빈 키 · 시각이 정수가 아니면 예외. */
export function issueFixUploadToken(signingKey: string, fields: FixUploadTokenFields): string {
  requireIssuable(signingKey, fields.issuedAt);
  return `${FIX_UPLOAD_TOKEN_VERSION}.${fields.issuedAt}.${uploadSignature(signingKey, fields)}`;
}

/** 꼴 → 서명 → 시각(ap2 와 같은 차례). */
export function verifyFixUploadToken(token: unknown, signingKey: string, expected: Omit<FixUploadTokenFields, "issuedAt">, now: number): FixTokenCheck {
  const match = typeof token === "string" ? UPLOAD_TOKEN_PATTERN.exec(token) : null;
  if (match === null) return { ok: false, reason: "malformed" };
  const issuedAt = Number(match[1]);
  if (!isSameSignature(signingKey, uploadSignature(signingKey, { ...expected, issuedAt }), match[2])) return { ok: false, reason: "mismatch" };
  return timeRejection(issuedAt, now) ?? { ok: true };
}
