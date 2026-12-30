/** 소스 검사 — lib/ 는 순수하다: 설정 · 환경 변수 · Next · server-only · server/ 를 읽지 않고 전역 fetch 를 부르지 않는다
 * (incidents-boundaries.test.ts 와 같은 규칙) · ui/ 는 브라우저 스크립트가 없고 서버 모듈 · 클라이언트 · 설정을 값으로 임포트하지 않는다 ·
 * server/ 는 server-only 이고 진입 모듈은 세션 검증을 직접 부른다. 어디에도 병합을 부르는 글과 GitHub 에 쓰는 호출이 없다. */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function sourceNames(directory: string): string[] {
  return readdirSync(directory).filter((name) => /\.tsx?$/.test(name) && !/(?:\.test|test-fakes)\.tsx?$/.test(name));
}

function valueImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm)].map(([, module]) => module);
}

const LIB_DIRECTORY = fileURLToPath(new URL("./lib/", import.meta.url));
const UI_DIRECTORY = fileURLToPath(new URL("./ui/", import.meta.url));
const SERVER_DIRECTORY = fileURLToPath(new URL("./server/", import.meta.url));
const files = sourceNames(LIB_DIRECTORY);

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

describe("incident-fix/ui — 스크립트 없음", () => {
  it.each(sourceNames(UI_DIRECTORY))("%s", (name) => {
    const source = readFileSync(`${UI_DIRECTORY}${name}`, "utf8");
    expect(source).not.toMatch(/^\s*["']use client["']/m);
    expect(source).not.toMatch(/process\.env|<script\b|dangerouslySetInnerHTML/);
    expect(valueImports(source).length).toBeGreaterThan(0);
    for (const module of valueImports(source)) expect(module).not.toMatch(/\/server\/|-client$|^@\/shared\/config\/server-config$/);
  });
});

describe("incident-fix/server", () => {
  it.each(sourceNames(SERVER_DIRECTORY))("%s 는 server-only", (name) => {
    expect(valueImports(readFileSync(`${SERVER_DIRECTORY}${name}`, "utf8"))).toContain("server-only");
  });

  it("진입 모듈은 화면과 보내기의 세션을 직접 본다", () => {
    const source = readFileSync(`${SERVER_DIRECTORY}incident-fix.ts`, "utf8");
    expect(source).toMatch(/\brequireSession\s*\(/);
    expect(source).toMatch(/\brequireApiSession\s*\(/);
  });
});

describe("GitHub 에 쓰거나 병합하는 호출이 없다", () => {
  const sources = [LIB_DIRECTORY, SERVER_DIRECTORY, UI_DIRECTORY].flatMap((directory) => sourceNames(directory).map((name) => [name, `${directory}${name}`]));
  it.each(sources)("%s", (name, path) => {
    const source = readFileSync(path, "utf8");
    expect(source).not.toMatch(/\/merges?\b|graphql/i);
    if (name !== "fix-runner-client.ts" && name !== "IncidentFixScreen.tsx") expect(source).not.toMatch(/method:\s*["'](?!GET["'])/i);
  });
});
