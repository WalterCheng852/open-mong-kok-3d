// Junction lane arrows and sourced stop/give-way paint share one mesh and canvas atlas.
import * as THREE from 'three/webgpu';
import { attribute, texture, uniform, positionWorld, color, mix, smoothstep, max, uv as uvNode, fract, fwidth, vec3 } from 'three/tsl';
import { groundTexture } from './ground-texture.js';
import { night, wet } from './world.js';

import { layoutJunctionMarks } from './roadmark-layout.js';
import { inRoadRibbon } from './road-ribbon.js';
import { triangulate } from './hyd-pavement.js';

const DRIVABLE = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'trunk']);
const ATLAS_W = 2048, ATLAS_H = 512, WHITE = [8 / ATLAS_W, 1 - 8 / ATLAS_H], YELLOW = [8 / ATLAS_W, 1 - 40 / ATLAS_H];
// Paint colours live in the atlas (the material is untinted) so white and yellow share one mesh.
const PAINT_WHITE = '#dadad7', PAINT_YELLOW = '#e1c650';
// Game look: HK tactile warning strips are yellow with raised dots; colour and the 60 mm dot pitch are not from the
// source. The dots are drawn in the shader from world-metre uvs, so they need no atlas tile and cannot seam.
const TACTILE_BASE = '#d8b23a', TACTILE_DOT = '#efd77a', TACTILE_PITCH = .06;
// 0.30 m bus-lane lines and 0.10 m zigzag lines are game values: TPDM V3 gives mark lengths, not widths, in text.
const BUS_LANE_HALF = .15, ZIGZAG_HALF = .05;
// No-stopping lines keep the earlier 120 mm lines at 300 and 580 mm from the road edge: TPDM 5.3.2.55
// draws RM 1040 without dimensions, so these are unverified.
const YELLOW_LINES = [[.30, .42], [.58, .70]];
// Arrow cells are 1.25 m x 4 m at 128 px/m. TPDM V3 5.3.2.39 prints the arrows without dimensions, so
// the outlines are traced from that figure's proportions; only the 4 m / 6 m height is a manual figure.
const ARROW_CELL = { S: 1040, R: 1216, SR: 1392 }, CELL_W = 160, MIN_LANE = 1.5;
// TPDM V3 (Aug 2026) tables 5.5.3.1/5.5.3.2/5.4.2.5/5.4.2.6 and 5.3.2.54/5.3.3.4: [yellow, width m, mark m, gap m].
// Mark/gap 0 means solid. Game values (not from the manual): widths of RM1101-1105, RM1127, RM1133-1134,
// RM1011-1012, RM1035-1037, RM1040-1041, RM1043 and RM1049-1065; colours of RM1037 and RM1049-1065.
const TD_LINE_STYLES = {
  RM1101: [false, .10, 1.0, 5.0],
  RM1102: [false, .10, 2.0, 7.0],
  RM1103: [false, .10, 3.0, 5.0],
  RM1104: [false, .10, 4.0, 2.0],
  RM1105: [false, .10, 6.0, 3.0],
  RM1106: [false, .10, .6, .3],
  RM1107: [false, .10, 1.0, 1.0],
  RM1109: [false, .10, 0, 0],
  RM1127: [false, .10, 4.0, 2.0],
  RM1133: [false, .10, 6.0, 3.0],
  RM1134: [false, .10, 4.0, 2.0],
  // Double lines: TD stores one centre line, so draw two 150 mm lines 100 mm apart (TPDM 5.3.2.1). Which side of
  // RM1002/RM1003 is broken is not in the data, so both are drawn solid.
  RM1001: [false, .15, 0, 0, true],
  RM1002: [false, .15, 0, 0, true],
  RM1003: [false, .15, 0, 0, true],
  RM1004: [false, .15, 0, 0],
  RM1011: [false, .20, 0, 0],
  RM1012: [false, .20, 0, 0],
  RM1013: [false, .20, .6, .3],
  RM1035: [false, .10, 0, 0],
  RM1036: [false, .10, 0, 0],
  RM1037: [false, .10, 0, 0],
  RM1040: [true, .10, 0, 0],
  RM1041: [true, .10, 0, 0],
  RM1043: [true, .10, 0, 0],
  // Bus stop: RM 1048 box and RM 1047 single-stroke "巴士站 BUS STOP" letters; widths and RM 1048's solid line are
  // game values (the manual's Diagram 5.3.2.14 is a figure we cannot read numbers from).
  RM1047: [true, .15, 0, 0],
  RM1048: [true, .15, 0, 0],
  RM1049: [false, .10, 0, 0],
  RM1051: [false, .10, 0, 0],
  RM1052: [false, .10, 0, 0],
  RM1056: [false, .10, 0, 0],
  RM1064: [false, .10, 0, 0],
  RM1065: [false, .10, 0, 0],
};

function paintArrows(ctx) {
  const head = (tipX, tipY, angle, length, half) => {
    const ux = Math.sin(angle), uy = Math.cos(angle), bx = tipX - ux * length, by = tipY - uy * length;
    ctx.beginPath(); ctx.moveTo(tipX, tipY); ctx.lineTo(bx + uy * half, by - ux * half); ctx.lineTo(bx - uy * half, by + ux * half); ctx.fill();
    return [bx, by];
  };
  const shaft = (x, top) => { ctx.beginPath(); ctx.moveTo(x - .15, 0); ctx.lineTo(x + .15, 0); ctx.lineTo(x + .1, top); ctx.lineTo(x - .1, top); ctx.fill(); };
  const cell = (kind, draw) => {
    ctx.save(); ctx.translate(ARROW_CELL[kind] + CELL_W / 2, ATLAS_H); ctx.scale(128, -128);
    ctx.fillStyle = ctx.strokeStyle = PAINT_WHITE; ctx.lineCap = 'butt'; draw(); ctx.restore();
  };
  cell('S', () => { shaft(0, 2.65); head(0, 4, 0, 1.4, .27); });
  cell('R', () => {
    const [bx, by] = head(.44, 4, .6, 1, .29);
    ctx.lineWidth = .22; ctx.beginPath(); ctx.moveTo(-.27, 0); ctx.lineTo(-.27, 2.4); ctx.quadraticCurveTo(-.27, 3, bx + .03, by + .05); ctx.stroke();
  });
  cell('SR', () => {
    shaft(-.22, 2.65); head(-.22, 4, 0, 1.4, .27);
    const [bx, by] = head(.52, 2.7, .55, .72, .22);
    ctx.lineWidth = .17; ctx.beginPath(); ctx.moveTo(-.2, 1.3); ctx.quadraticCurveTo(.05, 1.45, bx + .02, by + .04); ctx.stroke();
  });
}

function roadHeight(road, x, z) {
  if (!road?.y) return 0;
  let best = Infinity, height = 0;
  for (let i = 1; i < road.p.length; i++) {
    const a = road.p[i - 1], b = road.p[i], dx = b[0] - a[0], dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
    if (d < best) { best = d; height = road.y[i - 1] + t * (road.y[i] - road.y[i - 1]); }
  }
  return height;
}

export function createRoadMarks(data, stops = [], approaches = [], turns = null, speedLimits = [], tdArrows = [], tdYellowBoxes = [], tdStreetMarks = [], tdRoadLines = [], tdCrossings = []) {
  const useTdLines = Boolean(tdRoadLines?.length);
  const degree = new Map();
  const visit = p => { const key = p.join(','); degree.set(key, (degree.get(key) || 0) + 1); };
  for (const road of data.roads) { visit(road.p[0]); visit(road.p[road.p.length - 1]); for (let i = 1; i < road.p.length - 1; i++) { visit(road.p[i]); visit(road.p[i]); } }
  const junctions = [...degree].filter(([, n]) => n > 2).map(([key]) => key.split(',').map(Number));
  const markings = [], skipped = { unmatched: 0, signal: 0, direction: 0, narrow: 0 };
  for (const node of stops) {
    let match = null, distance = 2.000001;
    for (const road of data.roads) {
      if (!DRIVABLE.has(road.k)) continue;
      for (let i = 1; i < road.p.length; i++) {
        const a = road.p[i - 1], b = road.p[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < .001) continue;
        const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length;
        const along = Math.max(0, Math.min(length, (node.x - a[0]) * dx + (node.z - a[1]) * dz));
        const x = a[0] + dx * along, z = a[1] + dz * along, d = Math.hypot(node.x - x, node.z - z);
        if (d < distance) { distance = d; match = { road, x, z, dx, dz }; }
      }
    }
    if (!match) { skipped.unmatched++; continue; }
    if (approaches.some(a => Math.hypot(node.x - a.x, node.z - a.z) <= 20)) { skipped.signal++; continue; }
    const { road, x, z } = match;
    let sign = node.direction === 'forward' ? 1 : node.direction === 'backward' ? -1 : 0;
    if (!sign) {
      let nearest = null, nearestDistance = Infinity;
      for (const j of junctions) {
        const d = Math.hypot(j[0] - x, j[1] - z);
        if (d < nearestDistance) { nearestDistance = d; nearest = j; }
      }
      const toward = nearest && (nearest[0] - x) * match.dx + (nearest[1] - z) * match.dz;
      if (Math.abs(toward) > .001) sign = Math.sign(toward);
    }
    // An ambiguous junction or a backward tag on a legal-forward one-way is not a licence to invent traffic.
    if (!sign || (road.o && sign !== 1)) { skipped.direction++; continue; }
    const lanes = road.o ? road.l : Math.max(1, Math.floor(road.l / 2));
    const width = road.o ? road.w : road.w / 2, laneWidth = (width - .7) / lanes;
    if (!(laneWidth >= (node.kind === 'give_way' ? 1.2 : .6))) { skipped.narrow++; continue; }
    const dx = match.dx * sign, dz = match.dz * sign, offset = road.o ? 0 : width / 2;
    markings.push({ kind: node.kind, x: x + dz * offset, z: z - dx * offset, dx, dz,
      road, width, lanes, laneWidth, street: road.zh || road.n, node, oneWay: road.o });
  }
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W; canvas.height = ATLAS_H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = PAINT_YELLOW;
  ctx.fillRect(0, 32, 16, 16);
  ctx.fillStyle = PAINT_WHITE;
  ctx.fillRect(0, 0, 16, 16);
  // Tight glyph bounds let each painted word fill its quad exactly, independently of font metrics.
  for (const [word, left] of [['停', 32], ['STOP', 528]]) {
    ctx.font = '700 240px "PingFang HK", "Noto Sans CJK TC", sans-serif';
    const m = ctx.measureText(word), w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
    const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    ctx.save(); ctx.translate(left, 16); ctx.scale(464 / w, 480 / h);
    ctx.fillText(word, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent); ctx.restore();
  }
  paintArrows(ctx);
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.minFilter = THREE.LinearMipmapLinearFilter; atlas.magFilter = THREE.LinearFilter;
  atlas.anisotropy = 8; // Game sampling setting; paint dimensions remain unchanged.
  const position = [], index = [], uv = [];
  const polygon = (mark, points, triangles, texture = null) => {
    const base = position.length / 3;
    for (let i = 0; i < points.length; i++) {
      const [across, along] = points[i];
      const x = mark.x + mark.dx * along - mark.dz * across, z = mark.z + mark.dz * along + mark.dx * across;
      position.push(x, roadHeight(mark.road, x, z) + .034, z);
      uv.push(...(texture ? texture[i] : WHITE));
    }
    for (const t of triangles) index.push(base + t);
  };
  const quad = (mark, left, right, back, front, texture) => polygon(mark,
    [[left, back], [right, back], [right, front], [left, front]], [0, 1, 2, 0, 2, 3], texture);
  if (!useTdLines) for (const mark of markings) {
    // RM 1012 double stop line: 200 mm lines 300 mm apart (TPDM V3 5.3.2.32 figure).
    if (mark.kind === 'stop') for (const back of [-.1, -.6]) quad(mark, -mark.width / 2, mark.width / 2, back, back + .2);
    else {
      const count = Math.floor((mark.width + .3) / .9), start = -(count * .9 - .3) / 2;
      for (const along of [0, -.5]) {
        for (let dash = 0; dash < count; dash++) {
          const across = start + dash * .9;
          quad(mark, across, across + .6, along - .1, along + .1);
        }
      }
    }
    for (let lane = 0; lane < mark.lanes; lane++) {
      const centre = -mark.width / 2 + .35 + mark.laneWidth * (lane + .5);
      if (mark.kind === 'stop') {
        const half = (mark.laneWidth - .6) / 2;
        // RM 1138 at 50 km/h or below: Chinese 2700 mm, English 1600 mm (Table 5.6.2.2). The manual prints
        // no distance from the line or between the words, so the earlier 2 m and 1.5 m are kept.
        for (const [left, front, length] of [[32, -2, 2.7], [528, -6.2, 1.6]]) {
          // Canvas top maps to the forward edge: the driver reads from the near/bottom edge.
          quad(mark, centre - half, centre + half, front - length, front,
            [[left / ATLAS_W, 16 / ATLAS_H], [(left + 464) / ATLAS_W, 16 / ATLAS_H],
              [(left + 464) / ATLAS_W, 496 / ATLAS_H], [left / ATLAS_W, 496 / ATLAS_H]]);
        }
      } else {
        // Inset the triangle by .15 m perpendicular to each edge, keeping a true hollow outline.
        const inset = .15 * Math.hypot(3.6, .6) / 3.6;
        const points = [[centre - .6, -2], [centre + .6, -2], [centre, -5.6],
          [centre - .6 + inset + .025, -2.15], [centre + .6 - inset - .025, -2.15],
          [centre, -5.6 + inset * 6]];
        polygon(mark, points, [0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4, 2, 0, 3, 2, 3, 5]);
      }
    }
  }
  // Junction arrows: only on signal approaches, at the manual's distances, one per lane with a known turn.
  const layout = layoutJunctionMarks(data, approaches, turns, speedLimits, markings, tdArrows);
  for (const arrow of layout.arrows) {
    if (arrow.laneWidth < MIN_LANE) continue;
    const mirrored = arrow.kind.includes('L'), cellX = ARROW_CELL[arrow.kind.replace('L', 'R')];
    const u0 = (mirrored ? cellX + CELL_W : cellX) / ATLAS_W, u1 = (mirrored ? cellX : cellX + CELL_W) / ATLAS_W;
    const half = CELL_W / 256 * arrow.height / 4;
    // The head tip sits at the stated distance; canvas top (v = 1) is the forward edge.
    quad(arrow, -half, half, -arrow.height, 0, [[u0, 0], [u1, 0], [u1, 1], [u0, 1]]);
  }
  if (!useTdLines) for (const line of layout.lines) quad(line, -.05, .05, 0, line.length);
  // Signal crossings: yellow bars parallel to traffic, 300 mm deep with 700 mm gaps (TPDM Diagram 5.7.3.2
  // allows 250-350 and 600-800). They sit where pedestrian-logic.js walks people across, 4 m past the
  // stop line; the 4 m crossing width is a choice within the manual's 2.5-9 m, not a surveyed value.
  let crossings = 0;
  if (!tdCrossings?.length) for (const a of approaches) {
    const road = a.road;
    if (!road || !DRIVABLE.has(road.k) || (road.y && Math.max(...road.y) >= 2.5)) continue;
    const shift = road.o ? 0 : road.w / 4, count = Math.floor(road.w - 1.1);
    const mark = { x: a.x - a.dz * shift + a.dx * 4, z: a.z + a.dx * shift + a.dz * 4, dx: a.dx, dz: a.dz, road };
    for (let bar = 0; bar < count; bar++) {
      const across = -(count - .7) / 2 + bar;
      quad(mark, across, across + .3, -2, 2, [YELLOW, YELLOW, YELLOW, YELLOW]);
    }
    crossings++;
  }
  // Double yellow lines follow the road edge as one strip per line, with the transverse bar the
  // manual requires at each end (5.3.2.58).
  if (!useTdLines) for (const edge of layout.edges) {
    const half = edge.road.w / 2, pts = edge.points;
    for (const [near, far] of YELLOW_LINES) {
      const base = position.length / 3;
      for (const p of pts) for (const inset of [near, far]) {
        const offset = edge.side * (half - inset), x = p.x + p.dz * offset, z = p.z - p.dx * offset;
        position.push(x, roadHeight(edge.road, x, z) + .034, z); uv.push(...YELLOW);
      }
      // Keep the upward winding on both sides: a back face would flip its normal and go dark at night.
      for (let i = 0; i < pts.length - 1; i++) {
        const q = base + i * 2;
        if (edge.side > 0) index.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); else index.push(q, q + 2, q + 1, q + 1, q + 2, q + 3);
      }
    }
    for (const [p, direction] of [[pts[0], 1], [pts[pts.length - 1], -1]]) {
      const offset = edge.side * (half - .5);
      polygon({ x: p.x + p.dz * offset, z: p.z - p.dx * offset, dx: p.dx * direction, dz: p.dz * direction, road: edge.road },
        [[-.2, 0], [.2, 0], [.2, .12], [-.2, .12]], [0, 1, 2, 0, 2, 3], [YELLOW, YELLOW, YELLOW, YELLOW]);
    }
  }
  // 0.15 m strip width is a game value: neither the TD source nor the manual excerpts we have read state it.
  const groundRoads = data.roads.filter(r => DRIVABLE.has(r.k) && !r.deck && !(r.y && Math.max(...r.y) >= 2.5));
  const pushYellowStrip = (road, a, b, half = .075) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (len < 1e-3) return;
    const nx = dz / len * half, nz = -dx / len * half, base = position.length / 3;
    for (const [x, z] of [[a[0] + nx, a[1] + nz], [a[0] - nx, a[1] - nz],
      [b[0] - nx, b[1] - nz], [b[0] + nx, b[1] + nz]]) {
      position.push(x, roadHeight(road, x, z) + .034, z); uv.push(...YELLOW);
    }
    // Wound to face up: a back face flips its normal and renders the paint black.
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const yellowBoxes = { drawn: 0, rejected: 0 };
  for (const box of tdYellowBoxes) {
    const outline = box?.outline?.length >= 3 ? box.outline : null;
    const lines = box?.lines || [];
    let cx = 0, cz = 0, count = 0;
    if (outline) {
      for (const [x, z] of outline) { cx += x; cz += z; }
      count = outline.length;
    } else {
      for (const line of lines) for (const [x, z] of line) { cx += x; cz += z; count++; }
    }
    if (!count) { yellowBoxes.rejected++; continue; }
    cx /= count; cz /= count;
    const road = groundRoads.find(r => inRoadRibbon(r, cx, cz));
    if (!road) { yellowBoxes.rejected++; continue; }
    if (outline) {
      for (let i = 0; i < outline.length; i++) pushYellowStrip(road, outline[i], outline[(i + 1) % outline.length]);
    }
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) pushYellowStrip(road, line[i - 1], line[i]);
    }
    yellowBoxes.drawn++;
  }
  const pushWhiteStrip = (road, a, b, half) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (len < 1e-3) return;
    const nx = dz / len * half, nz = -dx / len * half, base = position.length / 3;
    for (const [x, z] of [[a[0] + nx, a[1] + nz], [a[0] - nx, a[1] - nz],
      [b[0] - nx, b[1] - nz], [b[0] + nx, b[1] + nz]]) {
      position.push(x, roadHeight(road, x, z) + .034, z); uv.push(...WHITE);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const polylineMidpoint = pts => {
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    let target = total * .5;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (target <= len || i === pts.length - 1) {
        const t = len > 1e-6 ? target / len : 0;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, total];
      }
      target -= len;
    }
    return [pts[0][0], pts[0][1], 0];
  };
  const streetMarks = { zigzag: 0, busLane: 0, busLaneBroken: 0, tactile: 0, tactileOnRoad: 0, rejected: 0 };
  for (const mark of tdStreetMarks) {
    if (!mark || mark.kind === 'tactile') continue;
    const pts = mark.points;
    if (!Array.isArray(pts) || pts.length < 2) { streetMarks.rejected++; continue; }
    const [mx, mz, total] = polylineMidpoint(pts);
    // With the surveyed carriageway, TD's surveyed lines match it directly; otherwise the OSM ribbon decides.
    const road = groundRoads.find(r => inRoadRibbon(r, mx, mz)) || (data.pavement?.inRoad(mx, mz) ? {} : null);
    if (!road) { streetMarks.rejected++; continue; }
    if (mark.kind === 'busLane') {
      for (let i = 1; i < pts.length; i++) pushWhiteStrip(road, pts[i - 1], pts[i], BUS_LANE_HALF);
      streetMarks.busLane++;
    } else if (mark.kind === 'busLaneBroken') {
      // RM 1007: 1000 mm mark, 1000 mm gap carried continuously across polyline vertices.
      let dist = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-3) continue;
        const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
        let s = 0;
        while (s < len - 1e-4) {
          const phase = (dist + s) % 2;
          const end = Math.min(len, s + (phase < 1 ? 1 - phase : 2 - phase));
          if (phase < 1 && end - s > 1e-3) {
            pushWhiteStrip(road, [a[0] + ux * s, a[1] + uz * s], [a[0] + ux * end, a[1] + uz * end], BUS_LANE_HALF);
          }
          s = end > s + 1e-6 ? end : s + 1e-3;
        }
        dist += len;
      }
      streetMarks.busLaneBroken++;
    } else if (mark.kind === 'zigzag') {
      if (pts.length > 2) {
        for (let i = 1; i < pts.length; i++) pushWhiteStrip(road, pts[i - 1], pts[i], ZIGZAG_HALF);
        streetMarks.zigzag++;
      } else {
        // Shape (b) stores only the 2-point centre line: build 2 m marks alternating +-0.25 m (500 mm wide).
        const count = Math.floor(total / 2);
        if (count < 1) { streetMarks.rejected++; continue; }
        const a = pts[0], b = pts[1], ux = (b[0] - a[0]) / total, uz = (b[1] - a[1]) / total;
        const nx = uz, nz = -ux, start = (total - count * 2) * .5;
        for (let i = 0; i < count; i++) {
          const s0 = i % 2 === 0 ? .25 : -.25, d0 = start + i * 2, d1 = d0 + 2;
          pushWhiteStrip(road,
            [a[0] + ux * d0 + nx * s0, a[1] + uz * d0 + nz * s0],
            [a[0] + ux * d1 - nx * s0, a[1] + uz * d1 - nz * s0],
            ZIGZAG_HALF);
        }
        streetMarks.zigzag++;
      }
    } else {
      streetMarks.rejected++;
    }
  }
  const roadLines = { drawn: {}, rejected: {} };
  if (useTdLines) for (const entry of tdRoadLines) {
    if (!Array.isArray(entry) || entry.length < 3) continue;
    const [, code, flat] = entry;
    const style = Object.hasOwn(TD_LINE_STYLES, code) ? TD_LINE_STYLES[code] : null;
    if (!style || !Array.isArray(flat) || flat.length < 4 || flat.length % 2 !== 0) {
      if (typeof code === 'string') roadLines.rejected[code] = (roadLines.rejected[code] || 0) + 1;
      continue;
    }
    const pts = [];
    for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
    const [mx, mz] = polylineMidpoint(pts);
    // With the surveyed carriageway, accept only lines whose midpoint falls on it; otherwise use OSM ribbons.
    const road = data.pavement ? (data.pavement.inRoad(mx, mz) ? {} : null) : groundRoads.find(r => inRoadRibbon(r, mx, mz));
    if (!road) { roadLines.rejected[code] = (roadLines.rejected[code] || 0) + 1; continue; }
    const [isYellow, width, markLen, gapLen, pair] = style;
    const half = width * .5, push = isYellow ? pushYellowStrip : pushWhiteStrip;
    if (pair) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-3) continue;
        for (const side of [-.125, .125]) {
          const ox = (b[1] - a[1]) / len * side, oz = -(b[0] - a[0]) / len * side;
          push(road, [a[0] + ox, a[1] + oz], [b[0] + ox, b[1] + oz], half);
        }
      }
    } else if (!markLen) {
      for (let i = 1; i < pts.length; i++) push(road, pts[i - 1], pts[i], half);
    } else {
      const period = markLen + gapLen;
      let dist = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-3) continue;
        const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
        let s = 0;
        while (s < len - 1e-4) {
          const phase = (dist + s) % period;
          const end = Math.min(len, s + (phase < markLen ? markLen - phase : period - phase));
          if (phase < markLen && end - s > 1e-3) {
            push(road, [a[0] + ux * s, a[1] + uz * s], [a[0] + ux * end, a[1] + uz * end], half);
          }
          s = end > s + 1e-6 ? end : s + 1e-3;
        }
        dist += len;
      }
    }
    roadLines.drawn[code] = (roadLines.drawn[code] || 0) + 1;
  }
  // TD crossing stripes (tools/import-td-crossings.py): yellow bars at signal crossings, white at zebras.
  const crossingStripes = { drawn: 0, rejected: 0 };
  for (const [, kind, ring] of tdCrossings || []) {
    let mx = 0, mz = 0;
    for (let i = 0; i < ring.length; i += 2) { mx += ring[i]; mz += ring[i + 1]; }
    mx /= ring.length / 2; mz /= ring.length / 2;
    const road = data.pavement ? (data.pavement.inRoad(mx, mz) ? {} : null) : groundRoads.find(r => inRoadRibbon(r, mx, mz));
    if (!road) { crossingStripes.rejected++; continue; }
    const paint = kind === 'zebra' ? WHITE : YELLOW;
    triangulate([[ring]], (A, B, C) => {
      const base = position.length / 3;
      for (const P of [A, B, C]) { position.push(P.x, roadHeight(road, P.x, P.y) + .034, P.y); uv.push(...paint); }
      index.push(base, base + 1, base + 2);
    });
    crossingStripes.drawn++;
  }
  const tactileStart = position.length / 3;
  for (const mark of tdStreetMarks) {
    if (!mark || mark.kind !== 'tactile') continue;
    const pts = mark.points;
    if (!Array.isArray(pts) || pts.length < 4) { streetMarks.rejected++; continue; }
    const p0 = pts[0], p1 = pts[1], p2 = pts[2], p3 = pts[3];
    const cx = (p0[0] + p1[0] + p2[0] + p3[0]) / 4, cz = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
    // A strip on the drawn carriageway would be yellow dots on asphalt (the OSM width overruns real footways),
    // so it is left out rather than moved; with the surveyed carriageway this only drops survey disagreements.
    if (data.pavement ? data.pavement.inRoad(cx, cz) : groundRoads.some(r => inRoadRibbon(r, cx, cz))) { streetMarks.tactileOnRoad++; continue; }
    const base = position.length / 3;
    for (const [x, z] of [p0, p1, p2, p3]) {
      position.push(x, .03, z);
      uv.push(x / TACTILE_PITCH, z / TACTILE_PITCH);
    }
    const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    if (area <= 0) index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else index.push(base, base + 2, base + 1, base, base + 3, base + 2);
    streetMarks.tactile++;
  }
  const tactileEnd = position.length / 3;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  // Solid paint must not sample a tiny atlas patch that fades to transparent in distant mip levels.
  // Glyphs still use filtered mipmaps; line silhouettes remain their original geometry widths.
  const solid = [];
  for (let i = 0; i < uv.length; i += 2) {
    const v = i / 2;
    solid.push(v >= tactileStart && v < tactileEnd ? 3 : uv[i] === WHITE[0] && uv[i + 1] === WHITE[1] ? 1 : uv[i] === YELLOW[0] && uv[i + 1] === YELLOW[1] ? 2 : 0);
  }
  geometry.setAttribute('solidPaint',new THREE.Float32BufferAttribute(solid,1));
  // Same paint as the lane dividers; drawn after the road surface, which does not write depth.
  const material = new THREE.MeshStandardNodeMaterial({ alphaTest:.1, roughness:.7, side:THREE.DoubleSide, depthWrite:false, alphaToCoverage:true });
  const sample=texture(atlas), kind=attribute('solidPaint'), isSolid=kind.greaterThan(.5);
  const isYellow=kind.greaterThan(1.5).and(kind.lessThan(2.5)), isTactile=kind.greaterThan(2.5);
  const isWhite=isSolid.and(kind.lessThan(1.5));
  // Dots fade into the base colour once a dot is under about two pixels, so distant strips do not shimmer.
  const dotCell=uvNode(), dotBlur=max(fwidth(dotCell.x),fwidth(dotCell.y));
  const dots=smoothstep(.27,.2,fract(dotCell).sub(.5).length()).mul(smoothstep(.5,.25,dotBlur));
  const tactileColor=mix(color(new THREE.Color(TACTILE_BASE)),color(new THREE.Color(TACTILE_DOT)),dots);
  const white=new THREE.Color(PAINT_WHITE), yellow=new THREE.Color(PAINT_YELLOW);
  // A nested select between two vec3(Color) constants compiled the yellow branch to black; mix keeps both.
  const solidColor=mix(color(white),color(yellow),isYellow.select(1,0));
  const paint=mix(mix(sample.rgb,solidColor,isSolid.select(1,0)),tactileColor,isTactile.select(1,0));
  // Tyres scuff the paint: aggregate shows through it in broad worn areas, never so much that a line stops reading.
  const grain=groundTexture(), scuff=smoothstep(.35,.75,texture(grain,positionWorld.xz.div(.9)).r.mul(.6).add(texture(grain,positionWorld.zx.div(17)).b.mul(.55)));
  const soiled=texture(grain,positionWorld.xz.div(6)).b.mul(.3).add(.72);
  material.colorNode=mix(paint.mul(soiled),vec3(.10,.10,.097),scuff.mul(.5)); material.opacityNode=isSolid.select(1,sample.a);
  const lightPosition=uniform(new THREE.Vector3()), lightDirection=uniform(new THREE.Vector3(0,0,1));
  const reach=uniform(80), outer=uniform(Math.cos(.5)), inner=uniform(Math.cos(.2)), power=uniform(0);
  const ray=positionWorld.sub(lightPosition), distance=ray.length();
  const cone=smoothstep(outer,inner,ray.normalize().dot(lightDirection));
  const fade=distance.div(reach).oneMinus().clamp(0,1);
  // The actual spotlight controls cone, range and switch state; 0.6 is a game reflectivity value.
  const whiteMask=isSolid.select(isWhite.select(1,0),sample.b.greaterThan(.5).select(1,0));
  material.emissiveNode=paint.mul(whiteMask).mul(cone).mul(fade).mul(power).mul(max(night,wet)).mul(.6);
  const mesh = new THREE.Mesh(geometry, material);
  const target=new THREE.Vector3();
  mesh.userData.updateHeadlight=lamp=>{
    lamp.getWorldPosition(lightPosition.value);lamp.target.getWorldPosition(target);
    lightDirection.value.copy(target).sub(lightPosition.value).normalize();
    reach.value=lamp.distance;outer.value=Math.cos(lamp.angle);inner.value=Math.cos(lamp.angle*(1-lamp.penumbra));
    power.value=Math.min(1,lamp.intensity/260);
  };
  mesh.userData.paintSettings={anisotropy:8,solidAtlasBypass:true,reflectivity:.6,headlightBounded:true};
  mesh.renderOrder = 0; mesh.name = 'roadmarks';
  mesh.userData.stops = { total: stops.length, drawn: markings.length, skipped, markings };
  mesh.userData.lines = useTdLines ? 0 : layout.lines.length;
  mesh.userData.edges = useTdLines ? 0 : layout.edges.length;
  mesh.userData.crossings = crossings;
  mesh.userData.yellowBoxes = yellowBoxes;
  mesh.userData.tdStreetMarks = streetMarks;
  mesh.userData.tdCrossings = crossingStripes;
  mesh.userData.tdRoadLines = roadLines;
  mesh.userData.arrows = { drawn: layout.arrows.length, ...layout.stats, list: layout.arrows };
  return mesh;
}
