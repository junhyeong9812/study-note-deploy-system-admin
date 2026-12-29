/** 순수 함수의 층 경계 — 설정 · 환경 변수 · Next · server-only · server/ 를 읽지 않고 전역 fetch 와 시계 · 무작위를 쓰지 않는다.
 * 같은 입력이면 같은 글이어야 사람이 본 것과 보내는 것이 같다. 표지와 시각은 부르는 쪽이 준다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe.each(["fix-profile.ts", "fix-prompt.ts", "fix-publication.ts", "fix-tokens.ts", "fix-diff.ts"])("%s", (name) => {
  const source = () => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");

  it("서버의 모듈과 설정을 읽지 않는다", () => {
    const modules = [...source().matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)].map((match) => match[1]);
    for (const module of modules) {
      expect(module).not.toMatch(/^(server-only|next)(\/|$)/);
      expect(module).not.toMatch(/\/server\/|shared\/config\//);
    }
    expect(source()).not.toMatch(/process\.env/);
    expect(source()).not.toMatch(/(?<![.\w])fetch\s*\(/);
  });

  it("시계와 무작위를 쓰지 않는다", () => {
    expect(source()).not.toMatch(/Date\.now\s*\(|new Date\s*\(\s*\)|Math\.random\s*\(|randomBytes\s*\(|randomUUID\s*\(/);
  });
});
