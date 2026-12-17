import { describe, expect, it } from "vitest";

// 버림 테스트 — PR 검사가 빨강이 되는지 보려고 일부러 늘 실패한다. 병합하지 않는다.
describe("ThrowawayRed", () => {
  it("ThrowawayRed 는 늘 실패한다", () => {
    const expectedValue = 1;
    const actualValue = 2;
    expect(actualValue, "ThrowawayRed: 일부러 실패하는 버림 테스트").toBe(expectedValue);
  });
});
