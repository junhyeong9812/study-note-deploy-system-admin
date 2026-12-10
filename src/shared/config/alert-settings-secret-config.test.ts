/** 설정 키 ALERT_SETTINGS_SECRET(명세 ⑦ "A2 의 계약" — 설정 절).
 * - 없어도 어드민은 뜬다(선택 키 — CLAUDE_RUNNER_SETTINGS_SECRET 과 같은 꼴: 필수 목록에 들지 않고 앞뒤 공백을 다듬어 읽는다).
 * - `.env.example` · compose 의 `environment:` · 번들 검사 스크립트의 이름 목록(금지 패턴 · 값 검사)에 든다.
 * - 값은 서버 코드(server-config)에서만 읽히고 로그에 나오지 않는다(화면 · 응답은 화면 · 시험 발송의 테스트가 본다). */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { hash } from "@node-rs/argon2";
import { missingRequiredConfigKeys } from "@/shared/config/login-config-check";
import { missingLoginConfigKeys, missingOptionalConfigKeys, missingScreenConfigKeys, readServerConfig } from "@/shared/config/server-config";
import { checkStartupConfiguration, reportMissingConfiguration } from "@/shared/config/startup-check";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_PASSWORD, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { FAKE_ALERT_SETTINGS_SECRET } from "@/features/alert-settings/lib/alert-settings-test-fakes";

const REPOSITORY_FILE = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

let passwordHash = "";
const consoleLines: string[] = [];
let exitCalls: unknown[] = [];

beforeAll(async () => {
  passwordHash = await hash(FAKE_PASSWORD, { algorithm: 2 });
});

beforeEach(() => {
  vi.unstubAllEnvs();
  consoleLines.length = 0;
  exitCalls = [];
  vi.stubEnv("ADMIN_USER", FAKE_ADMIN_ID);
  vi.stubEnv("ADMIN_PASSWORD_HASH", passwordHash);
  vi.stubEnv("SESSION_SECRET", FAKE_SIGNING_KEY);
  vi.stubEnv("ADMIN_ORIGIN", FAKE_ORIGIN);
  vi.stubEnv("OBSERVE_URL", "http://observe.example.test:17000");
  vi.stubEnv("OBSERVE_SECRET", "fake-observe-secret-marker-91");
  vi.stubEnv("ALERT_URL", "http://alert.example.test:16000");
  vi.stubEnv("ALERT_SECRET", "fake-alert-secret-marker-92");
  vi.stubEnv("DEPLOY_MASTER_URL", "http://deploy-master.example.test:15000");
  vi.stubEnv("DEPLOY_SECRET", "fake-deploy-secret-marker-93");
  vi.stubEnv("BACKEND_URL", "http://backend.example.test:8080");
  vi.stubEnv("LOG_REDIS_URL", "");
  vi.stubEnv("NEXT_PHASE", "phase-production-server");
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exitCalls.push(code);
    throw new Error(`exit:${String(code)}`);
  }) as typeof process.exit);
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => { consoleLines.push(parts.map(String).join(" ")); });
  }
});

afterEach(() => vi.restoreAllMocks());

describe("읽기 — 서버 쪽 설정(readServerConfig)의 alertSettingsSecret", () => {
  it("ALERT_SETTINGS_SECRET 의 값을 읽는다 · ALERT_SECRET 과 섞지 않는다", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
    const config = readServerConfig();
    expect(config.alertSettingsSecret).toBe(FAKE_ALERT_SETTINGS_SECRET);
    expect(config.alertSecret).toBe("fake-alert-secret-marker-92");
  });

  it("앞뒤 공백은 다듬는다(CLAUDE_RUNNER_SETTINGS_SECRET 과 같은 꼴) · 공백뿐이면 빈 값", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", `  ${FAKE_ALERT_SETTINGS_SECRET} `);
    expect(readServerConfig().alertSettingsSecret).toBe(FAKE_ALERT_SETTINGS_SECRET);
    vi.stubEnv("ALERT_SETTINGS_SECRET", "   ");
    expect(readServerConfig().alertSettingsSecret).toBe("");
  });

  it("없으면 빈 값 — ALERT_SECRET 으로 대신하지 않는다", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    expect(readServerConfig().alertSettingsSecret).toBe("");
  });
});

describe("없어도 어드민은 뜬다 — 선택 키", () => {
  it("비어 있어도 필수 목록(로그인 · 화면 · 시작 검사의 합) 어디에도 없다", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    const config = readServerConfig();
    expect(missingLoginConfigKeys(config)).not.toContain("ALERT_SETTINGS_SECRET");
    expect(missingScreenConfigKeys(config)).not.toContain("ALERT_SETTINGS_SECRET");
    expect(missingRequiredConfigKeys(config)).toEqual([]);
  });

  it("비어 있어도 시작 검사가 끝내지 않는다(종료 코드 없음)", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    expect(() => checkStartupConfiguration()).not.toThrow();
    expect(exitCalls).toEqual([]);
  });

  it("선택 설정의 알림은 지금 그대로(LOG_REDIS_URL 만 — CLAUDE_RUNNER_SETTINGS_SECRET 처럼 목록에 올리지 않는다)", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", "");
    expect(missingOptionalConfigKeys(readServerConfig())).toEqual(["LOG_REDIS_URL"]);
  });

  it("시작 때의 로그에 값이 없다", () => {
    vi.stubEnv("ALERT_SETTINGS_SECRET", FAKE_ALERT_SETTINGS_SECRET);
    checkStartupConfiguration();
    reportMissingConfiguration();
    expect(consoleLines.join("\n")).not.toContain(FAKE_ALERT_SETTINGS_SECRET);
  });
});

describe("저장소의 설정 자리 — .env.example · compose · 번들 검사", () => {
  it(".env.example — 빈 값의 줄 `ALERT_SETTINGS_SECRET=` · 머리의 선택 키 목록에 이름", () => {
    const example = REPOSITORY_FILE(".env.example");
    expect(example).toMatch(/^ALERT_SETTINGS_SECRET=$/m);
    const optionalLine = example.split("\n").find((line) => line.startsWith("# 선택 키"));
    expect(optionalLine, "선택 키 줄").toBeDefined();
    expect(optionalLine).toContain("ALERT_SETTINGS_SECRET");
  });

  it("docker-compose.yml — 어드민의 environment: 에 `ALERT_SETTINGS_SECRET: ${ALERT_SETTINGS_SECRET:-}`(키를 하나씩 넘기므로 빠뜨리면 컨테이너에 없다)", () => {
    const compose = REPOSITORY_FILE("docker-compose.yml");
    const adminBlock = /x-admin: &admin\n([\s\S]*?)\nservices:/.exec(compose)?.[1] ?? "";
    expect(adminBlock).toMatch(/^\s+ALERT_SETTINGS_SECRET: \$\{ALERT_SETTINGS_SECRET:-\}/m);
  });

  it("scripts/check-client-bundle.sh — 금지 패턴에 이름 · 머리글 이름 · 가짜 값의 표식, 값 검사 목록에 이름", () => {
    const script = REPOSITORY_FILE("scripts/check-client-bundle.sh");
    const patterns = /FORBIDDEN_PATTERNS='([\s\S]*?)'/.exec(script)![1].split("\n");
    for (const pattern of ["ALERT_SETTINGS_SECRET", "X-Alert-Settings-Secret", "fake-alert-settings-secret-marker"]) expect(patterns).toContain(pattern);
    expect(/VALUE_NAMES='([^']*)'/.exec(script)![1].split(" ")).toContain("ALERT_SETTINGS_SECRET");
    expect(FAKE_ALERT_SETTINGS_SECRET).toContain("fake-alert-settings-secret-marker");
  });
});
