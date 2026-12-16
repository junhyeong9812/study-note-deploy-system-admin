/** 통신 지도의 그림을 실제로 렌더해(TrafficMapBody → HTML) data 속성 · 글자를 읽는다 — 명세 traffic-map-flow 2절 task 02 가운데 화면에 닿는 것.
 * 사건은 서버가 보내는 꼴(JSON)을 브라우저의 해석기(reduceTrafficMapStream)로 다시 읽은 뒤 그린다(화면에 실제로 닿는 길).
 * 칩의 갈래 · 값이 오래된 서버 · 통신 못 읽음 · 안내의 글(컨테이너를 받지 못함 · 옛 관측 서버 · 컨테이너의 시각) · 헬스 토글 · 선의 색 · 굵기 · 점선 · 선 위의 글(표와 같은 글) ·
 * 그림의 글자에 IPv4 가 없다 · 긴 이름.
 * "헬스 확인 보기"를 켠 그림: 이 저장소의 테스트에는 DOM 이 없어 체크를 누를 수 없다 — React 의 useState 만 바꿔(figureSwitch.showHealth 일 때 첫 값 false 를 true 로)
 * 켠 상태를 그린다. 이 화면에서 useState 를 쓰는 곳은 그 토글 하나다(TrafficMapBody). */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const figureSwitch = vi.hoisted(() => ({ showHealth: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = ((initial: unknown) => (figureSwitch.showHealth && initial === false ? [true, () => {}] : actual.useState(initial))) as typeof actual.useState;
  return { ...actual, default: { ...actual, useState }, useState };
});

import type { LatestResources } from "@/features/resources/lib/resource-metrics-client";
import { formatKoreanLogTime } from "@/features/logs/ui/LogTable";
import { fakeMapServer } from "@/features/traffic-map/lib/traffic-map-test-fakes";
import { initialTrafficMapStreamState, reduceTrafficMapStream } from "@/features/traffic-map/lib/traffic-map-stream-state";
import { buildTrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import {
  CONTAINERS_READ_AT, containerServer, containersOk, edgeWithShares, eventOf, productionContainerSnapshot, productionEdges, productionMapServers, productionView, viewOf,
} from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import { buildTrafficMapView, trafficContainerSnapshotOf, type TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import { TrafficMapBody } from "@/features/traffic-map/ui/TrafficMapBody";
import { UPSTREAM_FAILURE_MESSAGES } from "@/shared/lib/upstream-result";

const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/;
const project = (name: string) => `study-note-deploy-system-${name}`;

afterEach(() => { figureSwitch.showHealth = false; });

async function markup(element: unknown): Promise<string> {
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

/** 서버가 보내는 사건(JSON) → 브라우저의 해석 → 본문의 HTML. */
async function render(view: TrafficMapView, options: { showHealth?: boolean } = {}): Promise<string> {
  const state = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(view)) });
  expect(state.brokenEvents, "사건이 브라우저의 해석을 지나야 한다").toBe(0);
  figureSwitch.showHealth = options.showHealth ?? false;
  try {
    return await markup(createElement(TrafficMapBody, { range: "5m", state }));
  } finally {
    figureSwitch.showHealth = false;
  }
}

function decode(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function textOf(fragment: string): string {
  return decode(fragment.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function svgOf(html: string): string {
  const match = /<svg[^>]*data-traffic-figure[\s\S]*?<\/svg>/.exec(html);
  expect(match, "통신의 그림이 없다").not.toBeNull();
  return match![0];
}

function attributesOf(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g)].map((match) => [match[1], decode(match[2])]));
}

/** 그 속성을 가진 여는 태그마다 속성들. */
function elementsWith(svg: string, attribute: string): Record<string, string>[] {
  return [...svg.matchAll(new RegExp(`<[a-z]+[^>]*\\s${attribute}="[^"]*"[^>]*>`, "g"))].map((match) => attributesOf(match[0]));
}

/** 서버 상자 하나의 조각(그 상자의 여는 태그부터 다음 상자 · 상자 밖 마디 · 선의 여는 태그 전까지). */
function boxFragment(svg: string, server: string): string {
  const marker = svg.indexOf(`data-server-box="${server}"`);
  expect(marker, `${server} 상자가 없다`).toBeGreaterThan(-1);
  const start = svg.lastIndexOf("<", marker);
  const ends = ["data-server-box=", "data-outside-node=", "data-edge="].map((next) => svg.indexOf(next, marker + 1)).filter((index) => index > -1);
  return svg.slice(start, ends.length === 0 ? svg.length : svg.lastIndexOf("<", Math.min(...ends)));
}

/** 속성 marker 를 가진 요소의 여는 태그부터 그 짝인 </g> 까지(칩 · 묶음) — 칩 오른쪽의 감시의 표시(data-watch-facet · data-watch-gap 의 칸)는 뺀다
 * (칩 · 묶음이 단추가 되어 안에 g 가 들게 됐다 — 이 파일의 검사는 칩의 이름과 갈래의 글을 본다). */
function groupFragment(svg: string, marker: string): string {
  const at = svg.indexOf(marker);
  expect(at, `${marker} 가 없다`).toBeGreaterThan(-1);
  const start = svg.lastIndexOf("<", at);
  let depth = 0;
  let end = start;
  for (const match of svg.slice(start).matchAll(/<g[\s>]|<\/g>/g)) {
    depth += match[0] === "</g>" ? -1 : 1;
    if (depth === 0) { end = start + match.index; break; }
  }
  return svg.slice(start, end).replace(/<g data-watch-(?:facet|gap)[^>]*>[\s\S]*?<\/g>/g, "");
}

function rowsOf(html: string, label: string): string[][] {
  const at = html.indexOf(`aria-label="${label}"`);
  expect(at, `표 ${label} 가 없다`).toBeGreaterThan(-1);
  const table = html.slice(html.lastIndexOf("<table", at), html.indexOf("</table>", at));
  const body = /<tbody[\s>][\s\S]*?<\/tbody>/.exec(table)?.[0] ?? "";
  return (body.match(/<tr[\s>][\s\S]*?<\/tr>/g) ?? []).map((row) => [...row.matchAll(/<(th|td)[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => textOf(match[2])));
}

/** 선 위의 글(줄마다) — data-line-label 이 key 인 text 의 tspan 들. */
function labelLines(svg: string, lineKey: string): string[] | null {
  const start = svg.indexOf(`data-line-label="${lineKey}"`);
  if (start === -1) return null;
  const fragment = svg.slice(start, svg.indexOf("</text>", start));
  return [...fragment.matchAll(/<tspan[^>]*>([\s\S]*?)<\/tspan>/g)].map((match) => decode(match[1]));
}

describe("칩 — 운영과 같은 장면", () => {
  it("컨테이너마다 칩을 그린다 — 31 · 서버마다 받은 이름 · 상태 낱말이 그대로", async () => {
    const svg = svgOf(await render(productionView()));
    const chips = elementsWith(svg, "data-container");
    expect(chips).toHaveLength(31);
    for (const server of ["ci-agent-9", "ci-agent-158", "ci-agent-164"]) {
      const inBox = elementsWith(boxFragment(svg, server), "data-container").map((chip) => `${chip["data-container"]}|${chip["data-container-state"]}`).sort();
      const expected = productionContainerSnapshot();
      if (!expected.ok) throw new Error("고정값");
      expect(inBox, server).toEqual(expected.servers.find((entry) => entry.server === server)!.containers!.map((container) => `${container.name}|${container.state}`).sort());
    }
  });

  it("쉬는 자리는 흐리게 그린다 — 앱의 쉬는 자리 여섯만 idle_slot · 점선 테두리 · 글 '쉬는 자리'(대조: 실행 중의 칩은 점선이 없다)", async () => {
    const svg = svgOf(await render(productionView()));
    const idle = elementsWith(svg, "data-container").filter((chip) => chip["data-container-kind"] === "idle_slot").map((chip) => chip["data-container"]).sort();
    expect(idle).toEqual(["admin-app-green", "alert-app-blue", "backend-app-green", "front-app-green", "llm-wrapper-green", "observe-app-blue"]);
    const chipFragment = (name: string) => groupFragment(svg, `data-container="${name}"`);
    expect(chipFragment("front-app-green")).toContain('stroke-dasharray="3 2"');
    expect(chipFragment("front-app-green")).toMatch(/_chipIdle_/);
    expect(textOf(chipFragment("front-app-green"))).toContain("쉬는 자리");
    expect(chipFragment("front-app-blue")).not.toContain("stroke-dasharray");
    expect(chipFragment("front-app-blue")).toMatch(/_chipRunning_/);
  });

  it("멈춘 컨테이너는 문제로 그린다 · 두 자리가 다 멈추면 쉬는 자리가 아니다 — exited 인 nginx · DB 도 멈춤(글 '멈춤(exited)')", async () => {
    const view = viewOf([], containersOk([containerServer("ci-agent-9", [
      { name: "front-app-blue", project: project("front"), state: "exited" },
      { name: "front-app-green", project: project("front"), state: "exited" },
      { name: "front-nginx", project: project("front"), state: "exited" },
      { name: "admin-app-blue", project: project("admin"), state: "running" },
      { name: "admin-app-green", project: project("admin"), state: "exited" },
      { name: "admin-postgres", project: project("admin"), state: "exited" },
    ])]));
    const svg = svgOf(await render(view));
    const kinds = Object.fromEntries(elementsWith(svg, "data-container").map((chip) => [chip["data-container"], chip["data-container-kind"]]));
    expect(kinds).toEqual({
      "front-app-blue": "stopped", "front-app-green": "stopped", "front-nginx": "stopped",
      "admin-app-blue": "running", "admin-app-green": "idle_slot", "admin-postgres": "stopped",
    });
    const chipFragment = (name: string) => groupFragment(svg, `data-container="${name}"`);
    expect(chipFragment("front-nginx")).toMatch(/_chipStopped_/);
    expect(textOf(chipFragment("front-nginx"))).toBe("front-nginx · 멈춤(exited)");
    expect(textOf(chipFragment("front-app-green"))).toBe("front-app-green · 멈춤(exited)");
  });

  it("값이 오래된 서버는 흐리게 그린다 — 상자의 표시 · '70분 전 값' · 그 안의 칩은 하나도 running 이 아니다(대조: 같은 장면의 다른 서버 · 오래되지 않은 같은 서버)", async () => {
    const svg = svgOf(await render(productionView({ "ci-agent-164": 70 * 60_000 + 30_000 })));
    const stale = boxFragment(svg, "ci-agent-164");
    expect(attributesOf(/<g[^>]*>/.exec(stale)![0])["data-server-stale"]).toBe("true");
    expect(stale).toMatch(/_serverBoxStale_/);
    expect(textOf(stale)).toContain("70분 전 값");
    const staleKinds = elementsWith(stale, "data-container").map((chip) => chip["data-container-kind"]);
    expect(staleKinds).toHaveLength(5);
    expect(staleKinds.filter((kind) => kind === "running" || kind === "idle_slot")).toEqual([]);
    expect(stale).not.toMatch(/_chipRunning_/);
    const fresh = boxFragment(svg, "ci-agent-9");
    expect(attributesOf(/<g[^>]*>/.exec(fresh)![0])["data-server-stale"]).toBe("false");
    expect(textOf(fresh)).not.toContain("분 전 값");
    expect(elementsWith(fresh, "data-container").map((chip) => chip["data-container-kind"])).toContain("running");
    const notStale = boxFragment(svgOf(await render(productionView())), "ci-agent-164");
    expect(elementsWith(notStale, "data-container").map((chip) => chip["data-container-kind"])).toContain("running");
  });
});

describe("통신 못 읽음", () => {
  it("통신을 읽지 못한 컨테이너를 표시한다 — 칩에(운영의 .164 llm-nginx) · 칩이 없으면 상자에 글로 · 다른 서버의 같은 이름 칩은 아니다", async () => {
    const view = viewOf([], productionContainerSnapshot(), [
      fakeMapServer({ server: "ci-agent-164", missing: ["llm-nginx:unreadable", "ci-cd-agent:unreadable", "ghost-proxy:unreadable"] }),
      fakeMapServer({ server: "ci-agent-9" }),
    ]);
    const svg = svgOf(await render(view));
    const unreadable = (fragment: string) => elementsWith(fragment, "data-container").filter((chip) => chip["data-container-unreadable"] === "true").map((chip) => chip["data-container"]).sort();
    expect(unreadable(boxFragment(svg, "ci-agent-164"))).toEqual(["ci-cd-agent", "llm-nginx"]);
    expect(unreadable(boxFragment(svg, "ci-agent-9"))).toEqual([]);
    expect(unreadable(boxFragment(svg, "ci-agent-158"))).toEqual([]);
    expect(textOf(boxFragment(svg, "ci-agent-164"))).toContain("통신 못 읽음: ghost-proxy");
    expect(textOf(groupFragment(svg, 'data-container="llm-nginx"'))).toBe("llm-nginx · 통신 못 읽음");
    // 대조: 못 읽음이 없는 장면에는 그 글과 표시가 없다
    const plain = svgOf(await render(viewOf([], productionContainerSnapshot(), [fakeMapServer({ server: "ci-agent-164" })])));
    expect(plain).not.toContain("통신 못 읽음");
    expect(plain).not.toContain('data-container-unreadable="true"');
  });
});

describe("없는 정보 — 안내의 글", () => {
  it("자원 지표가 없어도 지도는 뜬다 — '컨테이너 정보를 받지 못함' + 까닭 · 서버 상자와 선은 그려지고 칩은 없다(대조: 받았으면 그 글이 없다)", async () => {
    const html = await render(viewOf(productionEdges(), { ok: false, reason: "timeout" }, productionMapServers()));
    expect(textOf(html)).toContain(`컨테이너 정보를 받지 못함 — 관측 서버의 자원 지표: ${UPSTREAM_FAILURE_MESSAGES.timeout}`);
    const svg = svgOf(html);
    expect(elementsWith(svg, "data-server-box").map((box) => box["data-server-box"])).toEqual(["ci-agent-9", "ci-agent-158", "ci-agent-164"]);
    expect(elementsWith(svg, "data-container")).toEqual([]);
    expect(elementsWith(svg, "data-edge")).toHaveLength(4);
    expect(textOf(svg)).toContain("컨테이너 정보 없음");
    expect(textOf(html)).not.toContain("컨테이너는 ");
    expect(textOf(await render(productionView()))).not.toContain("컨테이너 정보를 받지 못함");
  });

  it("컨테이너 정보가 없어도 서비스는 보인다 — 묶음은 그려지고 '컨테이너 정보 없음'", async () => {
    const view = viewOf([edgeWithShares({ caller: "backend", service: "llm-wrapper" }, [{ server: "ci-agent-164" }])],
      containersOk([containerServer("ci-agent-158", [{ name: "backend-app-blue", project: project("backend"), state: "running" }])]));
    const svg = svgOf(await render(view));
    expect(textOf(groupFragment(svg, 'data-service-group="ci-agent-164/llm-wrapper"'))).toBe("llm-wrapper 컨테이너 정보 없음");
    expect(elementsWith(svg, "data-edge").map((line) => line["data-line-to"])).toEqual(["ci-agent-164/llm-wrapper"]);
  });

  it("서버별 수가 없어도 그림을 그린다 — 안내 한 줄 · 여러 서버의 서비스는 한 곳으로(대조: 서버별 수가 있으면 안내가 없고 서버마다 선)", async () => {
    const old = await render(viewOf([
      edgeWithShares({ caller: "front", service: "backend" }, null),
      edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 9 }, null),
    ], productionContainerSnapshot()));
    const notes = [...old.matchAll(/<p[^>]*role="note"[^>]*>([\s\S]*?)<\/p>/g)].map((match) => textOf(match[1])).filter((note) => note.includes("옛 판"));
    expect(notes).toEqual(["관측 서버가 선마다 받은 서버를 주지 않습니다(옛 판) — 받는 쪽의 서버는 이름으로 정했습니다 · 여러 서버에 있는 ci-agent 의 선은 서버마다 나누지 않고 한 곳으로 그렸습니다"]);
    expect(elementsWith(svgOf(old), "data-edge").filter((line) => line["data-edge"] === "ci-master→ci-agent:request")).toHaveLength(1);
    const current = await render(viewOf([edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 9 },
      [{ server: "ci-agent-9", overrides: { count: 3 } }, { server: "ci-agent-158", overrides: { count: 3 } }, { server: "ci-agent-164", overrides: { count: 3 } }])], productionContainerSnapshot()));
    expect(textOf(current)).not.toContain("옛 판");
    expect(elementsWith(svgOf(current), "data-edge").map((line) => line["data-edge-server"]).sort()).toEqual(["ci-agent-158", "ci-agent-164", "ci-agent-9"]);
  });

  it("두 응답의 시각이 어긋날 때 — '컨테이너는 <받은 시각> 의 값' 이 지도의 조회 기간과 따로 적힌다", async () => {
    const html = await render(productionView());
    expect(textOf(html)).toContain(`컨테이너는 ${formatKoreanLogTime(CONTAINERS_READ_AT)} 의 값입니다 — 고른 기간과 무관합니다`);
    expect(textOf(html)).toContain(`조회 기간(KST) ${formatKoreanLogTime("2026-11-25T04:05:00Z")} ~ ${formatKoreanLogTime("2026-11-25T04:10:00Z")}`);
    const production = productionContainerSnapshot();
    if (!production.ok) throw new Error("고정값");
    const other = await render(viewOf(productionEdges(), containersOk(production.servers, "2026-11-25T03:00:00.000Z"), productionMapServers()));
    expect(textOf(other)).toContain(`컨테이너는 ${formatKoreanLogTime("2026-11-25T03:00:00.000Z")} 의 값입니다`);
  });
});

describe("선", () => {
  it("헬스의 선은 기본으로 그리지 않는다 — 기본 0 · 숨긴 수 9 · 켜면 9 개가 흐리게 · 글이 없다", async () => {
    const hidden = await render(productionView());
    expect(elementsWith(svgOf(hidden), "data-edge").filter((line) => line["data-line-class"] === "health")).toEqual([]);
    expect(elementsWith(svgOf(hidden), "data-edge")).toHaveLength(4);
    expect(textOf(hidden)).toContain("헬스 확인의 선 9개는 숨김");
    expect(hidden).toMatch(/<input type="checkbox"\/> 헬스 확인 보기/);

    const shown = await render(productionView(), { showHealth: true });
    const shownSvg = svgOf(shown);
    const health = elementsWith(shownSvg, "data-edge").filter((line) => line["data-line-class"] === "health");
    expect(health).toHaveLength(9);
    for (const line of health) {
      expect(line.class).toMatch(/_edgeHealth_/);
      expect(labelLines(shownSvg, `${line["data-edge"]}@${line["data-edge-server"]}`)).toBeNull();
    }
    expect(shown).toMatch(/<input type="checkbox" checked=""\/> 헬스 확인 보기/);
    expect(textOf(shown)).not.toContain("숨김");
    // 요청의 선에는 글이 있다(대조)
    expect(labelLines(shownSvg, "edge→front:request@ci-agent-9")).not.toBeNull();
  });

  it("오류율이 선의 색을 정한다 — 0 보통 · 0 초과 주의 · 4.99% 주의 · 5% 문제 · 모름 보통(속성과 클래스)", async () => {
    const cases: [string, number, number, string, RegExp][] = [
      ["zero", 10_000, 0, "normal", /_edgeNormal_/], ["tiny", 10_000, 1, "warning", /_edgeWarning_/], ["below", 10_000, 499, "warning", /_edgeWarning_/],
      ["at", 10_000, 500, "danger", /_edgeDanger_/], ["none", 0, 0, "normal", /_edgeNormal_/],
    ];
    const svg = svgOf(await render(viewOf(cases.map(([service, count, errors]) => edgeWithShares({
      caller: "front", service: `rate-${service}`, count, status: { "2xx": count - errors, "3xx": 0, "4xx": 0, "5xx": errors, other: 0 },
      ...(count === 0 ? { p50: null, p95: null, maxMilliseconds: null } : {}),
    }, [{ server: "ci-agent-158" }])), productionContainerSnapshot())));
    const lines = elementsWith(svg, "data-edge");
    for (const [service, , , tone, className] of cases) {
      const line = lines.find((candidate) => candidate["data-edge"] === `front→rate-${service}:request`)!;
      expect(line["data-line-tone"], service).toBe(tone);
      expect(line.class, service).toMatch(className);
      expect(line["marker-end"], service).toBe(`url(#traffic-arrow-${tone})`);
    }
  });

  it("요청이 많은 선이 더 굵다 — 많은 쪽의 stroke-width 가 크다 · 굵기는 넷 가운데 하나 · 가장 많은 선이 가장 굵다", async () => {
    const counts = [255, 63, 62, 15, 14, 3, 2, 0];
    const svg = svgOf(await render(viewOf(counts.map((count, index) => edgeWithShares({
      caller: "front", service: `load-${index}`, count, status: { "2xx": count, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 },
    }, [{ server: "ci-agent-158" }])), productionContainerSnapshot())));
    const lines = elementsWith(svg, "data-edge");
    const widthOf = (count: number) => Number(lines.find((line) => line["data-edge"] === `front→load-${counts.indexOf(count)}:request`)!["stroke-width"]);
    const weightOf = (count: number) => lines.find((line) => line["data-edge"] === `front→load-${counts.indexOf(count)}:request`)!["data-line-weight"];
    expect(counts.map((count) => [count, weightOf(count)])).toEqual([[255, "3"], [63, "3"], [62, "2"], [15, "2"], [14, "1"], [3, "1"], [2, "0"], [0, "0"]]);
    expect(new Set(counts.map(widthOf)).size).toBe(4);
    for (let index = 1; index < counts.length; index += 1) expect(widthOf(counts[index])).toBeLessThanOrEqual(widthOf(counts[index - 1]));
    expect(widthOf(255)).toBeGreaterThan(widthOf(62));
    expect(widthOf(62)).toBeGreaterThan(widthOf(14));
    expect(widthOf(14)).toBeGreaterThan(widthOf(2));
    expect(widthOf(0)).toBeGreaterThan(0);   // 0건의 선도 보이는 굵기
  });

  it("덜 채워진 선은 긴 점선(10 5) — 채우는 중 · 아직 모름(대조: 채워진 선은 점선이 없다)", async () => {
    const svg = svgOf(await render(viewOf([
      edgeWithShares({ caller: "front", service: "backend", count: 5, fillingCount: 2 }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper", count: 0, status: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, p50: null, p95: null, maxMilliseconds: null, fillingCount: 3 }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "edge", service: "front", count: 5 }, [{ server: "ci-agent-9" }]),
    ], productionContainerSnapshot())));
    const dash = Object.fromEntries(elementsWith(svg, "data-edge").map((line) => [line["data-edge"], line["stroke-dasharray"] ?? null]));
    expect(dash).toEqual({ "front→backend:request": "10 5", "backend→llm-wrapper:request": "10 5", "edge→front:request": null });
  });

  it("선 위의 수는 표의 수와 같다 — 서버 하나가 받은 선은 표의 요청 · 95% · 오류율의 글 그대로(채움 · 모름 · 오류 · 분위수의 꼴)", async () => {
    const edges = [
      edgeWithShares({ caller: "edge", service: "front", count: 40, status: { "2xx": 38, "3xx": 0, "4xx": 1, "5xx": 1, other: 0 }, p95: { le_ms: 5000 } }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "front", service: "backend", count: 20, status: { "2xx": 18, "3xx": 0, "4xx": 0, "5xx": 2, other: 0 }, p95: { gt_ms: 180_000 }, fillingCount: 50 }, [{ server: "ci-agent-158" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper", count: 0, status: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 }, p50: null, p95: null, maxMilliseconds: null, fillingCount: 3 }, [{ server: "ci-agent-164" }]),
      edgeWithShares({ caller: "backend", service: "llm-wrapper", trafficClass: "stream", count: 8, p50: null, p95: null, maxMilliseconds: null }, [{ server: "ci-agent-164" }]),
    ];
    const html = await render(viewOf(edges, productionContainerSnapshot()));
    const svg = svgOf(html);
    const rows = rowsOf(html, "통신 선");
    expect(rows).toHaveLength(4);
    const classWord: Record<string, string> = { request: "요청", stream: "스트림" };
    for (const line of elementsWith(svg, "data-edge")) {
      const [caller, rest] = line["data-edge"].split("→");
      const [service, trafficClass] = rest.split(":");
      const row = rows.find((candidate) => candidate[0] === caller && candidate[1] === service && candidate[2] === classWord[trafficClass])!;
      expect(row, line["data-edge"]).toBeDefined();
      const label = labelLines(svg, `${line["data-edge"]}@${line["data-edge-server"]}`)!;
      expect(label[0], line["data-edge"]).toBe(row[3]);
      const second = row[6] === "—" && row[4] === "—" ? [] : [`95% ${row[6]} · 오류 ${row[4]}`];
      expect(label.slice(1), line["data-edge"]).toEqual(second);
    }
    expect(labelLines(svg, "front→backend:request@ci-agent-158")).toEqual(["20건 + 채우는 중 50건", "95% > 180초 · 오류 10.0%"]);
  });

  it("여러 서버가 받은 선은 서버마다 그린다 — 그 서버의 수와 글 · 서버마다의 요청 수의 합이 표의 요청 수", async () => {
    const html = await render(viewOf([edgeWithShares({ caller: "ci-master", service: "ci-agent", count: 60, status: { "2xx": 57, "3xx": 0, "4xx": 0, "5xx": 3, other: 0 } }, [
      { server: "ci-agent-158", overrides: { count: 10, status: { "2xx": 10, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 } } },
      { server: "ci-agent-164", overrides: { count: 20, status: { "2xx": 17, "3xx": 0, "4xx": 0, "5xx": 3, other: 0 } } },
      { server: "ci-agent-9", overrides: { count: 30, status: { "2xx": 30, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 } } },
    ])], productionContainerSnapshot()));
    const svg = svgOf(html);
    const lines = elementsWith(svg, "data-edge");
    expect(lines.map((line) => [line["data-edge-server"], line["data-line-to"], line["data-line-tone"]])).toEqual([
      ["ci-agent-158", "ci-agent-158/ci-agent", "normal"], ["ci-agent-164", "ci-agent-164/ci-agent", "danger"], ["ci-agent-9", "ci-agent-9/ci-agent", "normal"],
    ]);
    const firstLines = lines.map((line) => labelLines(svg, `ci-master→ci-agent:request@${line["data-edge-server"]}`)![0]);
    expect(firstLines).toEqual(["10건", "20건", "30건"]);
    expect(firstLines.map((text) => Number.parseInt(text, 10)).reduce((sum, value) => sum + value, 0)).toBe(Number.parseInt(rowsOf(html, "통신 선")[0][3], 10));
  });

  it("부른 쪽의 서버를 모르면 상자 밖에서 나간다 — 그림의 상자 밖 마디와 그 글", async () => {
    const svg = svgOf(await render(viewOf([
      edgeWithShares({ caller: "ci-agent", service: "front" }, [{ server: "ci-agent-9" }]),
      edgeWithShares({ caller: "batch-job", service: "backend" }, [{ server: "ci-agent-158" }]),
    ], productionContainerSnapshot())));
    const nodes = Object.fromEntries(elementsWith(svg, "data-outside-node").map((node) => [node["data-outside-node"], node["data-outside-kind"]]));
    expect(nodes).toEqual({ "ci-agent?ambiguous_server": "ambiguous_server", "batch-job?unknown_server": "unknown_server" });
    expect(textOf(svg)).toContain("서버를 가르지 못함");
    expect(textOf(svg)).toContain("서버를 모름");
    expect(elementsWith(svg, "data-edge").map((line) => line["data-line-from"]).sort()).toEqual(["batch-job?unknown_server", "ci-agent?ambiguous_server"]);
  });
});

describe("상태 낱말 · 값의 낡음을 모름 · 컨테이너 없음", () => {
  it("목록 밖의 상태 낱말은 '상태 모름' 칩이고 원문은 그림 어디에도 없다(글 · title · data 속성) — 목록 안의 낱말은 '멈춤(낱말)'", async () => {
    const unknownWords = ["Up 3 hours", "weird-state-zz", "10.20.30.40 failing", "q".repeat(200)];
    const svg = svgOf(await render(viewOf([], containersOk([containerServer("ci-agent-158", [
      ...unknownWords.map((state, index) => ({ name: `odd-${index}`, project: project("backend"), state })),
      { name: "odd-empty", project: project("backend"), state: "" },
      { name: "backend-paused", project: project("backend"), state: "paused" },
      { name: "backend-created", project: project("backend"), state: "created" },
    ])]))));
    const chips = Object.fromEntries(elementsWith(svg, "data-container").map((chip) => [chip["data-container"], [chip["data-container-kind"], chip["data-container-state"]]]));
    for (const name of [...unknownWords.map((_word, index) => `odd-${index}`), "odd-empty"]) {
      expect(chips[name], name).toEqual(["unknown", "unrecognized"]);
      expect(textOf(groupFragment(svg, `data-container="${name}"`)), name).toBe(`${name} · 상태 모름`);
      expect(groupFragment(svg, `data-container="${name}"`), name).toMatch(/_chipUnknown_/);
    }
    for (const word of unknownWords) expect(decode(svg)).not.toContain(word);
    expect(decode(svg)).not.toMatch(IPV4);
    expect(textOf(groupFragment(svg, 'data-container="backend-paused"'))).toBe("backend-paused · 멈춤(paused)");
    expect(chips["backend-created"]).toEqual(["stopped", "created"]);
  });

  it("stale 값이 없는 서버 — 상자에 '값의 낡음을 모름' · 칩은 실행 중의 색이 아니다(대조: 같은 컨테이너의 stale false 서버는 실행 중 · 글 없음)", async () => {
    const containers = () => [{ name: "backend-app-blue", project: project("backend"), state: "running" }];
    const svg = svgOf(await render(viewOf([], containersOk([
      containerServer("ci-agent-158", containers(), { stale: null, ageMilliseconds: null }),
      containerServer("ci-agent-9", containers(), { stale: false }),
    ]))));
    const unknownBox = boxFragment(svg, "ci-agent-158");
    expect(attributesOf(/<g[^>]*>/.exec(unknownBox)![0])["data-server-stale"]).toBe("unknown");
    expect(textOf(unknownBox)).toContain("값의 낡음을 모름");
    expect(unknownBox).not.toMatch(/_chipRunning_/);
    expect(elementsWith(unknownBox, "data-container").map((chip) => chip["data-container-kind"])).toEqual(["unknown"]);
    const freshBox = boxFragment(svg, "ci-agent-9");
    expect(attributesOf(/<g[^>]*>/.exec(freshBox)![0])["data-server-stale"]).toBe("false");
    expect(textOf(freshBox)).not.toContain("낡음");
    expect(freshBox).toMatch(/_chipRunning_/);
  });

  it("컨테이너가 정말 없는 서버는 '컨테이너 없음' — 목록이 없는 서버는 '컨테이너 정보 없음'", async () => {
    const svg = svgOf(await render(viewOf([], containersOk([containerServer("ci-agent-158", []), containerServer("ci-agent-164", null)]))));
    expect(textOf(boxFragment(svg, "ci-agent-158"))).toBe("서버 158 컨테이너 없음");
    expect(textOf(boxFragment(svg, "ci-agent-164"))).toBe("서버 164 컨테이너 정보 없음");
  });
});

describe("가로 스크롤", () => {
  it("그림의 스크롤 상자는 표의 스크롤 상자와 같은 꼴로 키보드가 닿는다 — tabIndex 0 · role region · 이름", async () => {
    const html = await render(productionView());
    const scrollerTag = (inner: RegExp) => {
      const at = html.search(inner);
      expect(at).toBeGreaterThan(-1);
      const start = html.lastIndexOf("<div", at);
      return attributesOf(/<div[^>]*>/.exec(html.slice(start))![0]);
    };
    const figure = scrollerTag(/<svg[^>]*data-traffic-figure/);
    const table = scrollerTag(/<table[^>]*aria-label="통신 선"/);
    expect(figure.class).toMatch(/_figureScroller_/);
    expect([figure.tabindex, figure.role]).toEqual([table.tabindex, table.role]);
    expect([figure.tabindex, figure.role, figure["aria-label"]]).toEqual(["0", "region", "통신 그림"]);
  });
});

describe("표와 그림의 클래스", () => {
  it("표의 '(목록 밖)' 과 그림의 상자 밖 마디 이름은 서로 다른 클래스를 쓴다 — 표의 글이 그림의 꾸밈을 받지 않는다", async () => {
    const html = await render(viewOf([edgeWithShares({ caller: "batch-job", service: "backend" }, [{ server: "ci-agent-158" }])], productionContainerSnapshot()));
    const tableSpan = /<span class="([^"]*)"> \(목록 밖\)<\/span>/.exec(html);
    expect(tableSpan, "표의 (목록 밖)").not.toBeNull();
    const node = groupFragment(svgOf(html), 'data-outside-node="batch-job?unknown_server"');
    const nodeName = /<text class="([^"]*)"[^>]*>batch-job<\/text>/.exec(node);
    expect(nodeName, "그림의 마디 이름").not.toBeNull();
    expect(tableSpan![1].split(/\s+/).filter((name) => nodeName![1].split(/\s+/).includes(name))).toEqual([]);
  });

  it("통신 지도의 CSS 모듈에 같은 선택자가 두 번 정의되지 않는다(파일의 모든 선택자)", async () => {
    const { readFile } = await import("node:fs/promises");
    const css = await readFile(new URL("./TrafficMap.module.css", import.meta.url), "utf8");
    const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^{}]*\}/g)]
      .flatMap((match) => match[1].split(",").map((selector) => selector.trim().replace(/\s+/g, " ")));
    expect(selectors.length).toBeGreaterThan(40);
    expect(selectors.filter((selector, index) => selectors.indexOf(selector) !== index)).toEqual([]);
  });
});

describe("반증 — 그림의 글자", () => {
  it("그림의 글자 전체에 IPv4 꼴이 없다 — 서버 · 컨테이너 이름 · 읽지 못한 범위 · 선의 서버별 몫에 주소가 들어와도(대조: 넣은 값에는 있다)", async () => {
    const latest: LatestResources = {
      unreadableServerNameCount: 0, firing: [],
      servers: [{
        server: "10.0.0.5", measuredAt: null, receivedAt: null, ageMilliseconds: 1000, stale: false, host: null, gpus: [], missing: [],
        containers: [
          { name: "proxy-192.168.0.7", seriesName: "proxy", state: "running", cpuPct: null, memUsed: null, restarts: null, project: project("front") },
          { name: "front-app-blue", seriesName: "front-app", state: "running", cpuPct: null, memUsed: null, restarts: null, project: project("front") },
        ],
      }],
    };
    const containers = trafficContainerSnapshotOf({ ok: true, value: latest }, CONTAINERS_READ_AT);
    const edges = [edgeWithShares({ caller: "edge", service: "front" }, [{ server: "172.16.4.2" }])];
    const servers = [fakeMapServer({ server: "172.16.4.2", missing: ["10.9.8.7:unreadable"] })];
    const snapshot = { from: "2026-11-25T04:05:00Z", to: "2026-11-25T04:10:00Z", servers: servers.map((server) => ({
      server: server.server, readProgressAt: "2026-11-25T04:09:00Z", receiveDelayed: false, sequenceGaps: 0, lastReceivedAt: "2026-11-25T04:09:40Z",
      missing: server.missing, requestsDropped: 0, requestsRejected: 0, firstSeqSeen: 1,
    })), edges };
    expect(JSON.stringify({ latest, snapshot })).toMatch(IPV4);
    const view = buildTrafficMapView(snapshot, containers);
    const svg = svgOf(await render(view, { showHealth: true }));
    expect(textOf(svg)).not.toMatch(IPV4);
    expect(decode(svg)).not.toMatch(IPV4);
    // 가린 값이 그림에 실제로 있다(지워서 통과한 것이 아니다)
    expect(elementsWith(svg, "data-container").map((chip) => chip["data-container"]).sort()).toEqual(["front-app-blue", "proxy-(주소)"]);
    expect(buildTrafficServerMap(view).lines).toHaveLength(1);
  });

  it("아주 긴 컨테이너 이름 — 칩의 글은 '…'로 줄고 전체 이름은 title 에 · 짧은 이름은 그대로", async () => {
    const longName = `very-long-container-${"x".repeat(90)}-blue`;
    const svg = svgOf(await render(viewOf([], containersOk([containerServer("ci-agent-158", [
      { name: longName, project: project("backend"), state: "running" },
      { name: "backend-nginx", project: project("backend"), state: "running" },
    ])]))));
    const chip = groupFragment(svg, `data-container="${longName}"`);
    expect(decode(/<title>([\s\S]*?)<\/title>/.exec(chip)![1])).toBe(longName);
    const shownText = decode(chip.replace(/<title>[\s\S]*?<\/title>/, "").replace(/<[^>]+>/g, "")).trim();
    expect(shownText.endsWith("…")).toBe(true);
    expect(shownText.length).toBeLessThan(longName.length);
    const shortChip = groupFragment(svg, 'data-container="backend-nginx"');
    expect(shortChip).not.toContain("<title>");
    expect(textOf(shortChip)).toBe("backend-nginx");
  });
});
