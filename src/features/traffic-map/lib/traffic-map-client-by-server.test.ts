/** 선마다의 서버별 수(`by_server` — 통신 규약 4.5 의 12-13 덧붙임 · 명세 traffic-map-flow 9절의 꼴 `{server, count, filling_count, status, error_rate, p50, p95, max_ms}`)를 읽는 곳.
 * - 관측 서버 클라이언트: 칸이 없으면 옛 관측 서버(byServer 가 없다 — 지도는 읽힌다) · 있으면 한 줄씩 읽는다 · 있는데 꼴이 틀리면(칸마다 하나씩) 지도 전체 unparseable.
 * - 브라우저가 사건을 다시 읽을 때(reduceTrafficMapStream): 서버별 몫이 그대로 오고, 꼴이 틀린 몫이 든 사건은 깨진 사건으로 센다(앞의 그림을 그대로). */
import { describe, expect, it } from "vitest";
import { createTrafficMapClient } from "@/features/traffic-map/lib/traffic-map-client";
import { fakeEdge, observeEdgeRow } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import { initialTrafficMapStreamState, reduceTrafficMapStream } from "@/features/traffic-map/lib/traffic-map-stream-state";
import { edgeWithShares, eventOf, productionContainerSnapshot, viewOf } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import {
  FAKE_OBSERVE_SECRET, FAKE_OBSERVE_URL, createRoutedFetch, expectFailure, jsonBody, okValue,
} from "@/shared/lib/upstream-test-fakes";

const FROM = "2026-11-25T04:05:00.000Z";
const TO = "2026-11-25T04:10:00.000Z";

/** 관측 서버가 주는 서버별 한 줄(12-13 의 꼴 그대로). */
function shareRow(server: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    server, count: 7, status: { "2xx": 6, "3xx": 0, "4xx": 0, "5xx": 1, other: 0 }, error_rate: 1 / 7,
    p50: { le_ms: 50 }, p95: { gt_ms: 180_000 }, max_ms: 240, filling_count: 2, ...overrides,
  };
}

/** 선 한 줄 — byServer 가 undefined 면 칸을 두지 않는다(옛 관측 서버). */
function edgeRow(byServer: unknown): Record<string, unknown> {
  const row = observeEdgeRow(fakeEdge({ caller: "ci-master", service: "ci-agent", count: 14, status: { "2xx": 12, "3xx": 0, "4xx": 0, "5xx": 2, other: 0 }, fillingCount: 4 }));
  return byServer === undefined ? row : { ...row, by_server: byServer };
}

async function readMap(edges: Record<string, unknown>[]) {
  const fetch = createRoutedFetch(() => jsonBody({ success: true, data: { from: "2026-11-25T04:05:00Z", to: "2026-11-25T04:10:00Z", servers: [], edges } }));
  return createTrafficMapClient({ baseUrl: FAKE_OBSERVE_URL, secret: FAKE_OBSERVE_SECRET, fetch }).trafficMap(FROM, TO);
}

describe("관측 서버 클라이언트 — by_server", () => {
  it("선마다 받은 서버별 수를 읽는다 — 서버마다 한 줄 · 칸마다 값 그대로(분위수의 꼴 · 오류율 · 채우는 중)", async () => {
    const map = okValue(await readMap([edgeRow([shareRow("ci-agent-158"), shareRow("ci-agent-9", { count: 0, status: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, error_rate: null, p50: null, p95: null, max_ms: null })])]));
    expect(map.edges).toHaveLength(1);
    expect(map.edges[0].byServer).toEqual([
      {
        server: "ci-agent-158", count: 7, status: { "2xx": 6, "3xx": 0, "4xx": 0, "5xx": 1, other: 0 }, errorRate: 1 / 7,
        p50: { kind: "at_most", milliseconds: 50 }, p95: { kind: "over", milliseconds: 180_000 }, maxMilliseconds: 240, fillingCount: 2,
      },
      {
        server: "ci-agent-9", count: 0, status: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, errorRate: null,
        p50: null, p95: null, maxMilliseconds: null, fillingCount: 2,
      },
    ]);
    // 선 전체의 값은 서버별 몫과 따로 그대로 남는다(합치거나 덮지 않는다)
    expect(map.edges[0].count).toBe(14);
  });

  it("by_server 칸이 없으면 옛 관측 서버 — 지도는 읽히고 byServer 가 없다(빈 목록으로 메우지 않는다)", async () => {
    const map = okValue(await readMap([edgeRow(undefined)]));
    expect(map.edges).toHaveLength(1);
    expect("byServer" in map.edges[0]).toBe(false);
  });

  // 칸마다 하나씩 틀리게 — 나머지는 맞는 줄과 같다. 하나라도 틀리면 지도 전체를 못 읽은 것(unparseable)이다.
  const brokenShares: [string, unknown][] = [
    ["by_server 가 배열이 아님(객체)", { server: "ci-agent-9" }],
    ["by_server 가 null", null],
    ["by_server 가 글자", "ci-agent-9"],
    ["줄이 객체가 아님", ["ci-agent-9"]],
    ["server 없음", [(({ server: _server, ...rest }) => rest)(shareRow("ci-agent-9"))]],
    ["server 꼴 틀림(대문자 · 빈 글자)", [shareRow("CI_AGENT")]],
    ["server 가 빈 글자", [shareRow("")]],
    ["count 음수", [shareRow("ci-agent-9", { count: -1 })]],
    ["count 소수", [shareRow("ci-agent-9", { count: 1.5 })]],
    ["count 글자", [shareRow("ci-agent-9", { count: "7" })]],
    ["filling_count 없음", [(({ filling_count: _fillingCount, ...rest }) => rest)(shareRow("ci-agent-9"))]],
    ["filling_count 음수", [shareRow("ci-agent-9", { filling_count: -2 })]],
    ["status 없음", [(({ status: _status, ...rest }) => rest)(shareRow("ci-agent-9"))]],
    ["status 의 5xx 빠짐", [shareRow("ci-agent-9", { status: { "2xx": 6, "3xx": 0, "4xx": 0, other: 0 } })]],
    ["error_rate 가 1 초과", [shareRow("ci-agent-9", { error_rate: 1.5 })]],
    ["error_rate 음수", [shareRow("ci-agent-9", { error_rate: -0.1 })]],
    ["error_rate 글자", [shareRow("ci-agent-9", { error_rate: "0.1" })]],
    ["p50 의 칸이 둘 다", [shareRow("ci-agent-9", { p50: { le_ms: 50, gt_ms: 50 } })]],
    ["p95 가 수", [shareRow("ci-agent-9", { p95: 250 })]],
    ["max_ms 음수", [shareRow("ci-agent-9", { max_ms: -1 })]],
    ["여러 줄 가운데 하나만 틀림", [shareRow("ci-agent-158"), shareRow("ci-agent-9", { count: -1 })]],
  ];
  it.each(brokenShares)("by_server 가 있는데 꼴이 틀리면 지도 전체를 못 읽은 것 — %s", async (_label, byServer) => {
    expectFailure(await readMap([edgeRow(undefined), edgeRow(byServer)]), "unparseable");
  });

  it("같은 장치가 맞는 꼴은 읽는다(대조) — 위의 틀린 줄들과 같은 바탕의 맞는 줄", async () => {
    const map = okValue(await readMap([edgeRow(undefined), edgeRow([shareRow("ci-agent-158"), shareRow("ci-agent-9")])]));
    expect(map.edges.map((edge) => edge.byServer?.map((share) => share.server) ?? null)).toEqual([null, ["ci-agent-158", "ci-agent-9"]]);
  });
});

describe("브라우저가 사건을 다시 읽을 때 — 서버별 몫", () => {
  const view = viewOf([edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 9 },
    [{ server: "ci-agent-9", overrides: { count: 4 } }, { server: "ci-agent-158", overrides: { count: 5 } }])], productionContainerSnapshot());

  it("서버별 몫은 그대로 온다 — 옛 사건(몫 없음)도 읽힌다", () => {
    const received = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(view, 1)) });
    expect(received.brokenEvents).toBe(0);
    expect(received.shown!.map.ok && received.shown!.map.value.edges[0].byServer!.map((share) => [share.server, share.count])).toEqual([["ci-agent-9", 4], ["ci-agent-158", 5]]);
    const oldView = viewOf([edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 9 }, null)], productionContainerSnapshot());
    const old = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(oldView, 1)) });
    expect(old.brokenEvents).toBe(0);
    expect(old.shown!.map.ok && "byServer" in old.shown!.map.value.edges[0]).toBe(false);
  });

  it("꼴이 틀린 몫이 든 사건은 깨진 사건이다 — 앞의 그림을 그대로 둔다", () => {
    const first = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(view, 1)) });
    const event = JSON.parse(JSON.stringify(eventOf(view, 2)));
    event.map.value.edges[0].byServer[1].count = -5;
    const after = reduceTrafficMapStream(first, { type: "map", data: JSON.stringify(event) });
    expect(after.brokenEvents).toBe(1);
    expect(after.shown!.sequence).toBe(1);
    const notArray = JSON.parse(JSON.stringify(eventOf(view, 2)));
    notArray.map.value.edges[0].byServer = { server: "ci-agent-9" };
    expect(reduceTrafficMapStream(first, { type: "map", data: JSON.stringify(notArray) }).brokenEvents).toBe(1);
  });
});
