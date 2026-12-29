/** 소스 검사 — lib/ 는 순수하다: 설정 · 환경 변수 · Next · server-only · server/ 를 읽지 않고 전역 fetch 를 부르지 않는다
 * (incidents-boundaries.test.ts 와 같은 규칙). ui/ · server/ 의 규칙은 그 폴더가 생길 때 더한다. */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const LIB_DIRECTORY = fileURLToPath(new URL("./lib/", import.meta.url));
const files = readdirSync(LIB_DIRECTORY).filter((name) => name.endsWith(".ts") && !/(?:\.test|test-fakes)\.ts$/.test(name));

describe("incident-fix/lib — 순수", () => {
  it("파일을 찾는다(빈 검사가 아니다)", () => {
    expect(files).toContain("fix-prompt.ts");
  });

  it.each(files)("%s", (name) => {
    const source = readFileSync(`${LIB_DIRECTORY}${name}`, "utf8");
    expect(source).not.toMatch(/process\.env/);
    expect(source).not.toMatch(/(?<![.\w])fetch\s*\(/);
    for (const [, module] of source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
      expect(module).not.toMatch(/^server-only$|^next(\/|$)|^@\/shared\/config\/server-config$|\/server\//);
    }
  });
});
