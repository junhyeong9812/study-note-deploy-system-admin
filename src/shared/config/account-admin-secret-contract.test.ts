/** 설정 키 ACCOUNT_ADMIN_SECRET — 비어도 어드민은 뜨는 선택 키이고, 값이 컨테이너까지 가고, 브라우저로 가는 묶음의 검사에 든다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { hash } from "@node-rs/argon2";
import { FAKE_ADMIN_ID, FAKE_ORIGIN, FAKE_PASSWORD, FAKE_SIGNING_KEY } from "@/features/auth/lib/test-fakes";
import { missingRequiredConfigKeys } from "@/shared/config/login-config-check";
import { missingOptionalConfigKeys, readServerConfig } from "@/shared/config/server-config";

const repositoryFile = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
let passwordHash = "";
beforeAll(async () => { passwordHash = await hash(FAKE_PASSWORD, { algorithm: 2 }); });
beforeEach(() => {
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries({
    ADMIN_USER: FAKE_ADMIN_ID, ADMIN_PASSWORD_HASH: passwordHash, SESSION_SECRET: FAKE_SIGNING_KEY, ADMIN_ORIGIN: FAKE_ORIGIN,
    OBSERVE_URL: "http://observe.example.test:17000", OBSERVE_SECRET: "fake-observe-secret-marker-91", ALERT_URL: "http://alert.example.test:16000",
    ALERT_SECRET: "fake-alert-secret-marker-92", DEPLOY_MASTER_URL: "http://deploy-master.example.test:15000", DEPLOY_SECRET: "fake-deploy-secret-marker-93",
    BACKEND_URL: "http://backend.example.test:8080", LOG_REDIS_URL: "", ACCOUNT_ADMIN_SECRET: "",
  })) vi.stubEnv(name, value);
});

describe("ACCOUNT_ADMIN_SECRET", () => {
  it("비어 있어도 어드민은 뜬다 — 필수 목록에 없고 선택 설정의 알림도 지금 그대로다", () => {
    expect(missingRequiredConfigKeys(readServerConfig())).toEqual([]);
    expect(missingOptionalConfigKeys(readServerConfig())).toEqual(["LOG_REDIS_URL"]);
  });

  it(".env.example 에 빈 값의 줄과 선택 키 목록의 이름이 있다", () => {
    const example = repositoryFile(".env.example");
    expect(example).toMatch(/^ACCOUNT_ADMIN_SECRET=$/m);
    expect(example.split("\n").find((line) => line.startsWith("# 선택 키"))).toContain("ACCOUNT_ADMIN_SECRET");
  });

  it("docker-compose.yml 이 어드민에 넘긴다 — 키를 하나씩 넘기므로 빠뜨리면 컨테이너에 없다", () => {
    const adminBlock = /x-admin: &admin\n([\s\S]*?)\nservices:/.exec(repositoryFile("docker-compose.yml"))?.[1] ?? "";
    expect(adminBlock).toMatch(/^\s+ACCOUNT_ADMIN_SECRET: \$\{ACCOUNT_ADMIN_SECRET:-\}/m);
  });

  it("묶음 검사가 이름 · 머리글 이름 · 실제 값을 찾는다", () => {
    const script = repositoryFile("scripts/check-client-bundle.sh");
    const patterns = /FORBIDDEN_PATTERNS='([\s\S]*?)'/.exec(script)![1].split("\n");
    for (const pattern of ["ACCOUNT_ADMIN_SECRET", "X-Account-Admin-Secret"]) expect(patterns).toContain(pattern);
    expect(/VALUE_NAMES='([^']*)'/.exec(script)![1].split(" ")).toContain("ACCOUNT_ADMIN_SECRET");
  });
});
