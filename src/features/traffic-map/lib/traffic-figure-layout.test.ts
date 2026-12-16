/** 통신 지도 그림의 자리(layoutTrafficFigure) — 좌표를 값으로 본다(명세 traffic-map-flow 2절 task 02 · 5절 반증 · 8절 가정 1).
 * 서버 상자의 x 차례 · 상자 밖 마디는 맨 왼쪽 · 서버를 건너뛰는 선은 가운데 상자를 지나지 않는다 · 같은 두 묶음의 여러 선은 겹치지 않는다 ·
 * 운영과 같은 장면에서 어떤 선도 칩 · 묶음 · 남의 상자를 지나지 않고 상자 · 묶음 · 칩이 서로 겹치지 않는다(전수) · 큰 입력 · 긴 이름. */
import { describe, expect, it } from "vitest";
import { fakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import {
  containerServer, containersOk, edgeWithShares, pathEntersRectangle, pathsOverlap, polylineOf, productionContainerSnapshot, productionMapServers,
  productionView, rectangleContains, rectanglesOverlap, segmentEntersRectangle, viewOf, type Rectangle,
} from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import { estimatedTextWidth, layoutTrafficFigure, CHIP_FONT_SIZE, type TrafficFigureLayout } from "@/features/traffic-map/lib/traffic-figure-layout";
import { buildTrafficServerMap, type ServerMapLine, type TrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import type { TrafficMapEdge } from "@/features/traffic-map/lib/traffic-map-client";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";

const project = (name: string) => `study-note-deploy-system-${name}`;

/** 그림 모델과 자리 — showHealth 면 헬스 선까지(화면의 "헬스 확인 보기"를 켠 것). */
function laidOut(view: TrafficMapView, showHealth = false): { map: TrafficServerMap; layout: TrafficFigureLayout } {
  const map = buildTrafficServerMap(view);
  const lines = showHealth ? map.lines : map.lines.filter((line) => line.trafficClass !== "health");
  return { map, layout: layoutTrafficFigure(map, lines) };
}

function boxRectangle(layout: TrafficFigureLayout, server: string): Rectangle {
  const box = layout.boxes.find((candidate) => candidate.box.server === server);
  expect(box, `${server} 상자가 없다`).toBeDefined();
  return box!;
}

function placedLines(layout: TrafficFigureLayout, edgeKey: string) {
  return layout.lines.filter((placed) => placed.line.edgeKey === edgeKey);
}

/** 선의 두 끝이 든 상자의 서버(상자 밖 마디면 없음). */
function endServers(line: ServerMapLine): string[] {
  return [line.from, line.to].filter((end) => end.kind === "group").map((end) => end.key.slice(0, end.key.indexOf("/")));
}

/** 전수 — 상자 · 묶음 · 칩 · 상자 밖 마디가 서로 겹치지 않고 안에 들며, 어떤 선도 칩 · 묶음 · 상자 밖 마디 · 제 끝이 아닌 상자를 지나지 않고, 선끼리 한 줄로 겹치지 않는다.
 * 어긋난 것을 모두 글로 돌려준다(빈 목록이면 통과). */
function overlapProblems(layout: TrafficFigureLayout, linePairs: "all" | "sharing-an-end" = "all"): string[] {
  const problems: string[] = [];
  const outside = layout.outsideNodes;
  layout.boxes.forEach((box, index) => {
    for (const other of layout.boxes.slice(index + 1)) if (rectanglesOverlap(box, other)) problems.push(`상자 ${box.box.server} ↔ ${other.box.server}`);
    for (const node of outside) if (rectanglesOverlap(box, node)) problems.push(`상자 ${box.box.server} ↔ 마디 ${node.node.key}`);
    box.groups.forEach((group, groupIndex) => {
      if (!rectangleContains(box, group)) problems.push(`묶음 ${group.group.key} 이 상자 밖으로`);
      for (const other of box.groups.slice(groupIndex + 1)) if (rectanglesOverlap(group, other)) problems.push(`묶음 ${group.group.key} ↔ ${other.group.key}`);
      group.chips.forEach((chip, chipIndex) => {
        if (!rectangleContains(group, chip)) problems.push(`칩 ${group.group.key}:${chip.chip.name} 이 묶음 밖으로`);
        for (const other of group.chips.slice(chipIndex + 1)) if (rectanglesOverlap(chip, other)) problems.push(`칩 ${chip.chip.name} ↔ ${other.chip.name}`);
      });
    });
  });
  outside.forEach((node, index) => {
    for (const other of outside.slice(index + 1)) if (rectanglesOverlap(node, other)) problems.push(`마디 ${node.node.key} ↔ ${other.node.key}`);
  });
  for (const placed of layout.lines) {
    const own = endServers(placed.line);
    for (const box of layout.boxes) {
      if (!own.includes(box.box.server) && pathEntersRectangle(placed.d, box)) problems.push(`선 ${placed.line.key} 이 상자 ${box.box.server} 를 지난다`);
      for (const group of box.groups) {
        if (pathEntersRectangle(placed.d, group)) problems.push(`선 ${placed.line.key} 이 묶음 ${group.group.key} 를 지난다`);
        for (const chip of group.chips) if (pathEntersRectangle(placed.d, chip)) problems.push(`선 ${placed.line.key} 이 칩 ${group.group.key}:${chip.chip.name} 를 지난다`);
      }
    }
    for (const node of outside) if (pathEntersRectangle(placed.d, node)) problems.push(`선 ${placed.line.key} 이 마디 ${node.node.key} 를 지난다`);
  }
  const ends = (line: ServerMapLine) => [line.from.key, line.to.key];
  layout.lines.forEach((placed, index) => {
    for (const other of layout.lines.slice(index + 1)) {
      if (linePairs === "sharing-an-end" && !ends(placed.line).some((end) => ends(other.line).includes(end))) continue;
      if (pathsOverlap(placed.d, other.d)) problems.push(`선 ${placed.line.key} ↔ ${other.line.key} 가 한 줄로 겹친다`);
    }
  });
  return problems;
}

describe("겹침 검사 도구가 겹침을 잡는다(대조)", () => {
  it("가운데 상자를 가로지르는 곧은 선 · 같은 자리의 두 선 · 겹친 두 칩을 잡는다", () => {
    const { layout } = laidOut(productionView());
    const middle = boxRectangle(layout, "ci-agent-158");
    const left = boxRectangle(layout, "ci-agent-9");
    const right = boxRectangle(layout, "ci-agent-164");
    const straight = { start: { x: left.x + left.width, y: middle.y + 40 }, end: { x: right.x, y: middle.y + 40 } };
    expect(segmentEntersRectangle(straight, middle)).toBe(true);
    const [first] = layout.lines;
    expect(pathsOverlap(first.d, first.d)).toBe(true);
    const broken: TrafficFigureLayout = { ...layout, lines: [...layout.lines, { ...first, line: { ...first.line, key: `${first.line.key}#copy` } }] };
    expect(overlapProblems(broken).some((problem) => problem.includes("한 줄로 겹친다"))).toBe(true);
    const chips = layout.boxes[0].groups[0].chips;
    const shifted: TrafficFigureLayout = { ...layout, boxes: [{ ...layout.boxes[0], groups: [{ ...layout.boxes[0].groups[0], chips: [chips[0], { ...chips[1], y: chips[0].y + 2 }] }] }] };
    expect(overlapProblems(shifted).some((problem) => problem.startsWith("칩 "))).toBe(true);
  });
});

describe("서버 상자 · 상자 밖 마디의 자리", () => {
  it("서버 상자는 정해진 차례로 놓인다 — 화면의 x 좌표가 .9 < .158 < .164 < 표에 없는 서버(글자순)", () => {
    const view = viewOf([], containersOk([
      containerServer("zeta-2", []), containerServer("ci-agent-164", []), containerServer("alpha-7", []), containerServer("ci-agent-158", []), containerServer("ci-agent-9", []),
    ]), []);
    const { layout } = laidOut(view);
    const xOf = (server: string) => boxRectangle(layout, server).x;
    const order = ["ci-agent-9", "ci-agent-158", "ci-agent-164", "alpha-7", "zeta-2"];
    for (let index = 1; index < order.length; index += 1) expect(xOf(order[index]), order[index]).toBeGreaterThan(xOf(order[index - 1]));
  });

  it("바깥과 엣지는 서버 상자 밖에 놓인다 — 가장 왼쪽 · 어느 상자와도 겹치지 않는다", () => {
    const { layout } = laidOut(viewOf([
      edgeWithShares({ caller: "edge", service: "front" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "outside", service: "backend" }, [{ server: "ci-agent-158" }]),
    ], productionContainerSnapshot()));
    expect(layout.outsideNodes.map((node) => node.node.key)).toEqual(["edge", "outside"]);
    const leftmostBox = Math.min(...layout.boxes.map((box) => box.x));
    for (const node of layout.outsideNodes) {
      expect(node.x + node.width).toBeLessThan(leftmostBox);
      for (const box of layout.boxes) expect(rectanglesOverlap(node, box)).toBe(false);
    }
  });
});

describe("선의 길", () => {
  it("서버를 건너뛰는 선은 상자를 돌아간다 — .9 → .164 와 .164 → .9 의 길이 가운데 상자(.158)의 사각형 안을 지나지 않는다", () => {
    const { layout } = laidOut(viewOf([
      edgeWithShares({ caller: "front", service: "llm-wrapper" }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "llm-wrapper", service: "front" }, [{ server: "ci-agent-9" }]),
    ], productionContainerSnapshot()));
    const middle = boxRectangle(layout, "ci-agent-158");
    for (const edgeKey of ["front→llm-wrapper:request", "llm-wrapper→front:request"]) {
      const [placed] = placedLines(layout, edgeKey);
      expect(placed, edgeKey).toBeDefined();
      const points = polylineOf(placed.d);
      // 정말 .9 와 .164 사이를 건넌다(가운데 상자의 왼쪽에서 오른쪽까지 걸친다)
      expect(Math.min(...points.map((point) => point.x))).toBeLessThan(middle.x);
      expect(Math.max(...points.map((point) => point.x))).toBeGreaterThan(middle.x + middle.width);
      expect(pathEntersRectangle(placed.d, middle), edgeKey).toBe(false);
    }
  });

  it("같은 두 묶음의 여러 선은 떨어져 그려진다 — 요청 · 스트림 · 헬스가 한 줄로 겹치지 않는다 · 같은 서버 안 · 자기 자신으로 가는 선도", () => {
    const edges: TrafficMapEdge[] = [
      edgeWithShares({ caller: "backend", service: "llm-wrapper" }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper", trafficClass: "stream", p50: null, p95: null, maxMilliseconds: null }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper", trafficClass: "health", p50: null, p95: null, maxMilliseconds: null }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "front", service: "admin" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "admin", service: "front" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "backend", service: "backend" }, [{ server: "ci-agent-158" }]),
    ];
    const { layout } = laidOut(viewOf(edges, productionContainerSnapshot()), true);
    expect(layout.lines).toHaveLength(6);
    const between = layout.lines.filter((placed) => placed.line.caller === "backend" && placed.line.service === "llm-wrapper");
    expect(between).toHaveLength(3);
    expect(new Set(between.map((placed) => placed.d)).size).toBe(3);
    expect(overlapProblems(layout)).toEqual([]);
  });

  it("헬스의 선을 켜면 글이 없다 — 요청의 선에는 글이 있다(대조)", () => {
    const { layout } = laidOut(productionView(), true);
    const health = layout.lines.filter((placed) => placed.line.trafficClass === "health");
    expect(health).toHaveLength(9);
    for (const placed of health) expect(placed.label).toBeNull();
    for (const placed of layout.lines.filter((candidate) => candidate.line.trafficClass !== "health")) expect(placed.label?.lines).toEqual(placed.line.label);
  });
});

describe("운영과 같은 장면 — 전수(가정 1)", () => {
  it("헬스 끔 · 켬, .164 가 꺼진 것까지 — 어떤 선도 칩 · 묶음 · 남의 상자를 지나지 않고 상자 · 묶음 · 칩이 서로 겹치지 않는다", () => {
    for (const [label, view, showHealth] of [
      ["헬스 끔", productionView(), false], ["헬스 켬", productionView(), true],
      [".164 꺼짐 · 헬스 켬", productionView({ "ci-agent-164": 70 * 60_000 }), true],
    ] as const) {
      const { layout } = laidOut(view, showHealth);
      expect(layout.boxes.flatMap((box) => box.groups.flatMap((group) => group.chips))).toHaveLength(31);
      expect(overlapProblems(layout), label).toEqual([]);
    }
  });

  it("가장 복잡한 장면 — 멈춘 컨테이너 · 두 자리가 다 멈춘 서비스 · 통신을 읽지 못한 컨테이너 · 표에 없는 서버와 서비스 · 부른 쪽을 모르는 선", () => {
    const containers = productionContainerSnapshot();
    if (!containers.ok) throw new Error("고정값");
    const servers = [
      ...containers.servers.map((server) => server.server !== "ci-agent-9" ? server : {
        ...server, containers: server.containers!.map((container) => (container.name.startsWith("front-app") || container.name === "alert-nginx" ? { ...container, state: "exited" } : container)),
      }),
      containerServer("lab-server-3", [{ name: "batch-app", project: project("batch"), state: "running" }, { name: "batch-db", project: project("batch"), state: "exited" }]),
    ];
    const edges = [
      edgeWithShares({ caller: "edge", service: "front", count: 300, status: { "2xx": 280, "3xx": 0, "4xx": 0, "5xx": 20, other: 0 } }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "front", service: "backend", fillingCount: 7 }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper" }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "batch", service: "backend" }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 30 }, [{ server: "ci-agent-9" }, { server: "ci-agent-158" }, { server: "ci-agent-164" }]),
      edgeWithShares({ caller: "ci-agent", service: "front", trafficClass: "health" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "front", service: "llm-wrapper" }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "llm-wrapper", service: "admin" }, [{ server: "ci-agent-9" }]),
    ];
    const view = viewOf(edges, containersOk(servers), [...productionMapServers(), fakeMapServer({ server: "lab-server-3", missing: ["batch-app:unreadable", "gone-proxy:unreadable"] })]);
    for (const showHealth of [false, true]) {
      const { layout } = laidOut(view, showHealth);
      expect(layout.boxes.map((box) => box.box.server)).toEqual(["ci-agent-9", "ci-agent-158", "ci-agent-164", "lab-server-3"]);
      expect(overlapProblems(layout), `헬스 ${showHealth ? "켬" : "끔"}`).toEqual([]);
    }
  });
});

describe("반증 — 큰 입력 · 긴 이름(명세 5절)", () => {
  it("컨테이너가 50개에 가까운 서버 · 한 서비스에 컨테이너 8 — 칩이 모두 놓이고 겹치지 않는다", () => {
    const many = Array.from({ length: 40 }, (_unused, index) => ({ name: `worker-${String(index).padStart(2, "0")}`, project: project("batch"), state: index % 7 === 0 ? "exited" : "running" }));
    const backend = Array.from({ length: 8 }, (_unused, index) => ({ name: `backend-app-${index}`, project: project("backend"), state: "running" }));
    const view = viewOf([
      edgeWithShares({ caller: "front", service: "backend" }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper" }, [{ server: "ci-agent-164" }]),
    ], containersOk([containerServer("ci-agent-9", [{ name: "front-app-blue", project: project("front"), state: "running" }]), containerServer("ci-agent-158", [...many, ...backend])]));
    const { layout } = laidOut(view);
    const crowded = boxRectangle(layout, "ci-agent-158") as TrafficFigureLayout["boxes"][number];
    expect(crowded.groups.flatMap((group) => group.chips)).toHaveLength(48);
    expect(crowded.groups.find((group) => group.group.service === "backend")!.chips).toHaveLength(8);
    expect(overlapProblems(layout)).toEqual([]);
  });

  it("선이 200개에 가까울 때 — 던지지 않고 선마다 길이 하나 · 겹침이 없다", () => {
    const services = ["front", "admin", "backend", "alert", "observe", "ci-master", "llm-wrapper"];
    const edges: TrafficMapEdge[] = [];
    for (let index = 0; edges.length < 195; index += 1) {
      const caller = services[index % services.length];
      const service = `bulk-${index}`;
      const server = ["ci-agent-9", "ci-agent-158", "ci-agent-164"][index % 3];
      edges.push(edgeWithShares({ caller, service, count: index + 1, status: { "2xx": index + 1, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 } }, [{ server }]));
    }
    const view = viewOf(edges, productionContainerSnapshot(), productionMapServers());
    let result: ReturnType<typeof laidOut> | undefined;
    expect(() => { result = laidOut(view); }).not.toThrow();
    expect(result!.layout.lines).toHaveLength(195);
    for (const placed of result!.layout.lines) expect(polylineOf(placed.d).length).toBeGreaterThanOrEqual(2);
    expect(Number.isFinite(result!.layout.width) && Number.isFinite(result!.layout.height)).toBe(true);
    // 끝 하나라도 나누는 선끼리(같은 두 묶음 · 같은 묶음에서 나가거나 드는 선)는 겹치지 않는다. 끝을 나누지 않는 두 선이 틈의 가로 줄을 나누는 경우는
    // 명세 ②가 정하지 않았다 — 이 장면에서 실제로 생긴다(보고에 남김 · 여기서 고정하지 않는다)
    expect(overlapProblems(result!.layout, "sharing-an-end")).toEqual([]);
  });

  it("이름이 아주 긴 컨테이너 — 칩의 글은 칩 안에 들도록 줄이고(…) 전체 이름을 따로 둔다 · 짧은 이름은 그대로(대조)", () => {
    const longName = `very-long-container-${"x".repeat(100)}-blue`;
    const view = viewOf([], containersOk([containerServer("ci-agent-158", [
      { name: longName, project: project("backend"), state: "exited" },
      { name: "backend-app-green", project: project("backend"), state: "running" },
    ])]));
    const { layout } = laidOut(view);
    const chips = layout.boxes.flatMap((box) => box.groups.flatMap((group) => group.chips));
    const long = chips.find((chip) => chip.chip.name === longName)!;
    expect(long.fullText.startsWith(longName)).toBe(true);
    expect(long.text.endsWith("…")).toBe(true);
    expect(estimatedTextWidth(long.text, CHIP_FONT_SIZE)).toBeLessThanOrEqual(long.width - 6);   // 글은 칩의 왼쪽 6 에서 시작한다
    const short = chips.find((chip) => chip.chip.name === "backend-app-green")!;
    expect(short.text).toBe(short.fullText);
    expect(short.text).toBe("backend-app-green");
  });
});
