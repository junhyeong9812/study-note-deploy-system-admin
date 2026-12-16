/** 통신 지도 그림의 자리(순수 — 브라우저 조각도 쓴다) — 그림 모델(traffic-server-boxes)의 서버 상자 · 서비스 묶음 · 칩 · 상자 밖 마디 · 선에 좌표를 준다.
 * - 칸: 맨 왼쪽에 상자 밖 마디(있을 때) → 서버 상자들(모델의 차례 그대로 왼쪽에서 오른쪽). 상자 안의 묶음은 위에서 아래로, 묶음 안의 칩도 한 줄에 하나.
 * - 선: 둥근 모서리의 직각 꺾은선. 오른쪽으로 가는 선은 부른 쪽의 오른쪽 → 받는 쪽의 왼쪽, 왼쪽으로 가는 선은 그 반대, 같은 칸 안(자기 자신 포함)은 오른쪽으로 나가 오른쪽으로 든다.
 *   세로로 달리는 곳은 칸 사이 틈의 "길"(선마다 하나 — 겹쳐 하나로 보이지 않게)이고, 칸을 건너뛰는 선은 상자들의 위나 아래의 길로 돌아간다(상자 · 칩을 지나지 않는다).
 *   묶음의 한쪽에 닿는 선이 여럿이면 그 쪽의 "자리"를 위에서 아래로 나눠 준다(같은 두 묶음의 여러 선도 서로 다른 자리 · 다른 길).
 * - 선 위의 글: 받는 쪽 바로 앞의 가로 선분 위(글이 있는 선의 자리는 넓게) — 틈의 글 띠는 그 틈에 놓이는 가장 긴 글만큼 넓힌다.
 * 글자의 폭은 어림(ASCII 0.6em · 그 밖 1em)이다 — 넘칠 만큼 긴 칩의 글은 "…"로 줄이고 전체 이름을 따로 둔다.
 * 칩의 오른쪽 끝에는 감시의 표시 넷의 자리(WATCH_MARKS_WIDTH)를 비워 둔다 — 글은 그 앞에서 끝난다. */
import type { ContainerChip, OutsideNode, ServerBox, ServerMapLine, ServiceGroup, TrafficServerMap } from "@/features/traffic-map/lib/traffic-server-boxes";
import { serverRuleFiringText } from "@/features/traffic-map/lib/traffic-watch-coverage";

export const FIGURE_MARGIN = 16;
export const OUTSIDE_NODE_WIDTH = 150;
/** 상자의 폭 — 칩의 오른쪽에 감시의 표시 넷(WATCH_MARKS_WIDTH)이 들 만큼(감시의 표시 전에는 276). */
export const BOX_WIDTH = 312;
export const BOX_PADDING = 10;
export const BOX_HEADER_HEIGHT = 30;
export const GROUP_HEADER_HEIGHT = 24;
export const GROUP_GAP = 12;
export const CHIP_HEIGHT = 18;
export const CHIP_GAP = 4;
export const CHIP_INSET = 8;
export const LINE_LABEL_FONT_SIZE = 10.5;
export const CHIP_FONT_SIZE = 11;
/** 칩 오른쪽의 감시의 표시 — 갈래 넷(자원 · 로그 · 통신 · 헬스)의 칸 하나의 크기 · 칸 사이 · 칩의 오른쪽 끝에서 띄운 자리. */
export const WATCH_MARK_SIZE = 14;
export const WATCH_MARK_GAP = 2;
export const WATCH_MARK_INSET = 2;
export const WATCH_MARKS_WIDTH = 4 * WATCH_MARK_SIZE + 3 * WATCH_MARK_GAP + WATCH_MARK_INSET;
/** 상자 머리 아래의 글 한 줄(통신 못 읽음 · 규칙 발화)의 높이. */
export const BOX_NOTE_HEIGHT = 16;
const GROUP_WIDTH = BOX_WIDTH - 2 * BOX_PADDING;
const CHIP_WIDTH = GROUP_WIDTH - 2 * CHIP_INSET;
const EMPTY_GROUP_BODY = 20;
const OUTSIDE_NODE_MINIMUM_HEIGHT = 40;
const OUTSIDE_NODE_GAP = 14;
/** 묶음 한쪽의 자리 — 글이 붙는 자리는 글 두 줄이 들 만큼, 아니면 좁게. */
const PORT_FIRST_LABELED = 30;
const PORT_FIRST_PLAIN = 14;
const PORT_STEP_LABELED = 30;
const PORT_STEP_PLAIN = 12;
const PORT_TAIL = 10;
const LANE_STEP = 7;
const LANE_MARGIN = 10;
const LABEL_PADDING = 12;
const MINIMUM_GAP = 56;
const CHANNEL_STEP = 9;
const CHANNEL_FIRST = 16;
const CORNER_RADIUS = 6;
/** 화살촉이 받는 쪽의 테두리에 닿게 — 글은 그 앞에서 끝난다. */
const LABEL_OFFSET = 9;

export interface PlacedChip { chip: ContainerChip; x: number; y: number; width: number; height: number; text: string; fullText: string }
export interface PlacedGroup { group: ServiceGroup; x: number; y: number; width: number; height: number; chips: PlacedChip[] }
export interface PlacedBox { box: ServerBox; x: number; y: number; width: number; height: number; groups: PlacedGroup[] }
export interface PlacedOutsideNode { node: OutsideNode; x: number; y: number; width: number; height: number }
export interface PlacedLineLabel { x: number; y: number; anchor: "start" | "end"; lines: string[] }
export interface PlacedLine { line: ServerMapLine; d: string; label: PlacedLineLabel | null }

export interface TrafficFigureLayout {
  width: number;
  height: number;
  boxes: PlacedBox[];
  outsideNodes: PlacedOutsideNode[];
  lines: PlacedLine[];
}

/** 글자의 폭 어림(px) — ASCII 0.6em · 그 밖(한글 등) 1em. */
export function estimatedTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const character of text) width += character.charCodeAt(0) < 128 ? 0.6 * fontSize : fontSize;
  return width;
}

/** 폭에 들도록 뒤를 "…"로 줄인다(코드 포인트 단위). */
export function fitText(text: string, maximumWidth: number, fontSize: number): string {
  if (estimatedTextWidth(text, fontSize) <= maximumWidth) return text;
  const characters = Array.from(text);
  while (characters.length > 1 && estimatedTextWidth(`${characters.join("")}…`, fontSize) > maximumWidth) characters.pop();
  return `${characters.join("")}…`;
}

/** 칩 안의 글 — 이름 + 갈래의 낱말(색에만 기대지 않는다). 값이 오래된 서버의 칩은 상자의 머리글이 "N분 전 값"을 말한다. */
export function chipTextOf(chip: ContainerChip): string {
  const notes: string[] = [];
  if (chip.kind === "idle_slot") notes.push("쉬는 자리");
  if (chip.kind === "stopped") notes.push(`멈춤(${chip.state ?? "상태 없음"})`);
  if (chip.kind === "unknown" && chip.state === null) notes.push("상태 없음");
  if (chip.kind === "unknown" && chip.state === "unrecognized") notes.push("상태 모름");
  if (chip.unreadable) notes.push("통신 못 읽음");
  return [chip.name, ...notes].join(" · ");
}

/** 상자 머리 아래의 글(위에서 아래로) — 통신 못 읽음(칩으로 찾지 못한 컨테이너) · 서버 단위 규칙의 발화. */
export function serverBoxNotes(box: ServerBox): { kind: "unreadable" | "rule_firing"; text: string }[] {
  const ruleText = serverRuleFiringText(box);
  return [
    ...(box.unreadableContainers.length > 0 ? [{ kind: "unreadable" as const, text: `통신 못 읽음: ${box.unreadableContainers.join(", ")}` }] : []),
    ...(ruleText === null ? [] : [{ kind: "rule_firing" as const, text: ruleText }]),
  ];
}

interface Rect { x: number; y: number; width: number; height: number }
type Side = "left" | "right";
interface Route {
  line: ServerMapLine;
  fromKey: string;
  toKey: string;
  fromColumn: number;
  toColumn: number;
  fromSide: Side;
  toSide: Side;
  labeled: boolean;
}
interface Port { route: Route; end: "from" | "to"; labeled: boolean }

function endKey(end: ServerMapLine["from"]): string {
  return `${end.kind}:${end.key}`;
}

/** 꺾은선의 점들 → 둥근 모서리의 path(같은 점 · 한 줄 위의 점은 뺀다). */
export function roundedPath(points: readonly { x: number; y: number }[]): string {
  const cleaned: { x: number; y: number }[] = [];
  for (const point of points) {
    const last = cleaned.at(-1);
    if (last !== undefined && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue;
    const beforeLast = cleaned.at(-2);
    if (last !== undefined && beforeLast !== undefined
      && ((Math.abs(beforeLast.x - last.x) < 0.01 && Math.abs(last.x - point.x) < 0.01) || (Math.abs(beforeLast.y - last.y) < 0.01 && Math.abs(last.y - point.y) < 0.01))) {
      cleaned[cleaned.length - 1] = point;
      continue;
    }
    cleaned.push(point);
  }
  const format = (value: number) => value.toFixed(1);
  let path = `M ${format(cleaned[0].x)} ${format(cleaned[0].y)}`;
  for (let index = 1; index < cleaned.length - 1; index += 1) {
    const previous = cleaned[index - 1];
    const corner = cleaned[index];
    const next = cleaned[index + 1];
    const incoming = Math.hypot(corner.x - previous.x, corner.y - previous.y);
    const outgoing = Math.hypot(next.x - corner.x, next.y - corner.y);
    const radius = Math.min(CORNER_RADIUS, incoming / 2, outgoing / 2);
    const before = { x: corner.x - ((corner.x - previous.x) / incoming) * radius, y: corner.y - ((corner.y - previous.y) / incoming) * radius };
    const after = { x: corner.x + ((next.x - corner.x) / outgoing) * radius, y: corner.y + ((next.y - corner.y) / outgoing) * radius };
    path += ` L ${format(before.x)} ${format(before.y)} Q ${format(corner.x)} ${format(corner.y)} ${format(after.x)} ${format(after.y)}`;
  }
  const last = cleaned.at(-1)!;
  return `${path} L ${format(last.x)} ${format(last.y)}`;
}

/** 한쪽의 자리들의 높이(위 끝에서 마지막 자리 + 꼬리까지). */
function portsHeight(ports: readonly Port[]): number {
  if (ports.length === 0) return 0;
  let offset = ports[0].labeled ? PORT_FIRST_LABELED : PORT_FIRST_PLAIN;
  for (let index = 1; index < ports.length; index += 1) offset += ports[index].labeled ? PORT_STEP_LABELED : PORT_STEP_PLAIN;
  return offset + PORT_TAIL;
}

export function layoutTrafficFigure(map: TrafficServerMap, lines: readonly ServerMapLine[]): TrafficFigureLayout {
  const hasOutside = map.outsideNodes.length > 0;
  const firstBoxColumn = hasOutside ? 1 : 0;
  const columnCount = firstBoxColumn + map.boxes.length;
  const columnOf = new Map<string, number>();
  for (const node of map.outsideNodes) columnOf.set(`outside:${node.key}`, 0);
  map.boxes.forEach((box, index) => { for (const group of box.groups) columnOf.set(`group:${group.key}`, firstBoxColumn + index); });

  // 1. 선마다의 길 — 어느 칸에서 어느 쪽으로 나가 어느 칸의 어느 쪽으로 드는가
  const routes: Route[] = [];
  for (const line of lines) {
    const fromKey = endKey(line.from);
    const toKey = endKey(line.to);
    const fromColumn = columnOf.get(fromKey);
    const toColumn = columnOf.get(toKey);
    if (fromColumn === undefined || toColumn === undefined) continue;
    const rightward = fromColumn < toColumn;
    const leftward = fromColumn > toColumn;
    routes.push({
      line, fromKey, toKey, fromColumn, toColumn, fromSide: leftward ? "left" : "right", toSide: rightward ? "left" : "right",
      labeled: line.trafficClass !== "health" && line.label.length > 0,
    });
  }
  const portsOf = new Map<string, Port[]>();
  const addPort = (key: string, side: Side, port: Port) => {
    const id = `${key}|${side}`;
    portsOf.set(id, [...(portsOf.get(id) ?? []), port]);
  };
  for (const route of routes) {
    addPort(route.fromKey, route.fromSide, { route, end: "from", labeled: false });
    addPort(route.toKey, route.toSide, { route, end: "to", labeled: route.labeled });
  }
  const sidesHeight = (key: string) => Math.max(portsHeight(portsOf.get(`${key}|left`) ?? []), portsHeight(portsOf.get(`${key}|right`) ?? []));

  // 2. 세로의 자리(상대 — 위의 길은 나중에 더한다)
  const rects = new Map<string, Rect>();
  const placedBoxes: PlacedBox[] = map.boxes.map((box) => {
    const groupsTop = BOX_HEADER_HEIGHT + serverBoxNotes(box).length * BOX_NOTE_HEIGHT;
    let y = groupsTop;
    const groups: PlacedGroup[] = box.groups.map((group) => {
      const chips = group.containers ?? [];
      const content = GROUP_HEADER_HEIGHT + (group.containers === null || chips.length === 0 ? EMPTY_GROUP_BODY : chips.length * (CHIP_HEIGHT + CHIP_GAP)) + 6;
      const height = Math.max(content, sidesHeight(`group:${group.key}`));
      const placed: PlacedGroup = {
        group, x: BOX_PADDING, y, width: GROUP_WIDTH, height,
        chips: chips.map((chip, index) => {
          const fullText = chipTextOf(chip);
          return {
            chip, x: BOX_PADDING + CHIP_INSET, y: y + GROUP_HEADER_HEIGHT + index * (CHIP_HEIGHT + CHIP_GAP), width: CHIP_WIDTH, height: CHIP_HEIGHT,
            text: fitText(fullText, CHIP_WIDTH - 12 - WATCH_MARKS_WIDTH, CHIP_FONT_SIZE), fullText,
          };
        }),
      };
      y += height + GROUP_GAP;
      return placed;
    });
    return { box, x: 0, y: 0, width: BOX_WIDTH, height: groups.length === 0 ? groupsTop + EMPTY_GROUP_BODY + BOX_PADDING : y - GROUP_GAP + BOX_PADDING, groups };
  });
  let outsideY = BOX_HEADER_HEIGHT;
  const placedOutside: PlacedOutsideNode[] = map.outsideNodes.map((node) => {
    const height = Math.max(OUTSIDE_NODE_MINIMUM_HEIGHT, sidesHeight(`outside:${node.key}`));
    const placed = { node, x: 0, y: outsideY, width: OUTSIDE_NODE_WIDTH, height };
    outsideY += height + OUTSIDE_NODE_GAP;
    return placed;
  });
  const contentBottom = Math.max(outsideY - OUTSIDE_NODE_GAP, ...placedBoxes.map((box) => box.height), BOX_HEADER_HEIGHT);

  // 3. 틈의 너비 — 길의 수 + 양쪽 글 띠(그 틈에 놓이는 가장 긴 글)
  const lanesIn = Array.from({ length: columnCount }, () => [] as { route: Route; part: "first" | "second" }[]);
  const leftLabelWidth = Array.from({ length: columnCount }, () => 0);   // 틈의 왼쪽(그 칸의 오른쪽으로 드는 선의 글)
  const rightLabelWidth = Array.from({ length: columnCount }, () => 0);  // 틈의 오른쪽(다음 칸의 왼쪽으로 드는 선의 글)
  const skips: Route[] = [];
  for (const route of routes) {
    const { fromColumn: from, toColumn: to } = route;
    if (from < to) {
      lanesIn[from].push({ route, part: "first" });
      if (to > from + 1) { lanesIn[to - 1].push({ route, part: "second" }); skips.push(route); }
    } else if (from > to) {
      lanesIn[from - 1].push({ route, part: "first" });
      if (from > to + 1) { lanesIn[to].push({ route, part: "second" }); skips.push(route); }
    } else {
      lanesIn[from].push({ route, part: "first" });
    }
    if (route.labeled) {
      const width = Math.max(...route.line.label.map((text) => estimatedTextWidth(text, LINE_LABEL_FONT_SIZE))) + LABEL_PADDING;
      if (route.toSide === "left") rightLabelWidth[to - 1] = Math.max(rightLabelWidth[to - 1], width);
      else leftLabelWidth[to] = Math.max(leftLabelWidth[to], width);
    }
  }
  const gapWidth = (column: number) => {
    const lanes = lanesIn[column].length;
    if (column === columnCount - 1 && lanes === 0) return 0;
    return Math.max(MINIMUM_GAP, leftLabelWidth[column] + rightLabelWidth[column] + 2 * LANE_MARGIN + Math.max(0, lanes - 1) * LANE_STEP);
  };
  const columnLeft: number[] = [];
  const columnWidth = (column: number) => (hasOutside && column === 0 ? OUTSIDE_NODE_WIDTH : BOX_WIDTH);
  let x = FIGURE_MARGIN;
  for (let column = 0; column < columnCount; column += 1) {
    columnLeft.push(x);
    x += columnWidth(column) + gapWidth(column);
  }
  const width = x + FIGURE_MARGIN;
  const laneX = new Map<string, number>();
  for (let column = 0; column < columnCount; column += 1) {
    const start = columnLeft[column] + columnWidth(column) + leftLabelWidth[column] + LANE_MARGIN;
    lanesIn[column].forEach(({ route, part }, index) => laneX.set(`${route.line.key}|${part}`, start + index * LANE_STEP));
  }

  // 4. 칸의 자리를 정하고(x) 위의 길 · 아래의 길을 나눈다
  for (const box of placedBoxes) {
    const left = columnLeft[firstBoxColumn + placedBoxes.indexOf(box)];
    box.x = left;
    for (const group of box.groups) {
      group.x += left;
      for (const chip of group.chips) chip.x += left;
      rects.set(`group:${group.group.key}`, group);
    }
  }
  for (const node of placedOutside) rects.set(`outside:${node.node.key}`, node);
  const centerY = (key: string) => { const rect = rects.get(key)!; return rect.y + rect.height / 2; };
  const topSkips = skips.filter((route) => (centerY(route.fromKey) + centerY(route.toKey)) / 2 <= contentBottom / 2);
  const bottomSkips = skips.filter((route) => !topSkips.includes(route));
  const topSpace = topSkips.length === 0 ? 0 : CHANNEL_FIRST + (topSkips.length - 1) * CHANNEL_STEP + 8;
  const offsetY = FIGURE_MARGIN + topSpace;
  for (const box of placedBoxes) {
    box.y += offsetY;
    for (const group of box.groups) {
      group.y += offsetY;
      for (const chip of group.chips) chip.y += offsetY;
    }
  }
  for (const node of placedOutside) { node.x = columnLeft[0]; node.y += offsetY; }
  const bottom = offsetY + contentBottom;
  const channelY = new Map<string, number>();
  topSkips.forEach((route, index) => channelY.set(route.line.key, offsetY - CHANNEL_FIRST - index * CHANNEL_STEP));
  bottomSkips.forEach((route, index) => channelY.set(route.line.key, bottom + CHANNEL_FIRST + index * CHANNEL_STEP));
  const height = bottom + (bottomSkips.length === 0 ? 0 : CHANNEL_FIRST + (bottomSkips.length - 1) * CHANNEL_STEP + 8) + FIGURE_MARGIN;

  // 5. 자리(묶음의 한쪽 — 다른 끝의 높이 차례로 위에서 아래)
  const portY = new Map<string, number>();
  for (const [id, ports] of portsOf) {
    const rect = rects.get(id.slice(0, id.lastIndexOf("|")))!;
    const ordered = [...ports].sort((left, right) => {
      const otherOf = (port: Port) => centerY(port.end === "from" ? port.route.toKey : port.route.fromKey);
      return otherOf(left) - otherOf(right) || left.route.line.key.localeCompare(right.route.line.key);
    });
    let offset = 0;
    ordered.forEach((port, index) => {
      offset += index === 0 ? (port.labeled ? PORT_FIRST_LABELED : PORT_FIRST_PLAIN) : (port.labeled ? PORT_STEP_LABELED : PORT_STEP_PLAIN);
      portY.set(`${port.route.line.key}|${port.end}`, rect.y + offset);
    });
  }

  // 6. 꺾은선과 글
  const sideX = (key: string, side: Side) => { const rect = rects.get(key)!; return side === "left" ? rect.x : rect.x + rect.width; };
  const placedLines: PlacedLine[] = routes.map((route) => {
    const startX = sideX(route.fromKey, route.fromSide);
    const endX = sideX(route.toKey, route.toSide);
    const startY = portY.get(`${route.line.key}|from`)!;
    const endY = portY.get(`${route.line.key}|to`)!;
    const firstLane = laneX.get(`${route.line.key}|first`)!;
    const secondLane = laneX.get(`${route.line.key}|second`);
    const channel = channelY.get(route.line.key);
    const points = secondLane === undefined || channel === undefined
      ? [{ x: startX, y: startY }, { x: firstLane, y: startY }, { x: firstLane, y: endY }, { x: endX, y: endY }]
      : [{ x: startX, y: startY }, { x: firstLane, y: startY }, { x: firstLane, y: channel }, { x: secondLane, y: channel }, { x: secondLane, y: endY }, { x: endX, y: endY }];
    const lineCount = route.line.label.length;
    const label: PlacedLineLabel | null = route.labeled ? {
      x: route.toSide === "left" ? endX - LABEL_OFFSET : endX + LABEL_OFFSET, y: endY - 4 - (lineCount - 1) * 12, anchor: route.toSide === "left" ? "end" : "start",
      lines: route.line.label,
    } : null;
    return { line: route.line, d: roundedPath(points), label };
  });

  return { width, height, boxes: placedBoxes, outsideNodes: placedOutside, lines: placedLines };
}
