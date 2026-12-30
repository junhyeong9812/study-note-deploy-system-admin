/** 수정 제안의 저장(Redis — 분석이 쓰는 것과 같은 명령). 순수 — Redis 와 지금은 부르는 쪽이 준다.
 * 문제마다 최근 5건 · 30일. 만들기와 올리기가 잠금 하나를 함께 쓴다 — 한 문제에서 둘이 겹쳐 돌지 않는다.
 * 읽을 때 꼴이 하나라도 틀리거나 상태와 칸이 어긋나면 unreadable 이다. 저장된 답도 parseFixAnswer 를 거친 것만 내준다.
 * interrupted · upload_interrupted 는 저장하지 않고 읽을 때 셈한다. */
import { createHash } from "node:crypto";
import { DEPLOY_SERVICES, type DeployService } from "@/features/deploys/lib/deploy-history-query";
import { parseAnalysisAnswer, type AnalysisAnswer } from "@/features/incident-analysis/lib/analysis-answer";
import type { AnalysisRedisCommands } from "@/features/incident-analysis/lib/incident-analysis-service";
import { parseFixAnswer, type FixAnswer } from "@/features/incident-fix/lib/fix-answer";
import { FIX_PATCH_REJECTIONS } from "@/features/incident-fix/lib/fix-patch-check";
import { FIX_TOKEN_LIFETIME_MILLISECONDS } from "@/features/incident-fix/lib/fix-tokens";
import { isRecord } from "@/shared/lib/upstream-fetch";

export const FIX_HISTORY_LIMIT = 5;
export const FIX_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;
/** 만들기의 잠금이자 화면의 "끊김" — 실행 자리의 기한(330초)과 패치 검사 · 저장보다 길다. */
export const FIX_GENERATION_LOCK_MILLISECONDS = 420_000;
/** 올리기의 잠금이자 화면의 "끊김". */
export const FIX_UPLOAD_LOCK_MILLISECONDS = 180_000;

const FIX_STATES = ["generating", "failed", "no_fix", "rejected", "ready", "uploading", "upload_failed", "opened", "head_mismatch"] as const;
export type FixState = (typeof FIX_STATES)[number];
export type FixStatus = FixState | "interrupted" | "upload_interrupted";

/** 실행 자리의 답 그대로 — parseFixAnswer 의 입력. */
export interface RawFixAnswer {
  decision: string;
  reason: string;
  edits: { path: string; old_text: string; new_text: string }[];
  new_test: string;
}

export interface StoredFixUpload {
  startedAt: string;
  requestedBy: string;
  commit: string | null;
  pullRequest: { number: number; url: string } | null;
}

export interface StoredFixAttempt {
  version: 1;
  requestId: string;
  incidentId: string;
  incidentSince: string | null;
  /** `admin:<계정>` */
  requestedBy: string;
  startedAt: string;
  finishedAt: string | null;
  durationMilliseconds: number | null;
  service: DeployService;
  baseCommit: string;
  testPath: string;
  /** 다시 검사할 때의 견줄 글 — 분석의 기록이 밀려나도 남는다 */
  analysis: { requestId: string; answer: AnalysisAnswer };
  prompt: string;
  state: FixState;
  failure: { reason: string; path: string | null } | null;
  /** ready 뒤와 no_fix 만 — 거절된 답은 저장하지 않는다 */
  answer: RawFixAnswer | null;
  upload: StoredFixUpload | null;
}

export type FixEntry =
  | { kind: "unreadable" }
  | { kind: "attempt"; attempt: StoredFixAttempt; status: FixStatus; answer: FixAnswer | null };

export type FixHistory = { ok: true; entries: FixEntry[] } | { ok: false };

export interface FixStore {
  /** SET NX PX 한 명령 — 두 탭 · 두 자리에서도 하나만 acquired */
  acquireLock(incidentId: string, requestId: string, milliseconds: number): Promise<"acquired" | "held" | "store_unavailable">;
  /** 자기 것일 때만 푼다. 닿지 못하면 거부한다 */
  releaseLock(incidentId: string, requestId: string): Promise<void>;
  /** 새 시도를 적고 목록 앞에 둔다. 거기까지 못 하면 거부한다. 뒤의 정리(밀려난 시도 지우기 · 자르기 · 수명)만 못 했으면 trimmed 가 거짓이다 */
  addAttempt(attempt: StoredFixAttempt): Promise<{ trimmed: boolean }>;
  writeAttempt(attempt: StoredFixAttempt): Promise<void>;
  /** 최근 것부터 */
  history(incidentId: string): Promise<FixHistory>;
  /** 서명 값을 한 번만 쓰게 */
  claimToken(token: string): Promise<"claimed" | "used" | "store_unavailable">;
}

/** 식별자는 base64url 로 싣는다 — 식별자 안의 `:` 가 열쇠의 마디와 섞이지 않게. */
export function incidentFixKeys(incidentId: string): { lock: string; history: string; attempt: (requestId: string) => string } {
  const prefix = `incident-fix:v1:${Buffer.from(incidentId, "utf8").toString("base64url")}`;
  return { lock: `${prefix}:lock`, history: `${prefix}:history`, attempt: (requestId) => `${prefix}:attempt:${requestId}` };
}

export function usedFixTokenKey(token: string): string {
  return `incident-fix:v1:used:${createHash("sha256").update(token, "utf8").digest("hex")}`;
}

// ---- 읽기 ----

const COMMIT = /^[0-9a-f]{40}$/;
const FAILURE_WORD = /^[a-z_]{1,64}$/;

function isTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isNullOr<Value>(value: unknown, isValue: (value: unknown) => value is Value): value is Value | null {
  return value === null || isValue(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isDuration(value: unknown): value is number {
  return typeof value === "number" && value >= 0;
}

function isCommit(value: unknown): value is string {
  return isString(value) && COMMIT.test(value);
}

function isFailure(value: unknown): value is { reason: string; path: string | null } {
  return isRecord(value) && isString(value.reason) && FAILURE_WORD.test(value.reason) && isNullOr(value.path, isString);
}

function isPullRequest(value: unknown): value is { number: number; url: string } {
  return isRecord(value) && Number.isSafeInteger(value.number) && Number(value.number) > 0 && isString(value.url) && value.url.startsWith("https://github.com/");
}

function isUpload(value: unknown): value is StoredFixUpload {
  return isRecord(value) && isTime(value.startedAt) && isString(value.requestedBy) && isNullOr(value.commit, isCommit) && isNullOr(value.pullRequest, isPullRequest);
}

function analysisOf(value: unknown): StoredFixAttempt["analysis"] | null {
  if (!isRecord(value) || !isString(value.requestId) || !isRecord(value.answer)) return null;
  const { recommendedAction, ...rest } = value.answer;
  const answer = parseAnalysisAnswer({ ...rest, recommended_action: recommendedAction });
  return answer === null ? null : { requestId: value.requestId, answer };
}

/** 상태마다 있어야 하는 칸 — 어긋나면 어느 쪽이 맞는지 알 수 없다. */
function matchesState(state: FixState, failure: StoredFixAttempt["failure"], answer: FixAnswer | null, upload: StoredFixUpload | null): boolean {
  const isFix = answer?.decision === "fix";
  const isUploaded = upload !== null && upload.commit !== null && upload.pullRequest !== null;
  switch (state) {
    case "generating": return failure === null && answer === null && upload === null;
    case "failed": return failure !== null && answer === null && upload === null;
    case "rejected": return failure !== null && (FIX_PATCH_REJECTIONS as readonly string[]).includes(failure.reason) && answer === null && upload === null;
    case "no_fix": return failure === null && answer?.decision === "no_fix" && upload === null;
    case "ready": return failure === null && isFix && upload === null;
    case "uploading": return failure === null && isFix && upload !== null;
    case "upload_failed": return failure !== null && isFix && upload !== null;
    case "opened": return failure === null && isFix && isUploaded;
    case "head_mismatch": return isFix && isUploaded;
  }
}

function attemptOf(raw: string, wantedIncidentId: string): { attempt: StoredFixAttempt; answer: FixAnswer | null } | null {
  let value: unknown;
  try { value = JSON.parse(raw) as unknown; } catch { return null; }
  if (!isRecord(value) || value.version !== 1) return null;
  const { requestId, incidentId, incidentSince, requestedBy, startedAt, finishedAt, durationMilliseconds, service, baseCommit, testPath, prompt, state, failure, upload } = value;
  const analysis = analysisOf(value.analysis);
  if (!isString(requestId) || incidentId !== wantedIncidentId || !isNullOr(incidentSince, isString) || !isString(requestedBy) || !isTime(startedAt)
    || !isNullOr(finishedAt, isTime) || !isNullOr(durationMilliseconds, isDuration) || !(DEPLOY_SERVICES as readonly unknown[]).includes(service)
    || !isCommit(baseCommit) || !isString(testPath) || analysis === null || !isString(prompt) || !(FIX_STATES as readonly unknown[]).includes(state)
    || !isNullOr(failure, isFailure) || !isNullOr(upload, isUpload)) return null;
  const answer = value.answer === null ? null : parseFixAnswer(value.answer);
  if ((value.answer !== null && answer === null) || !matchesState(state as FixState, failure, answer, upload)) return null;
  return {
    attempt: {
      version: 1, requestId, incidentId: wantedIncidentId, incidentSince, requestedBy, startedAt, finishedAt, durationMilliseconds, service: service as DeployService,
      baseCommit, testPath, analysis, prompt, state: state as FixState, failure, answer: value.answer as RawFixAnswer | null, upload,
    },
    answer,
  };
}

function statusOf(attempt: StoredFixAttempt, now: number): FixStatus {
  if (attempt.state === "generating" && now - Date.parse(attempt.startedAt) >= FIX_GENERATION_LOCK_MILLISECONDS) return "interrupted";
  if (attempt.state === "uploading" && now - Date.parse(attempt.upload!.startedAt) >= FIX_UPLOAD_LOCK_MILLISECONDS) return "upload_interrupted";
  return attempt.state;
}

export function createFixStore({ redis, clock }: { redis: AnalysisRedisCommands; clock: () => number }): FixStore {
  const writeAttempt = async (attempt: StoredFixAttempt) => {
    await redis.set(incidentFixKeys(attempt.incidentId).attempt(attempt.requestId), JSON.stringify(attempt), "PX", FIX_RETENTION_MILLISECONDS);
  };
  return {
    async acquireLock(incidentId, requestId, milliseconds) {
      try {
        return await redis.set(incidentFixKeys(incidentId).lock, requestId, "PX", milliseconds, "NX") === "OK" ? "acquired" : "held";
      } catch {
        return "store_unavailable";
      }
    },

    /** 단순화: 읽고 지우는 두 명령이다 — 그 사이에 수명이 다하고 다른 시도가 잡으면 그것을 지운다. 일의 기한이 잠금보다 짧아 일어나지 않는다.
     * 기한이 잠금에 가까워지면 비교 후 지우기를 한 명령(Lua)으로. */
    async releaseLock(incidentId, requestId) {
      const { lock } = incidentFixKeys(incidentId);
      if (await redis.get(lock) === requestId) await redis.del(lock);
    },

    /** 읽는 쪽은 목록으로만 기록을 찾으므로 목록에 넣는 순간이 시작이다 — 그 앞에서 멈추면 아무것도 보이지 않고, 그 뒤에서 멈추면 시작한 것이다. */
    async addAttempt(attempt) {
      const keys = incidentFixKeys(attempt.incidentId);
      await writeAttempt(attempt);
      try {
        await redis.lpush(keys.history, attempt.requestId);
      } catch (error) {
        await redis.del(keys.attempt(attempt.requestId)).catch(() => undefined);
        throw error;
      }
      try {
        const evicted = await redis.lrange(keys.history, FIX_HISTORY_LIMIT, -1);
        if (evicted.length > 0) await redis.del(...evicted.map((requestId) => keys.attempt(requestId)));
        await redis.ltrim(keys.history, 0, FIX_HISTORY_LIMIT - 1);
        await redis.pexpire(keys.history, FIX_RETENTION_MILLISECONDS);
        return { trimmed: true };
      } catch {
        return { trimmed: false };   // 다음 시도가 다시 정리한다
      }
    },

    writeAttempt,

    async history(incidentId) {
      const keys = incidentFixKeys(incidentId);
      let raws: (string | null)[];
      try {
        const requestIds = await redis.lrange(keys.history, 0, FIX_HISTORY_LIMIT - 1);
        raws = await Promise.all(requestIds.map((requestId) => redis.get(keys.attempt(requestId))));
      } catch {
        return { ok: false };
      }
      const now = clock();
      return {
        ok: true,
        entries: raws.filter((raw) => raw !== null).map((raw): FixEntry => {   // null 은 시도 기록만 먼저 수명이 다한 것 — 보일 것이 없다
          const read = attemptOf(raw, incidentId);
          return read === null ? { kind: "unreadable" } : { kind: "attempt", ...read, status: statusOf(read.attempt, now) };
        }),
      };
    },

    async claimToken(token) {
      try {
        return await redis.set(usedFixTokenKey(token), "1", "PX", FIX_TOKEN_LIFETIME_MILLISECONDS, "NX") === "OK" ? "claimed" : "used";
      } catch {
        return "store_unavailable";
      }
    },
  };
}
