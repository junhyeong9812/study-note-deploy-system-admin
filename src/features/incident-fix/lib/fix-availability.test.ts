/** 무엇이 켜졌고 무엇이 모자란가 — 이름만 알리고, 값과 키를 읽다 난 예외의 글은 내지 않는다. */
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fixAvailability, fixTargetOf, type FixSettings } from "@/features/incident-fix/lib/fix-availability";
import { fakePrivateKeyBase64 } from "@/features/incident-fix/lib/fix-github-test-fakes";
import type { OpenIncident } from "@/features/incidents/lib/incident-list";

const KEY = fakePrivateKeyBase64();

function settings(overrides: Partial<FixSettings> = {}): FixSettings {
  return {
    fixMode: "pull_request", fixGithubAppId: "123456", fixGithubInstallationId: "987", fixGithubPrivateKeyBase64: KEY,
    claudeRunnerUrl: "http://runner.example.test:1", claudeRunnerCallSecret: "secret", logRedisUrl: "redis://redis.example.test", ...overrides,
  };
}

describe("fixAvailability", () => {
  it("모두 있으면 둘 다 켜진다", () => {
    expect(fixAvailability(settings())).toEqual({ propose: true, upload: true, missing: [] });
  });

  it.each(["", "on", "PROPOSE", "propose ", "pull-request"])("FIX_MODE=%j 는 꺼짐", (fixMode) => {
    expect(fixAvailability(settings({ fixMode }))).toEqual({ propose: false, upload: false, missing: ["FIX_MODE"] });
  });

  it.each([
    ["claudeRunnerUrl", "not a url", "CLAUDE_RUNNER_URL"], ["claudeRunnerCallSecret", "", "CLAUDE_RUNNER_SECRET"], ["logRedisUrl", "", "LOG_REDIS_URL"],
  ])("%s 이 없으면 만들기도 꺼진다", (field, value, name) => {
    expect(fixAvailability(settings({ [field]: value }))).toEqual({ propose: false, upload: false, missing: [name] });
  });

  it("propose 는 App 의 설정이 다 있어도 올리지 않는다", () => {
    expect(fixAvailability(settings({ fixMode: "propose" }))).toEqual({ propose: true, upload: false, missing: [] });
  });

  it.each([
    ["fixGithubAppId", "", "FIX_GITHUB_APP_ID"], ["fixGithubAppId", "a/b", "FIX_GITHUB_APP_ID"],
    ["fixGithubInstallationId", "0", "FIX_GITHUB_INSTALLATION_ID"], ["fixGithubInstallationId", "12a", "FIX_GITHUB_INSTALLATION_ID"],
    ["fixGithubPrivateKeyBase64", "", "FIX_GITHUB_PRIVATE_KEY_BASE64"], ["fixGithubPrivateKeyBase64", "fake-fix-app-key-marker", "FIX_GITHUB_PRIVATE_KEY_BASE64"],
  ])("%s=%j 이면 올리기만 꺼지고 이름만 알린다", (field, value, name) => {
    expect(fixAvailability(settings({ [field]: value }))).toEqual({ propose: true, upload: false, missing: [name] });
  });

  it("짧은 RSA 키 · RSA 가 아닌 키 · backend 의 꼴(DER 의 base64)은 쓸 수 없다", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2_048 });
    const elliptic = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    for (const value of [
      fakePrivateKeyBase64(1_024), Buffer.from(elliptic.export({ type: "pkcs8", format: "pem" })).toString("base64"),
      privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    ]) expect(fixAvailability(settings({ fixGithubPrivateKeyBase64: value })).missing).toEqual(["FIX_GITHUB_PRIVATE_KEY_BASE64"]);
  });
});

describe("fixTargetOf", () => {
  const incident = (fields: object) => fields as OpenIncident;
  it("오류 로그 · 배포 실패의 llm 만 대상이다", () => {
    expect(fixTargetOf(incident({ kind: "error_logs", service: "llm" }))).toMatchObject({ ok: true, profile: { service: "llm" }, repository: { name: "study-note-deploy-system-llm" } });
    expect(fixTargetOf(incident({ kind: "deploy_failed", deployment: { service: "llm" } }))).toMatchObject({ ok: true });
    expect(fixTargetOf(incident({ kind: "error_logs", service: "backend" }))).toEqual({ ok: false, reason: "service_not_supported" });
    expect(fixTargetOf(incident({ kind: "error_logs", service: "constructor" }))).toEqual({ ok: false, reason: "service_not_supported" });
    expect(fixTargetOf(incident({ kind: "monitor_down", service: "llm" }))).toEqual({ ok: false, reason: "kind_not_supported" });
  });
});
