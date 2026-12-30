/** 용도 fix 의 호출 — 본문은 세 칸뿐이고, 200 의 답도 다시 검증한다. */
import { describe, expect, it, vi } from "vitest";
import { NO_FIX_ANSWER, rawFixAnswer } from "@/features/incident-fix/lib/fix-github-test-fakes";
import { createFixRunnerClient } from "@/features/incident-fix/lib/fix-runner-client";

function client(respond: () => Response | Promise<Response>) {
  const fetch = vi.fn(async (_input: string, _init: RequestInit) => respond());
  const timeoutSignal = vi.fn(() => new AbortController().signal);
  return { fetch, timeoutSignal, ...createFixRunnerClient({ baseUrl: "http://runner.example.test/", callSecret: "call-secret", fetch, timeoutSignal }) };
}

const success = (answer: unknown) => () => Response.json({ success: true, data: { answer, purpose: "fix" } });

describe("runFix", () => {
  it("용도 · 글 · 요청 ID 셋만 330초 기한으로 보낸다", async () => {
    const runner = client(success(rawFixAnswer()));
    expect(await runner.runFix("글", "fix-1")).toMatchObject({ kind: "answered", answer: { decision: "fix" }, raw: rawFixAnswer() });
    const [input, init] = runner.fetch.mock.calls[0];
    expect(input).toBe("http://runner.example.test/runs");
    expect(JSON.parse(String(init.body))).toEqual({ purpose: "fix", prompt: "글", request_id: "fix-1" });
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({ accept: "application/json", "content-type": "application/json", "x-claude-runner-secret": "call-secret" });
    expect(runner.timeoutSignal).toHaveBeenCalledWith(330_000);
  });

  it("no_fix 도 답이다", async () => {
    expect(await client(success(NO_FIX_ANSWER)).runFix("글", "fix-1")).toMatchObject({ kind: "answered", answer: { decision: "no_fix" } });
  });

  it.each([[success(rawFixAnswer({ extra: 1 })), "answer_invalid"], [success(null), "answer_invalid"], [() => new Response("<html>"), "no_answer"],
    [() => Response.json({ success: false, error: { code: "timeout" } }, { status: 504 }), "timeout"], [() => Response.json({ success: false, error: { code: "busy" } }, { status: 429 }), "busy"],
    [() => { throw new TypeError("failed", { cause: Object.assign(new Error(), { code: "ECONNREFUSED" }) }); }, "unreachable"],
    [() => { throw new TypeError("failed", { cause: Object.assign(new Error(), { code: "ECONNRESET" }) }); }, "no_answer"],
  ])("실패 %#", async (respond, reason) => {
    expect(await client(respond as () => Response).runFix("글", "fix-1")).toEqual({ kind: "failed", reason });
  });

  it("6만 자를 넘으면 부르지 않는다", async () => {
    const runner = client(success(rawFixAnswer()));
    expect(await runner.runFix("가".repeat(60_001), "fix-1")).toEqual({ kind: "failed", reason: "prompt_too_long" });
    expect(runner.fetch).not.toHaveBeenCalled();
  });
});
