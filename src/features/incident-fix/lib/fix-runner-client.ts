/** 실행 자리의 용도 fix 부르기(POST /runs). 순수 — 주소 · 비밀값 · 네트워크는 부르는 쪽이 준다. 다시 보내지 않는다.
 * 머리글과 실패 낱말은 분석(analysis-runner-client.ts)과 같고, 다른 것은 용도 · 기한 · 답의 꼴이다. 전역 fetch 를 주면 안 된다
 * — 응답 머리글을 300초까지만 기다려, 실행 자리의 상한(300초)에 걸린 답을 받지 못한다(server/long-http-request.ts). */
import type { FetchLike, TimeoutSignalFactory } from "@/features/auth/lib/types";
import { isConnectFailure } from "@/features/deploy-redeploy/lib/redeploy-accept-client";
import {
  CLAUDE_RUNNER_CALL_SECRET_HEADER, CLAUDE_RUNNER_RUNS_PATH, failureReasonFor, type AnalysisRunFailureReason,
} from "@/features/incident-analysis/lib/analysis-runner-client";
import { parseFixAnswer, type FixAnswer } from "@/features/incident-fix/lib/fix-answer";
import { FIX_PROMPT_MAXIMUM_CHARACTERS } from "@/features/incident-fix/lib/fix-prompt";
import type { RawFixAnswer } from "@/features/incident-fix/lib/fix-store";
import { isRecord, upstreamUrl } from "@/shared/lib/upstream-fetch";

export const FIX_PURPOSE = "fix";
/** 실행 자리의 상한(300초)보다 길게 — 그 끝의 504 까지 받는다. */
export const FIX_RUN_TIMEOUT_MILLISECONDS = 330_000;

export type FixRunResult =
  | { kind: "answered"; answer: FixAnswer; raw: RawFixAnswer }
  | { kind: "failed"; reason: AnalysisRunFailureReason };

export interface FixRunnerClientOptions {
  baseUrl: string;
  callSecret: string;
  fetch: FetchLike;
  timeoutSignal?: TimeoutSignalFactory;
}

export interface FixRunnerClient {
  runFix(prompt: string, requestId: string): Promise<FixRunResult>;
}

export function createFixRunnerClient(options: FixRunnerClientOptions): FixRunnerClient {
  const timeoutSignal = options.timeoutSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  return {
    async runFix(prompt, requestId) {
      if (Array.from(prompt).length > FIX_PROMPT_MAXIMUM_CHARACTERS) return { kind: "failed", reason: "prompt_too_long" };
      const signal = timeoutSignal(FIX_RUN_TIMEOUT_MILLISECONDS);
      let response: Response;
      let text: string;
      try {
        response = await options.fetch(upstreamUrl(options.baseUrl, CLAUDE_RUNNER_RUNS_PATH), {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json", [CLAUDE_RUNNER_CALL_SECRET_HEADER]: options.callSecret },
          body: JSON.stringify({ purpose: FIX_PURPOSE, prompt, request_id: requestId }),
          signal,
          redirect: "manual",
          cache: "no-store",
        });
        text = await response.text();
      } catch (error) {
        // 연결을 맺지 못했으면 나가지 않았다. 그 밖은 실행 자리가 한 번을 셌을 수 있다
        return { kind: "failed", reason: isConnectFailure(error, signal) ? "unreachable" : "no_answer" };
      }
      let json: unknown;
      try { json = JSON.parse(text) as unknown; } catch { json = undefined; }
      if (response.status !== 200) return { kind: "failed", reason: failureReasonFor(response.status, json) };
      if (json === undefined) return { kind: "failed", reason: "no_answer" };
      const raw = isRecord(json) && json.success === true && isRecord(json.data) ? json.data.answer : null;
      const answer = parseFixAnswer(raw);
      return answer === null ? { kind: "failed", reason: "answer_invalid" } : { kind: "answered", answer, raw: raw as RawFixAnswer };   // 검증이 네 칸의 꼴을 봤다
    },
  };
}
