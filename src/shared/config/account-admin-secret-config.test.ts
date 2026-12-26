/** 설정 키 ACCOUNT_ADMIN_SECRET — 없어도 어드민은 뜬다 · 컨테이너에 넘기는 자리와 묶음 검사에 든다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FAKE_ACCOUNT_ADMIN_SECRET } from "@/features/accounts/lib/accounts-test-fakes";
import { missingLoginConfigKeys, missingOptionalConfigKeys, missingScreenConfigKeys, readServerConfig } from "@/shared/config/server-config";

const repositoryFile = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

beforeEach(() => vi.unstubAllEnvs());

describe("ACCOUNT_ADMIN_SECRET", () => {
  it("앞뒤 공백을 다듬어 읽는다 · 없으면 빈 값이고 필수 · 선택 알림의 목록에 들지 않는다", () => {
    vi.stubEnv("ACCOUNT_ADMIN_SECRET", ` ${FAKE_ACCOUNT_ADMIN_SECRET} `);
    expect(readServerConfig().accountAdminSecret).toBe(FAKE_ACCOUNT_ADMIN_SECRET);
    vi.stubEnv("ACCOUNT_ADMIN_SECRET", "");
    const config = readServerConfig();
    expect(config.accountAdminSecret).toBe("");
    expect([...missingLoginConfigKeys(config), ...missingScreenConfigKeys(config), ...missingOptionalConfigKeys(config)]).not.toContain("ACCOUNT_ADMIN_SECRET");
  });

  it(".env.example · compose 의 어드민 환경 · 묶음 검사에 있다", () => {
    expect(repositoryFile(".env.example")).toMatch(/^ACCOUNT_ADMIN_SECRET=$/m);
    expect(repositoryFile("docker-compose.yml")).toMatch(/^\s+ACCOUNT_ADMIN_SECRET: \$\{ACCOUNT_ADMIN_SECRET:-\}/m);
    const script = repositoryFile("scripts/check-client-bundle.sh");
    const patterns = /FORBIDDEN_PATTERNS='([\s\S]*?)'/.exec(script)![1].split("\n");
    for (const pattern of ["ACCOUNT_ADMIN_SECRET", "X-Account-Admin-Secret", "fake-account-admin-secret-marker"]) expect(patterns).toContain(pattern);
    expect(/VALUE_NAMES='([^']*)'/.exec(script)![1].split(" ")).toContain("ACCOUNT_ADMIN_SECRET");
    expect(FAKE_ACCOUNT_ADMIN_SECRET).toContain("fake-account-admin-secret-marker");
  });
});
