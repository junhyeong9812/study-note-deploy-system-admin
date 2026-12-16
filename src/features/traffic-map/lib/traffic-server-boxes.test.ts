/** 통신 지도의 그림 모델(buildTrafficServerMap) — 명세 traffic-map-flow 2절 task 02 의 불변식을 순수 함수로 본다.
 * 서버 상자(합친 목록 · 정해진 차례 · 바깥과 엣지는 상자 밖) · 서비스 묶음(운영의 컨테이너 31 전부 · 이름의 표 · 그 밖) · 칩의 갈래(실행 중 · 쉬는 자리 · 멈춤 · 상태 모름) ·
 * 없는 정보(컨테이너 · 자원 지표 · 서버별 수) · 선(받는 쪽은 기록된 서버 · 서버마다 · 부른 쪽을 모르면 상자 밖 · 굵기 · 색 · 헬스) · 통신을 읽지 못한 컨테이너. */
import { describe, expect, it } from "vitest";
import { fakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import {
  PRODUCTION_CONTAINERS, containerServer, containersOk, edgeWithShares, productionContainerSnapshot, productionEdges, productionView, viewOf,
} from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import { buildTrafficServerMap, type TrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import { TRAFFIC_MAP_EDGE_LIMIT, buildTrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";

const OTHER = "그 밖";

/** 서버마다 [묶음의 서비스(그 밖은 "그 밖"), 든 컨테이너 이름(글자순) — 목록이 없으면 null]. */
function groupsByServer(map: TrafficServerMap): Record<string, [string, string[] | null][]> {
  return Object.fromEntries(map.boxes.map((box) => [box.server, box.groups.map((group) => [
    group.service ?? OTHER, group.containers === null ? null : group.containers.map((chip) => chip.name).sort(),
  ] as [string, string[] | null])]));
}

function chipKinds(map: TrafficServerMap, server: string): Record<string, string> {
  const box = map.boxes.find((candidate) => candidate.server === server);
  expect(box, `${server} 상자가 없다`).toBeDefined();
  return Object.fromEntries(box!.groups.flatMap((group) => group.containers ?? []).map((chip) => [chip.name, chip.kind]));
}

function linesOf(map: TrafficServerMap, edgeKey: string) {
  return map.lines.filter((line) => line.edgeKey === edgeKey);
}

const project = (name: string) => `study-note-deploy-system-${name}`;

describe("서버 상자", () => {
  it("서버마다 상자를 그린다 — 자원 지표만 아는 서버 · 통신만 아는 서버 · 둘 다 아는 서버가 합쳐져 한 번씩", () => {
    const view = viewOf(
      [edgeWithShares({ caller: "front", service: "backend" }, [{ server: "ci-agent-158" }]), edgeWithShares({ caller: "backend", service: "llm-wrapper" }, [{ server: "ci-agent-164" }])],
      containersOk([
        containerServer("ci-agent-9", [{ name: "front-app-blue", project: project("front"), state: "running" }]),
        containerServer("resource-only-1", [{ name: "lonely-app", project: project("lonely"), state: "running" }]),
      ]),
      [fakeMapServer({ server: "ci-agent-9" }), fakeMapServer({ server: "traffic-only-1" })],
    );
    const servers = buildTrafficServerMap(view).boxes.map((box) => box.server);
    // 자원 지표만: resource-only-1 · 통신(수집 상태)만: traffic-only-1 · 통신(선의 몫)만: ci-agent-158 · ci-agent-164 · 둘 다: ci-agent-9
    expect([...servers].sort()).toEqual(["ci-agent-158", "ci-agent-164", "ci-agent-9", "resource-only-1", "traffic-only-1"]);
    expect(new Set(servers).size).toBe(servers.length);
  });

  it("서버 상자는 정해진 차례로 놓인다 — 입력의 차례를 섞어도 .9 → .158 → .164 → 표에 없는 서버는 글자순", () => {
    const view = viewOf([], containersOk([
      containerServer("zeta-2", []), containerServer("ci-agent-164", []), containerServer("alpha-7", []), containerServer("ci-agent-9", []),
    ]), [fakeMapServer({ server: "mid-5" }), fakeMapServer({ server: "ci-agent-158" })]);
    expect(buildTrafficServerMap(view).boxes.map((box) => box.server)).toEqual(["ci-agent-9", "ci-agent-158", "ci-agent-164", "alpha-7", "mid-5", "zeta-2"]);
    // 표의 서버를 거꾸로 넣어도 같다(입력의 차례를 따르지 않는다)
    const reversed = viewOf([], containersOk([containerServer("ci-agent-164", []), containerServer("ci-agent-158", []), containerServer("ci-agent-9", [])]), []);
    expect(buildTrafficServerMap(reversed).boxes.map((box) => box.server)).toEqual(["ci-agent-9", "ci-agent-158", "ci-agent-164"]);
  });

  it("바깥과 엣지는 서버 상자 밖에 놓인다 — 어느 상자의 묶음도 아니다", () => {
    const map = buildTrafficServerMap(viewOf([
      edgeWithShares({ caller: "edge", service: "front" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "outside", service: "backend" }, [{ server: "ci-agent-158" }]),
    ], productionContainerSnapshot()));
    expect(map.outsideNodes.map((node) => [node.name, node.kind])).toEqual([["edge", "entry"], ["outside", "entry"]]);
    const groupServices = map.boxes.flatMap((box) => box.groups.map((group) => group.service));
    expect(groupServices).not.toContain("edge");
    expect(groupServices).not.toContain("outside");
    expect(map.boxes.map((box) => box.server)).not.toContain("edge");
    expect(linesOf(map, "edge→front:request")[0].from).toEqual({ kind: "outside", key: "edge" });
    expect(linesOf(map, "outside→backend:request")[0].from).toEqual({ kind: "outside", key: "outside" });
  });
});

describe("서비스 묶음", () => {
  it("컨테이너를 서비스 묶음으로 나눈다 — 운영의 31 전부: 묶음마다 든 컨테이너 · 합 31 · 빠진 것 0", () => {
    const map = buildTrafficServerMap(productionView());
    const grouped = groupsByServer(map);
    const sorted = (names: string[]) => [...names].sort();
    const asSets = (groups: [string, string[] | null][]) => Object.fromEntries(groups.map(([service, names]) => [service, names]));
    expect(asSets(grouped["ci-agent-9"])).toEqual({
      front: sorted(["front-app-blue", "front-app-green", "front-nginx"]),
      admin: sorted(["admin-app-blue", "admin-app-green", "admin-nginx"]),
      alert: sorted(["alert-app-blue", "alert-app-green", "alert-nginx"]),
      "ci-master": ["ci-cd-master"],
      "ci-agent": ["ci-cd-agent"],
    });
    expect(asSets(grouped["ci-agent-158"])).toEqual({
      backend: sorted(["backend-app-blue", "backend-app-green", "backend-embedding", "backend-es", "backend-nginx", "backend-postgres", "backend-redis", "backend-redis-aof-rewrite"]),
      observe: sorted(["observe-app-blue", "observe-app-green", "observe-nginx", "observe-postgres"]),
      "ci-agent": ["ci-cd-agent"],
      [OTHER]: sorted(["claude-runner", "runner-app"]),
    });
    expect(asSets(grouped["ci-agent-164"])).toEqual({
      "llm-wrapper": sorted(["llm-nginx", "llm-ollama", "llm-wrapper-blue", "llm-wrapper-green"]),
      "ci-agent": ["ci-cd-agent"],
    });
    // 합 31 · 서버마다 받은 것과 칩이 같다(빠진 것 0 · 둘로 든 것 0)
    const chipCount = map.boxes.flatMap((box) => box.groups.flatMap((group) => group.containers ?? [])).length;
    expect(chipCount).toBe(31);
    for (const entry of PRODUCTION_CONTAINERS) {
      const names = map.boxes.find((box) => box.server === entry.server)!.groups.flatMap((group) => (group.containers ?? []).map((chip) => chip.name));
      expect(sorted(names), entry.server).toEqual(sorted(entry.containers.map((container) => container.name)));
    }
  });

  it("서버 안 서비스 묶음은 화면 → 서비스 → 뒤쪽 → 그 밖의 차례다(명세의 기본으로 정한 것)", () => {
    const grouped = groupsByServer(buildTrafficServerMap(productionView()));
    expect(grouped["ci-agent-9"].map(([service]) => service)).toEqual(["front", "admin", "alert", "ci-master", "ci-agent"]);
    expect(grouped["ci-agent-158"].map(([service]) => service)).toEqual(["backend", "observe", "ci-agent", OTHER]);
    expect(grouped["ci-agent-164"].map(([service]) => service)).toEqual(["llm-wrapper", "ci-agent"]);
  });

  it("이름이 다른 서비스는 표로 잇는다 — llm → llm-wrapper · ci-cd 의 ci-cd-master → ci-master · ci-cd-agent → ci-agent", () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-9", [
      { name: "llm-wrapper-blue", project: project("llm"), state: "running" },
      { name: "ci-cd-master", project: project("ci-cd"), state: "running" },
      { name: "ci-cd-agent", project: project("ci-cd"), state: "running" },
    ])]));
    expect(groupsByServer(buildTrafficServerMap(view))["ci-agent-9"]).toEqual([
      ["ci-master", ["ci-cd-master"]], ["llm-wrapper", ["llm-wrapper-blue"]], ["ci-agent", ["ci-cd-agent"]],
    ]);
  });

  it("이어지지 않는 컨테이너는 그 밖 묶음에 든다 — 운영의 둘 · 프로젝트가 없는 것 · 모르는 프로젝트 · ci-cd 의 표에 없는 컨테이너", () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-158", [
      { name: "claude-runner", project: project("claude"), state: "running" },
      { name: "runner-app", project: project("runner"), state: "running" },
      { name: "no-project-app", project: null, state: "running" },
      { name: "batch-worker", project: project("batch"), state: "running" },
      { name: "ci-cd-sidecar", project: project("ci-cd"), state: "running" },
      { name: "backend-app-blue", project: project("backend"), state: "running" },
    ])]));
    expect(groupsByServer(buildTrafficServerMap(view))["ci-agent-158"]).toEqual([
      ["backend", ["backend-app-blue"]],
      [OTHER, ["batch-worker", "ci-cd-sidecar", "claude-runner", "no-project-app", "runner-app"]],
    ]);
  });
});

describe("칩", () => {
  it("컨테이너마다 칩을 그린다 — 받은 상태 낱말 그대로 · 이름 하나에 칩 하나", () => {
    const map = buildTrafficServerMap(productionView());
    for (const entry of PRODUCTION_CONTAINERS) {
      const chips = map.boxes.find((box) => box.server === entry.server)!.groups.flatMap((group) => group.containers ?? []);
      expect(chips.map((chip) => [chip.name, chip.state]).sort()).toEqual(entry.containers.map((container) => [container.name, container.state]).sort());
    }
  });

  it("쉬는 자리는 흐리게 그린다 — 같은 서비스의 다른 자리가 실행 중인데 exited 인 앱 컨테이너만(nginx · DB 가 exited 면 아니다)", () => {
    const map = buildTrafficServerMap(productionView());
    const idle = map.boxes.flatMap((box) => box.groups.flatMap((group) => group.containers ?? [])).filter((chip) => chip.kind === "idle_slot").map((chip) => chip.name).sort();
    expect(idle).toEqual(["admin-app-green", "alert-app-blue", "backend-app-green", "front-app-green", "llm-wrapper-green", "observe-app-blue"]);
    const running = map.boxes.flatMap((box) => box.groups.flatMap((group) => group.containers ?? [])).filter((chip) => chip.kind === "running");
    expect(running).toHaveLength(25);

    const withStoppedParts = viewOf([], containersOk([containerServer("ci-agent-158", [
      { name: "backend-app-blue", project: project("backend"), state: "running" },
      { name: "backend-app-green", project: project("backend"), state: "exited" },
      { name: "backend-nginx", project: project("backend"), state: "exited" },
      { name: "backend-postgres", project: project("backend"), state: "exited" },
    ])]));
    expect(chipKinds(buildTrafficServerMap(withStoppedParts), "ci-agent-158")).toEqual({
      "backend-app-blue": "running", "backend-app-green": "idle_slot", "backend-nginx": "stopped", "backend-postgres": "stopped",
    });
  });

  it("멈춘 컨테이너는 문제로 그린다 — 쉬는 자리가 아닌데 실행 중이 아니면(exited · restarting · dead 인 자리)", () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-158", [
      { name: "backend-redis", project: project("backend"), state: "exited" },
      { name: "backend-es", project: project("backend"), state: "restarting" },
      { name: "observe-app-blue", project: project("observe"), state: "dead" },
      { name: "observe-app-green", project: project("observe"), state: "running" },
    ])]));
    expect(chipKinds(buildTrafficServerMap(view), "ci-agent-158")).toEqual({
      "backend-redis": "stopped", "backend-es": "stopped", "observe-app-blue": "stopped", "observe-app-green": "running",
    });
  });

  it("두 자리가 다 멈추면 쉬는 자리가 아니다 — 둘 다 멈춤", () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-9", [
      { name: "front-app-blue", project: project("front"), state: "exited" },
      { name: "front-app-green", project: project("front"), state: "exited" },
      { name: "front-nginx", project: project("front"), state: "running" },
    ])]));
    expect(chipKinds(buildTrafficServerMap(view), "ci-agent-9")).toEqual({ "front-app-blue": "stopped", "front-app-green": "stopped", "front-nginx": "running" });
  });

  it("값이 오래된 서버는 흐리게 그린다 — stale 표시 · N분 전 · 그 안의 칩은 하나도 실행 중이 아니다(대조: 오래되지 않은 서버는 실행 중)", () => {
    const map = buildTrafficServerMap(productionView({ "ci-agent-164": 70 * 60_000 + 59_000 }));
    const stale = map.boxes.find((box) => box.server === "ci-agent-164")!;
    expect(stale.stale).toBe(true);
    expect(stale.staleMinutes).toBe(70);
    expect(Object.values(chipKinds(map, "ci-agent-164"))).not.toContain("running");
    expect(Object.values(chipKinds(map, "ci-agent-164"))).not.toContain("idle_slot");
    expect(Object.keys(chipKinds(map, "ci-agent-164"))).toHaveLength(5);
    const fresh = map.boxes.find((box) => box.server === "ci-agent-9")!;
    expect(fresh.stale).toBe(false);
    expect(Object.values(chipKinds(map, "ci-agent-9"))).toContain("running");
    // 같은 서버가 오래되지 않았으면 실행 중이 보인다(같은 장치가 "있다"를 잡는다)
    expect(Object.values(chipKinds(buildTrafficServerMap(productionView()), "ci-agent-164"))).toContain("running");
  });
});

describe("상태 낱말 — 도커의 닫힌 목록만 그 낱말로", () => {
  /** [받은 상태, 칩의 갈래, 칩에 실리는 상태] — 쉬는 자리를 가르지 않게 자리가 아닌 이름(`word-<차례>`)에 하나씩. */
  const cases: [string | null, string, string | null][] = [
    ["created", "stopped", "created"], ["running", "running", "running"], ["restarting", "stopped", "restarting"], ["paused", "stopped", "paused"],
    ["exited", "stopped", "exited"], ["removing", "stopped", "removing"], ["dead", "stopped", "dead"],
    ["Up 3 hours", "unknown", "unrecognized"], ["weird-state-zz", "unknown", "unrecognized"], ["", "unknown", "unrecognized"],
    ["10.20.30.40 failing", "unknown", "unrecognized"], ["q".repeat(200), "unknown", "unrecognized"], ["RUNNING", "unknown", "unrecognized"],
    [null, "unknown", null],
  ];

  it("낱말마다의 갈래 — 목록 안은 지금의 판정 그대로 · 목록 밖(모르는 낱말 · 빈 글자 · 긴 글 · 주소가 든 글)은 상태 모름이고 원문을 싣지 않는다", () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-158",
      cases.map(([state], index) => ({ name: `word-${index}`, project: project("backend"), state })))]));
    const chips = buildTrafficServerMap(view).boxes[0].groups.flatMap((group) => group.containers ?? []);
    expect(cases.map(([state], index) => {
      const chip = chips.find((candidate) => candidate.name === `word-${index}`)!;
      return [state, chip.kind, chip.state];
    })).toEqual(cases);
  });

  it("목록 밖 낱말의 자리는 쉬는 자리를 만들지 않는다 — 다른 자리가 실행 중이어도 상태 모름(대조: exited 면 쉬는 자리)", () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-9", [
      { name: "front-app-blue", project: project("front"), state: "running" },
      { name: "front-app-green", project: project("front"), state: "Exited (0) 2 hours ago" },
      { name: "admin-app-blue", project: project("admin"), state: "running" },
      { name: "admin-app-green", project: project("admin"), state: "exited" },
    ])]));
    expect(chipKinds(buildTrafficServerMap(view), "ci-agent-9")).toEqual({
      "front-app-blue": "running", "front-app-green": "unknown", "admin-app-blue": "running", "admin-app-green": "idle_slot",
    });
  });
});

describe("값의 낡음을 모르는 서버", () => {
  it("stale 이 없으면(null) 상자에 그 사실을 싣고 칩은 상태 모름 — 실행 중의 색을 쓰지 않는다(대조: stale false 는 실행 중 · true 는 오래된 값)", () => {
    const containers = [{ name: "backend-app-blue", project: project("backend"), state: "running" }, { name: "backend-nginx", project: project("backend"), state: "exited" }];
    const map = buildTrafficServerMap(viewOf([], containersOk([
      containerServer("ci-agent-158", containers, { stale: null, ageMilliseconds: null }),
      containerServer("ci-agent-9", containers.map((container) => ({ ...container })), { stale: false }),
      containerServer("ci-agent-164", containers.map((container) => ({ ...container })), { stale: true, ageMilliseconds: 5 * 60_000 }),
    ])));
    const box = (server: string) => map.boxes.find((candidate) => candidate.server === server)!;
    expect([box("ci-agent-158").stale, box("ci-agent-158").freshnessUnknown]).toEqual([false, true]);
    expect(Object.values(chipKinds(map, "ci-agent-158"))).toEqual(["unknown", "unknown"]);
    expect([box("ci-agent-9").stale, box("ci-agent-9").freshnessUnknown]).toEqual([false, false]);
    expect(chipKinds(map, "ci-agent-9")).toEqual({ "backend-app-blue": "running", "backend-nginx": "stopped" });
    expect([box("ci-agent-164").stale, box("ci-agent-164").freshnessUnknown, box("ci-agent-164").staleMinutes]).toEqual([true, false, 5]);
  });
});

describe("없는 정보", () => {
  it("컨테이너 정보가 없어도 서비스는 보인다 — 통신은 아는데 자원 지표에 없는 서버 · 서비스는 상자와 묶음이 있고 칩은 없다(null)", () => {
    const view = viewOf([
      edgeWithShares({ caller: "backend", service: "llm-wrapper" }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "alert", service: "observe" }, null),   // observe 의 컨테이너는 어디에도 없다 — 이름의 표(ci-agent-158)
    ], containersOk([containerServer("ci-agent-158", [{ name: "backend-app-blue", project: project("backend"), state: "running" }])]),
    [fakeMapServer({ server: "ci-agent-158" }), fakeMapServer({ server: "ci-agent-164" }), fakeMapServer({ server: "traffic-only-1" })]);
    const map = buildTrafficServerMap(view);
    const grouped = groupsByServer(map);
    expect(grouped["ci-agent-164"]).toEqual([["llm-wrapper", null]]);
    expect(grouped["ci-agent-158"]).toEqual([["backend", ["backend-app-blue"]], ["observe", null]]);
    expect(grouped["traffic-only-1"]).toEqual([]);
    expect(map.boxes.find((box) => box.server === "ci-agent-164")!.containersKnown).toBe(false);
    expect(map.boxes.find((box) => box.server === "ci-agent-158")!.containersKnown).toBe(true);
    // 선이 갈 곳이 사라지지 않는다
    expect(linesOf(map, "backend→llm-wrapper:request")[0].to).toEqual({ kind: "group", key: "ci-agent-164/llm-wrapper" });
    expect(linesOf(map, "alert→observe:request")[0].to).toEqual({ kind: "group", key: "ci-agent-158/observe" });
  });

  it("자원 지표가 없어도 지도는 뜬다 — 상자와 서비스는 이름의 표로 · 선은 모두 · 받지 못한 까닭이 실린다", () => {
    const edges = productionEdges();
    const map = buildTrafficServerMap(viewOf(edges, { ok: false, reason: "timeout" }, [fakeMapServer({ server: "ci-agent-158" })]));
    expect(map.containersFailure).toBe("timeout");
    expect(map.containersAt).toBeNull();
    expect(map.boxes.map((box) => box.server)).toEqual(["ci-agent-9", "ci-agent-158", "ci-agent-164"]);
    expect(map.boxes.flatMap((box) => box.groups.flatMap((group) => group.containers ?? []))).toEqual([]);
    // 선에 나오는 이름(부른 쪽 alert · ci-agent 포함)은 모두 이름의 표의 집 서버에 묶음으로
    expect(groupsByServer(map)["ci-agent-9"].map(([service]) => service)).toEqual(["front", "admin", "alert", "ci-agent"]);
    expect(groupsByServer(map)["ci-agent-158"].map(([service]) => service)).toEqual(["backend", "observe", "ci-agent"]);
    expect(groupsByServer(map)["ci-agent-164"].map(([service]) => service)).toEqual(["llm-wrapper", "ci-agent"]);
    expect(map.lines).toHaveLength(edges.length);
    // 대조: 받았으면 까닭이 없다
    expect(buildTrafficServerMap(productionView()).containersFailure).toBeNull();
  });

  it("서버별 수가 없어도 그림을 그린다 — 받는 쪽은 이름으로 · 여러 서버에 있는 서비스의 선은 한 곳으로 · 그 사실을 싣는다", () => {
    const edges = [
      edgeWithShares({ caller: "front", service: "backend" }, null),
      edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 9 }, null),
    ];
    const map = buildTrafficServerMap(viewOf(edges, productionContainerSnapshot()));
    expect(map.byServerMissing).toBe(true);
    expect(linesOf(map, "front→backend:request").map((line) => [line.server, line.to])).toEqual([["ci-agent-158", { kind: "group", key: "ci-agent-158/backend" }]]);
    expect(linesOf(map, "ci-master→ci-agent:request")).toHaveLength(1);
    expect(map.mergedServices).toEqual(["ci-agent"]);
    // 대조: 서버별 수가 있으면 갈리고 알릴 것이 없다
    const withShares = buildTrafficServerMap(viewOf([edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 9 },
      [{ server: "ci-agent-9", overrides: { count: 3 } }, { server: "ci-agent-158", overrides: { count: 3 } }, { server: "ci-agent-164", overrides: { count: 3 } }])], productionContainerSnapshot()));
    expect(withShares.byServerMissing).toBe(false);
    expect(withShares.mergedServices).toEqual([]);
    expect(linesOf(withShares, "ci-master→ci-agent:request")).toHaveLength(3);
  });
});

describe("선", () => {
  it("받는 쪽의 서버는 기록된 값으로 정한다 — 이름의 표나 컨테이너가 다른 서버를 가리켜도 by_server 의 서버", () => {
    const recorded = buildTrafficServerMap(viewOf([edgeWithShares({ caller: "front", service: "backend" }, [{ server: "ci-agent-164" }])], productionContainerSnapshot()));
    expect(linesOf(recorded, "front→backend:request").map((line) => [line.server, line.to])).toEqual([["ci-agent-164", { kind: "group", key: "ci-agent-164/backend" }]]);
    expect(groupsByServer(recorded)["ci-agent-164"].map(([service]) => service)).toContain("backend");
    // 대조: 기록이 없으면 컨테이너가 있는 곳
    const named = buildTrafficServerMap(viewOf([edgeWithShares({ caller: "front", service: "backend" }, null)], productionContainerSnapshot()));
    expect(linesOf(named, "front→backend:request")[0].server).toBe("ci-agent-158");
  });

  it("여러 서버가 받은 선은 서버마다 그린다 — 그 서버의 수로(선 위의 글도)", () => {
    const edge = edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 60, status: { "2xx": 57, "3xx": 0, "4xx": 0, "5xx": 3, other: 0 } }, [
      { server: "ci-agent-158", overrides: { count: 10, status: { "2xx": 10, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, p95: { le_ms: 100 } } },
      { server: "ci-agent-164", overrides: { count: 20, status: { "2xx": 17, "3xx": 0, "4xx": 0, "5xx": 3, other: 0 }, p95: { gt_ms: 180_000 }, fillingCount: 4 } },
      { server: "ci-agent-9", overrides: { count: 30, status: { "2xx": 30, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, p95: { le_ms: 2500 } } },
    ]);
    const lines = linesOf(buildTrafficServerMap(viewOf([edge], productionContainerSnapshot())), "ci-master→ci-agent:request");
    expect(lines.map((line) => [line.server, line.to, line.count, line.fillingCount, line.errorRate, line.tone, line.label])).toEqual([
      ["ci-agent-158", { kind: "group", key: "ci-agent-158/ci-agent" }, 10, 0, 0, "normal", ["10건", "95% ≤ 100ms · 오류 0.0%"]],
      ["ci-agent-164", { kind: "group", key: "ci-agent-164/ci-agent" }, 20, 4, 0.15, "danger", ["20건 + 채우는 중 4건", "95% > 180초 · 오류 15.0%"]],
      ["ci-agent-9", { kind: "group", key: "ci-agent-9/ci-agent" }, 30, 0, 0, "normal", ["30건", "95% ≤ 2.5초 · 오류 0.0%"]],
    ]);
    expect(new Set(lines.map((line) => line.key)).size).toBe(3);
    for (const line of lines) expect(line.from).toEqual({ kind: "group", key: "ci-agent-9/ci-master" });
  });

  it("부른 쪽의 서버를 모르면 상자 밖에서 나간다 — ci-agent(여러 서버) · 어느 서버에도 없는 이름", () => {
    const map = buildTrafficServerMap(viewOf([
      edgeWithShares({ caller: "ci-agent", service: "front", trafficClass: "health" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "batch-job", service: "backend" }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "front", service: "backend" }, [{ server: "ci-agent-158" }]),
    ], productionContainerSnapshot()));
    const fromOf = (edgeKey: string) => linesOf(map, edgeKey)[0].from;
    const ciAgent = fromOf("ci-agent→front:health");
    const batch = fromOf("batch-job→backend:request");
    expect(ciAgent.kind).toBe("outside");
    expect(batch.kind).toBe("outside");
    const kindOf = (key: string) => map.outsideNodes.find((node) => node.key === key)?.kind;
    expect(kindOf(ciAgent.key)).toBe("ambiguous_server");
    expect(kindOf(batch.key)).toBe("unknown_server");
    // 대조: 한 서버에만 있는 부른 쪽은 그 묶음에서 나간다
    expect(fromOf("front→backend:request")).toEqual({ kind: "group", key: "ci-agent-9/front" });
  });

  it("요청이 많은 선이 더 굵다 — 0~3 의 넷, 가장 많은 선이 3 · 0건은 0 · 로그 눈금의 네 칸 경계(가장 많은 선 255 건: 3 · 15 · 63 — 경계의 안쪽과 바깥쪽)", () => {
    const counts = [255, 64, 63, 62, 16, 15, 14, 4, 3, 2, 1, 0];
    const map = buildTrafficServerMap(viewOf(counts.map((count, index) =>
      edgeWithShares({ caller: "front", service: `svc-${index}`, count, status: { "2xx": count, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 } }, [{ server: "ci-agent-158" }])), productionContainerSnapshot()));
    const weightOf = (count: number) => linesOf(map, `front→svc-${counts.indexOf(count)}:request`)[0].weight;
    expect(counts.map((count) => [count, weightOf(count)])).toEqual([[255, 3], [64, 3], [63, 3], [62, 2], [16, 2], [15, 2], [14, 1], [4, 1], [3, 1], [2, 0], [1, 0], [0, 0]]);
    // 많을수록 굵기가 줄지 않는다
    const weights = counts.map(weightOf);
    for (let index = 1; index < weights.length; index += 1) expect(weights[index]).toBeLessThanOrEqual(weights[index - 1]);
  });

  it("오류율이 선의 색을 정한다 — 0 은 보통 · 0 초과는 주의 · 5% 경계(4.99% 주의 · 5% 문제) · 모름(null)은 보통", () => {
    const cases: [string, number, number][] = [["zero", 10_000, 0], ["tiny", 10_000, 1], ["below", 10_000, 499], ["at", 10_000, 500], ["above", 10_000, 9_000], ["none", 0, 0]];
    const map = buildTrafficServerMap(viewOf(cases.map(([service, count, errors]) => edgeWithShares({
      caller: "front", service: `rate-${service}`, count, status: { "2xx": count - errors, "3xx": 0, "4xx": 0, "5xx": errors, other: 0 },
    }, [{ server: "ci-agent-158" }])), productionContainerSnapshot()));
    expect(cases.map(([service]) => [service, linesOf(map, `front→rate-${service}:request`)[0].tone])).toEqual([
      ["zero", "normal"], ["tiny", "warning"], ["below", "warning"], ["at", "danger"], ["above", "danger"], ["none", "normal"],
    ]);
    expect(linesOf(map, "front→rate-none:request")[0].errorRate).toBeNull();
  });

  it("헬스의 선은 기본으로 그리지 않는다 — 모델은 헬스 선을 가르고(갈래 health · 굵기 0) 글은 표와 같은 꼴로 둔다", () => {
    const map = buildTrafficServerMap(productionView());
    const health = map.lines.filter((line) => line.trafficClass === "health");
    expect(health).toHaveLength(9);
    for (const line of health) expect(line.weight).toBe(0);
    expect(map.lines.filter((line) => line.trafficClass !== "health")).toHaveLength(4);
  });

  it("덜 채워진 선 — 채우는 중이 있으면 filling · 채워진 수가 0 이고 채우는 중만이면 unknown · 아니면 settled", () => {
    const map = buildTrafficServerMap(viewOf([
      edgeWithShares({ caller: "front", service: "backend", count: 5, fillingCount: 2 }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper", count: 0, status: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, p50: null, p95: null, fillingCount: 3 }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "edge", service: "front", count: 5 }, [{ server: "ci-agent-9" }]),
    ], productionContainerSnapshot()));
    expect(map.lines.map((line) => [line.edgeKey, line.completeness, line.label[0]])).toEqual([
      ["front→backend:request", "filling", "5건 + 채우는 중 2건"],
      ["backend→llm-wrapper:request", "unknown", "아직 모름(채우는 중 3건)"],
      ["edge→front:request", "settled", "5건"],
    ]);
  });
});

describe("못 읽음", () => {
  it("통신을 읽지 못한 컨테이너를 표시한다 — 그 서버의 칩에 · 칩이 없으면 상자에 · unreadable 이 아닌 빠짐은 아니다", () => {
    const view = viewOf([], productionContainerSnapshot(), [
      fakeMapServer({ server: "ci-agent-164", missing: ["llm-nginx:unreadable", "ci-cd-agent:unreadable", "ghost-proxy:unreadable", "llm-ollama:rotated"] }),
      fakeMapServer({ server: "ci-agent-9" }),
    ]);
    const map = buildTrafficServerMap(view);
    const unreadable = map.boxes.flatMap((box) => box.groups.flatMap((group) => (group.containers ?? []).filter((chip) => chip.unreadable).map((chip) => `${box.server}/${chip.name}`)));
    expect(unreadable.sort()).toEqual(["ci-agent-164/ci-cd-agent", "ci-agent-164/llm-nginx"]);
    expect(map.boxes.find((box) => box.server === "ci-agent-164")!.unreadableContainers).toEqual(["ghost-proxy"]);
    expect(map.boxes.find((box) => box.server === "ci-agent-9")!.unreadableContainers).toEqual([]);
  });
});

describe("반증 — 큰 입력", () => {
  it("선이 상한(200)을 넘어도 화면 모델은 상한 안의 선만 · 그림 모델이 던지지 않는다", () => {
    const edges = Array.from({ length: 260 }, (_unused, index) => edgeWithShares({ caller: "front", service: `bulk-${index}`, count: index + 1,
      status: { "2xx": index + 1, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 } }, [{ server: "ci-agent-158" }]));
    const view = buildTrafficMapView({ from: "2026-11-25T04:05:00Z", to: "2026-11-25T04:10:00Z", servers: [], edges }, productionContainerSnapshot());
    expect(view.edges).toHaveLength(TRAFFIC_MAP_EDGE_LIMIT);
    const map = buildTrafficServerMap(view);
    expect(map.lines).toHaveLength(TRAFFIC_MAP_EDGE_LIMIT);
  });
});
