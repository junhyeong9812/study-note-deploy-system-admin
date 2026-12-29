/** 문제 해시의 빈 키. 나머지는 fix-publication.contract.test.ts 가 본다. */
import { expect, it } from "vitest";
import { incidentHash } from "@/features/incident-fix/lib/fix-publication";

it.each(["", " "])("빈 키(%j)로는 문제 해시를 만들지 않는다 — 누구나 되짚을 수 있다", (key) => {
  expect(() => incidentHash(key, "errors:llm")).toThrow();
});
