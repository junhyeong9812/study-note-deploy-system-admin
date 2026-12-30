/** 고칠 글 만들기(순수 — 저장소 · 실행 자리 · 시계 · 로그는 주입한다).
 * start: 잠금 → 기록(generating) → 목록 → 곧바로 답하고, 실행 자리는 뒤에서 한 번만 부른다. 기록하지 못하면 부르지 않는다 — 결과를 잃을 호출을 하지 않는다.
 * 답은 패치 검사를 지난 것만 저장한다. 검사는 사람이 미리본 글을 만든 그 파일(메모리의 것)로 한다.
 * 로그에 프롬프트 · 답 · 까닭 · 분석의 글을 싣지 않는다. */
import { ANALYSIS_RUN_FAILURE_REASONS } from "@/features/incident-analysis/lib/analysis-runner-client";
import type { AnalysisAnswer } from "@/features/incident-analysis/lib/analysis-answer";
import { checkFixPatch, type FixCaution, type FixPatchInput } from "@/features/incident-fix/lib/fix-patch-check";
import type { FixRunResult } from "@/features/incident-fix/lib/fix-runner-client";
import { FIX_GENERATION_LOCK_MILLISECONDS, type FixStore, type StoredFixAttempt } from "@/features/incident-fix/lib/fix-store";

/** 만들기가 failed 로 끝난 까닭 — 실행 자리의 것과, 답은 받았으나 검사가 예외로 끝난 것. */
export const FIX_GENERATION_FAILURE_REASONS = [...ANALYSIS_RUN_FAILURE_REASONS, "check_failed"] as const;
export type FixGenerationFailureReason = (typeof FIX_GENERATION_FAILURE_REASONS)[number];

export interface FixGenerationRequest extends Pick<StoredFixAttempt, "incidentId" | "incidentSince" | "requestedBy" | "service" | "baseCommit" | "testPath" | "analysis" | "prompt"> {
  characters: number;
  source: Pick<FixPatchInput, "profile" | "baseFiles" | "basePaths">;
}

export type FixGenerationStart = { kind: "started"; requestId: string } | { kind: "already_running" } | { kind: "store_unavailable" };

export interface FixGenerationOptions {
  store: FixStore;
  runFix: (prompt: string, requestId: string) => Promise<FixRunResult>;
  clock: () => number;
  newRequestId: () => string;
  log: (requestId: string, message: string, level: "info" | "warning" | "error") => void;
}

export interface FixGeneration {
  start(request: FixGenerationRequest): Promise<FixGenerationStart>;
  /** 이 프로세스에서 뒤에서 도는 만들기의 수 */
  runningCount(): number;
  whenIdle(): Promise<void>;
}

/** 유출 검사가 견줄 글 — 보내지 않은 근거까지. */
export function analysisTextsOf({ cause, remedy, evidence }: AnalysisAnswer): string[] {
  return [cause, remedy, ...evidence];
}

interface Outcome {
  fields: Pick<StoredFixAttempt, "state" | "failure" | "answer">;
  level: "info" | "warning";
  logLine: (incident: string, duration: string) => string;
}

function cautionCounts(cautions: readonly FixCaution[]): string {
  const counts = new Map<string, number>();
  for (const { kind } of cautions) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return counts.size === 0 ? "-" : [...counts].map(([kind, count]) => `${kind}:${count}`).join(",");
}

function failed(reason: FixGenerationFailureReason): Outcome {
  return {
    fields: { state: "failed", failure: { reason, path: null }, answer: null }, level: "warning",
    logLine: (incident, duration) => `generation_failed ${incident} reason=${reason} ${duration}`,
  };
}

function outcomeOf(result: FixRunResult, request: FixGenerationRequest): Outcome {
  if (result.kind === "failed") return failed(result.reason);
  const { answer, raw } = result;
  if (answer.decision === "no_fix") {
    return { fields: { state: "no_fix", failure: null, answer: raw }, level: "info", logLine: (incident, duration) => `generation_no_fix ${incident} ${duration}` };
  }
  const patch = checkFixPatch({ ...request.source, answer, testPath: request.testPath, analysisTexts: analysisTextsOf(request.analysis.answer) });
  if (!patch.ok) {
    const { reason, path } = patch;
    return {
      fields: { state: "rejected", failure: { reason, path }, answer: null }, level: "warning",
      logLine: (incident, duration) => `generation_rejected ${incident} rule=${reason} path=${path ?? "-"} ${duration}`,
    };
  }
  const { files, addedLines, removedLines, cautions } = patch;
  return {
    fields: { state: "ready", failure: null, answer: raw }, level: "info",
    logLine: (incident, duration) =>
      `generation_ready ${incident} ${duration} files=${files.length} added=${addedLines} removed=${removedLines} cautions=${cautionCounts(cautions)}`,
  };
}

export function createFixGeneration(options: FixGenerationOptions): FixGeneration {
  const { store, clock, log } = options;
  const running = new Set<Promise<void>>();

  /** 거부하지 않는다 — 아무도 기다리지 않는 약속이다. */
  const runInBackground = async (attempt: StoredFixAttempt, request: FixGenerationRequest, startedAtMilliseconds: number) => {
    const { requestId, incidentId } = attempt;
    const result = await options.runFix(attempt.prompt, requestId).catch((): FixRunResult => ({ kind: "failed", reason: "no_answer" }));
    let outcome: Outcome;
    try { outcome = outcomeOf(result, request); } catch { outcome = failed("check_failed"); }
    const finishedAtMilliseconds = clock();
    const durationMilliseconds = Math.max(0, finishedAtMilliseconds - startedAtMilliseconds);
    try {
      await store.writeAttempt({ ...attempt, ...outcome.fields, finishedAt: new Date(finishedAtMilliseconds).toISOString(), durationMilliseconds });
    } catch {
      log(requestId, `incident-fix:result_not_stored incident=${incidentId}`, "error");   // 기록은 generating 으로 남아 잠금의 수명 뒤 "끊김"으로 보인다
      return;
    }
    log(requestId, `incident-fix:${outcome.logLine(`incident=${incidentId}`, `duration_ms=${durationMilliseconds}`)}`, outcome.level);
    await store.releaseLock(incidentId, requestId).catch(() => undefined);   // 풀지 못해도 수명으로 사라진다
  };

  return {
    async start(request) {
      const { incidentId, incidentSince, requestedBy, service, baseCommit, testPath, analysis, prompt } = request;
      const requestId = options.newRequestId();
      const startedAtMilliseconds = clock();
      const unavailable = (): FixGenerationStart => {
        log(requestId, `incident-fix:store_unavailable incident=${incidentId}`, "error");
        return { kind: "store_unavailable" };
      };
      const lock = await store.acquireLock(incidentId, requestId, FIX_GENERATION_LOCK_MILLISECONDS);
      if (lock === "store_unavailable") return unavailable();
      if (lock === "held") {
        log(requestId, `incident-fix:already_running incident=${incidentId}`, "info");
        return { kind: "already_running" };
      }
      const attempt: StoredFixAttempt = {
        version: 1, requestId, incidentId, incidentSince, requestedBy, startedAt: new Date(startedAtMilliseconds).toISOString(), finishedAt: null, durationMilliseconds: null,
        service, baseCommit, testPath, analysis, prompt, state: "generating", failure: null, answer: null, upload: null,
      };
      let trimmed: boolean;
      try {
        ({ trimmed } = await store.addAttempt(attempt));
      } catch {
        await store.releaseLock(incidentId, requestId).catch(() => undefined);
        return unavailable();
      }
      if (!trimmed) log(requestId, `incident-fix:history_not_trimmed incident=${incidentId}`, "warning");
      log(requestId, `incident-fix:generation_started incident=${incidentId} base=${baseCommit.slice(0, 12)} characters=${request.characters}`, "info");
      const work = runInBackground(attempt, request, startedAtMilliseconds);
      running.add(work);
      void work.finally(() => running.delete(work));
      return { kind: "started", requestId };
    },

    runningCount: () => running.size,

    async whenIdle() {
      while (running.size > 0) await Promise.all([...running]);
    },
  };
}
