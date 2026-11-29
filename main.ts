// Rubik's Cube solver — an original two-phase (Kociemba-style) solver.
//
// Approach: the cube is held in cubie form (corner/edge permutation and
// orientation). Phase 1 searches for a move sequence that brings the cube into
// the subgroup G1 (all edges and corners oriented, middle-slice edges in the
// middle slice), guided by two pruning tables. Phase 2 finishes the cube
// using only the ten G1 moves, guided by two more pruning tables. The search
// tries many phase-1 prefixes and keeps the shortest total, which is what
// beats a first-solution-only two-phase search. Every budget is a fixed node
// count, never the wall clock, so two runs write identical bytes.
//
// I/O: reads MAKEFUN_INPUT_DIR/<id>/cube.txt (54-letter Kociemba facelet
// string, faces U R F D L B) and writes MAKEFUN_OUTPUT_DIR/<id>/solution.txt
// (moves separated by spaces, half-turn metric).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U=0 R=1 F=2 D=3 L=4 B=5. Corners 0=URF 1=UFL 2=ULB 3=UBR 4=DFR 5=DLF
// 6=DBL 7=DRB. Edges 0=UR 1=UF 2=UL 3=UB 4=DR 5=DF 6=DL 7=DB 8=FR 9=FL 10=BL
// 11=BR. A move number is face*3 + power (0 quarter, 1 half, 2 counter).
const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six clockwise quarter turns, as cubie permutations and orientation
// deltas, derived from the cube's geometry: for a face turn, each cubie on
// that face moves to the next position clockwise as seen from outside, and
// the orientation delta is the twist/flip the cubie picks up on arrival.
// cp[to] is the position the cubie now at `to` came from; co[to] the twist
// added to it; same for edges.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Apply one clockwise quarter turn of `face` to the cubie arrays in place.
function quarter(cp: number[], co: number[], ep: number[], eo: number[], face: number): void {
  const M = BASIC[face];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    const s = M.cp[i];
    ncp[i] = cp[s];
    nco[i] = (co[s] + M.co[i]) % 3;
  }
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    const s = M.ep[i];
    nep[i] = ep[s];
    neo[i] = (eo[s] + M.eo[i]) % 2;
  }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}

// Apply move number m (face*3 + power) to the cubie arrays in place.
function applyMove(cp: number[], co: number[], ep: number[], eo: number[], m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarter(cp, co, ep, eo, face);
}

// Facelet indices: face f (U=0 R=1 F=2 D=3 L=4 B=5), position n (1..9) on
// that face as seen from outside, row by row. The corner/edge tables list,
// per cubie, the facelet index of each of its stickers in the order of the
// cubie's colour name (e.g. URF: U sticker, then R, then F).
const fi = (face: number, n: number): number => 9 * face + n - 1;
const CORNER_FACELET = [
  [fi(0, 9), fi(1, 1), fi(2, 3)], [fi(0, 7), fi(2, 1), fi(4, 3)],
  [fi(0, 1), fi(4, 1), fi(5, 3)], [fi(0, 3), fi(5, 1), fi(1, 3)],
  [fi(3, 3), fi(2, 9), fi(1, 7)], [fi(3, 1), fi(4, 9), fi(2, 7)],
  [fi(3, 7), fi(5, 9), fi(4, 7)], [fi(3, 9), fi(1, 9), fi(5, 7)],
];
const EDGE_FACELET = [
  [fi(0, 6), fi(1, 2)], [fi(0, 8), fi(2, 2)], [fi(0, 4), fi(4, 2)], [fi(0, 2), fi(5, 2)],
  [fi(3, 6), fi(1, 8)], [fi(3, 2), fi(2, 8)], [fi(3, 4), fi(4, 8)], [fi(3, 8), fi(5, 8)],
  [fi(2, 6), fi(1, 4)], [fi(2, 4), fi(4, 6)], [fi(5, 6), fi(4, 4)], [fi(5, 4), fi(1, 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(cp: number[], co: number[], ep: number[], eo: number[]): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + co[i]) % 3]] = CORNER_COLOR[cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + eo[i]) % 2]] = EDGE_COLOR[ep[i]][n];
  }
  return out.join('');
}

function fromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------- coordinate encoding
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C = (n: number, k: number): number => {
  if (k < 0 || k > n || n < 0) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};

// Corner orientation as a base-3 number over co[0..6] (co[7] follows).
const twistOf = (co: number[]): number => {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
};
const twistToCo = (t: number): number[] => {
  const co = new Array<number>(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
};

// Edge orientation as a binary number over eo[0..10] (eo[11] follows).
const flipOf = (eo: number[]): number => {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
};
const flipToEo = (f: number): number[] => {
  const eo = new Array<number>(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
};

// Middle-slice coordinate: which 4 of the 12 edge positions hold the middle
// edges (FR FL BL BR, numbers 8..11). Ranked by the combinatorial number
// system, mirrored so the solved cube is 0.
const sliceOf = (ep: number[]): number => {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (C(pos[0], 1) + C(pos[1], 2) + C(pos[2], 3) + C(pos[3], 4));
};
const sliceToPos = (s: number): number[] => {
  let r = 494 - s;
  const pos = [0, 0, 0, 0];
  for (let k = 3; k >= 0; k--) {
    let best = k;
    for (let cand = k; cand <= 11; cand++) {
      if (C(cand, k + 1) <= r) best = cand;
      else break;
    }
    pos[k] = best;
    r -= C(best, k + 1);
  }
  return pos;
};

// A permutation of 0..n-1 as a factorial-number-system rank, and back.
const permToRank = (p: number[]): number => {
  const n = p.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
};
const rankToPerm = (r: number, n: number): number[] => {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (r / f) | 0;
    r %= f;
    out[i] = pool.splice(idx, 1)[0];
  }
  return out;
};

// ------------------------------------------------------------ move tables
// Phase-1 coordinate move tables, built by applying each of the 18 moves to
// a cube carrying that coordinate and re-encoding the result.
const NTWIST = 2187;
const NFLIP = 2048;
const NSLICE = 495;
const NCORN = 40320;
const NEDGE = 40320;
const NMID = 24;

function buildTwistMove(): Uint16Array {
  const tab = new Uint16Array(NTWIST * 18);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = new Array<number>(12).fill(0);
  for (let t = 0; t < NTWIST; t++) {
    const co0 = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const co = co0.slice();
      applyMove(cp, co, ep, eo, m);
      tab[t * 18 + m] = twistOf(co);
      // restore identity corners for the next move
      for (let i = 0; i < 8; i++) cp[i] = i;
      for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = 0; }
    }
  }
  return tab;
}

function buildFlipMove(): Uint16Array {
  const tab = new Uint16Array(NFLIP * 18);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = new Array<number>(8).fill(0);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let f = 0; f < NFLIP; f++) {
    const eo0 = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const eo = eo0.slice();
      applyMove(cp, co, ep, eo, m);
      tab[f * 18 + m] = flipOf(eo);
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) ep[i] = i;
    }
  }
  return tab;
}

function buildSliceMove(): Uint16Array {
  const tab = new Uint16Array(NSLICE * 18);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = new Array<number>(8).fill(0);
  const eo = new Array<number>(12).fill(0);
  for (let s = 0; s < NSLICE; s++) {
    const pos = sliceToPos(s);
    const ep0 = new Array<number>(12);
    let u = 0;
    for (let i = 0; i < 12; i++) ep0[i] = -1;
    for (let k = 0; k < 4; k++) ep0[pos[k]] = 8 + k;
    for (let i = 0; i < 12; i++) if (ep0[i] < 0) ep0[i] = u++;
    for (let m = 0; m < 18; m++) {
      const ep = ep0.slice();
      applyMove(cp, co, ep, eo, m);
      tab[s * 18 + m] = sliceOf(ep);
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) eo[i] = 0;
    }
  }
  return tab;
}

// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2, as 18-move numbers.
const P2: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE: number[] = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

function buildCornMove(): Uint16Array {
  const tab = new Uint16Array(NCORN * 10);
  const co = new Array<number>(8).fill(0);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = new Array<number>(12).fill(0);
  for (let c = 0; c < NCORN; c++) {
    const cp0 = rankToPerm(c, 8);
    for (let j = 0; j < 10; j++) {
      const cp = cp0.slice();
      applyMove(cp, co, ep, eo, P2[j]);
      tab[c * 10 + j] = permToRank(cp);
      for (let i = 0; i < 8; i++) co[i] = 0;
      for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = 0; }
    }
  }
  return tab;
}

function buildEdgeMove(): Uint16Array {
  const tab = new Uint16Array(NEDGE * 10);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = new Array<number>(8).fill(0);
  const eo = new Array<number>(12).fill(0);
  for (let e = 0; e < NEDGE; e++) {
    const perm = rankToPerm(e, 8);
    const ep0 = new Array<number>(12);
    for (let i = 0; i < 8; i++) ep0[i] = perm[i];
    for (let i = 8; i < 12; i++) ep0[i] = i;
    for (let j = 0; j < 10; j++) {
      const ep = ep0.slice();
      applyMove(cp, co, ep, eo, P2[j]);
      tab[e * 10 + j] = permToRank(ep.slice(0, 8));
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) eo[i] = 0;
    }
  }
  return tab;
}

function buildMidMove(): Uint16Array {
  const tab = new Uint16Array(NMID * 10);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = new Array<number>(8).fill(0);
  const eo = new Array<number>(12).fill(0);
  for (let s = 0; s < NMID; s++) {
    const perm = rankToPerm(s, 4);
    const ep0 = new Array<number>(12);
    for (let i = 0; i < 8; i++) ep0[i] = i;
    for (let i = 0; i < 4; i++) ep0[8 + i] = 8 + perm[i];
    for (let j = 0; j < 10; j++) {
      const ep = ep0.slice();
      applyMove(cp, co, ep, eo, P2[j]);
      tab[s * 10 + j] = permToRank(ep.slice(8, 12).map((v) => v - 8));
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) eo[i] = 0;
    }
  }
  return tab;
}

// ---------------------------------------------------------- pruning tables
// Breadth-first search over a pair of coordinates, from the solved pair.
// Index = a * sizeB + b. Unvisited cells stay 255.
function buildPrun(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array, nMoves: number): Uint8Array {
  const n = sizeA * sizeB;
  const tab = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  tab[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = tab[cur];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ni = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (tab[ni] === 255) {
        tab[ni] = d + 1;
        queue[tail++] = ni;
      }
    }
  }
  return tab;
}

// ------------------------------------------------------------- the search
const OPP = (f: number): number => (f + 3) % 6;

// Tables, built once at startup.
let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cornMove: Uint16Array;
let edgeMove: Uint16Array;
let midMove: Uint16Array;
let prunST: Uint8Array;
let prunSF: Uint8Array;
let prunCorn: Uint8Array;
let prunEdge: Uint8Array;

function initTables(): void {
  twistMove = buildTwistMove();
  flipMove = buildFlipMove();
  sliceMove = buildSliceMove();
  cornMove = buildCornMove();
  edgeMove = buildEdgeMove();
  midMove = buildMidMove();
  prunST = buildPrun(NSLICE, NTWIST, sliceMove, twistMove, 18);
  prunSF = buildPrun(NSLICE, NFLIP, sliceMove, flipMove, 18);
  prunCorn = buildPrun(NMID, NCORN, midMove, cornMove, 10);
  prunEdge = buildPrun(NMID, NEDGE, midMove, edgeMove, 10);
}

// Phase-1 depth-first enumeration, exact depths, increasing. Collects move
// lists that bring the cube into G1, up to maxSolutions, within nodeBudget.
function dfs1(
  twist: number, flip: number, slice: number,
  depthLeft: number, depth: number, prevFace: number,
  moves: number[], targetDepth: number,
  out: number[][], maxSolutions: number,
  counter: { n: number }, nodeBudget: number,
): void {
  if (counter.n >= nodeBudget || out.length >= maxSolutions) return;
  counter.n++;
  const h = Math.max(prunST[slice * NTWIST + twist], prunSF[slice * NFLIP + flip]);
  if (h === 0) {
    if (depth === targetDepth) out.push(moves.slice());
    return;
  }
  if (h > depthLeft || depthLeft === 0) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPP(prevFace) && face < prevFace) continue;
    moves.push(m);
    dfs1(
      twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
      depthLeft - 1, depth + 1, face, moves, targetDepth, out, maxSolutions, counter, nodeBudget,
    );
    moves.pop();
    if (counter.n >= nodeBudget || out.length >= maxSolutions) return;
  }
}

function enumPhase1(
  twist: number, flip: number, slice: number,
  maxDepth: number, maxSolutions: number, nodeBudget: number,
  out: number[][], counter: { n: number },
): void {
  const h0 = Math.max(prunST[slice * NTWIST + twist], prunSF[slice * NFLIP + flip]);
  for (let L = h0; L <= maxDepth; L++) {
    dfs1(twist, flip, slice, L, 0, -1, [], L, out, maxSolutions, counter, nodeBudget);
    if (out.length >= maxSolutions || counter.n >= nodeBudget) break;
  }
}

// Phase-2 IDA*: shortest completion within maxDepth, or null. The first move
// may not repeat the last phase-1 face.
function dfs2(
  corn: number, edge: number, mid: number,
  depthLeft: number, prevFace: number,
  moves: number[], counter: { n: number }, nodeBudget: number,
): number[] | null {
  if (counter.n >= nodeBudget) return null;
  counter.n++;
  const h = Math.max(prunCorn[mid * NCORN + corn], prunEdge[mid * NCORN + edge]);
  if (h === 0) return moves.slice();
  if (h > depthLeft || depthLeft === 0) return null;
  for (let j = 0; j < 10; j++) {
    const face = P2_FACE[j];
    if (face === prevFace) continue;
    if (face === OPP(prevFace) && face < prevFace) continue;
    moves.push(P2[j]);
    const r = dfs2(
      cornMove[corn * 10 + j], edgeMove[edge * 10 + j], midMove[mid * 10 + j],
      depthLeft - 1, face, moves, counter, nodeBudget,
    );
    if (r) return r;
    moves.pop();
    if (counter.n >= nodeBudget) return null;
  }
  return null;
}

function searchPhase2(
  corn: number, edge: number, mid: number,
  maxDepth: number, lastFace: number,
  nodeBudget: number, counter: { n: number },
): number[] | null {
  const h0 = Math.max(prunCorn[mid * NCORN + corn], prunEdge[mid * NCORN + edge]);
  if (h0 > maxDepth) return null;
  for (let L = h0; L <= maxDepth; L++) {
    const r = dfs2(corn, edge, mid, L, lastFace, [], counter, nodeBudget);
    if (r) return r;
    if (counter.n >= nodeBudget) return null;
  }
  return null;
}

// Merge consecutive moves on the same face (U U -> U2, U U' -> nothing).
// A safety pass; the searches already avoid such pairs.
function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last !== undefined && (last / 3 | 0) === (m / 3 | 0)) {
      const sum = (last % 3) + (m % 3) + 2; // quarter turns, 2..6
      out.pop();
      const rem = sum % 4;
      if (rem === 1) out.push(((m / 3) | 0) * 3 + 0);
      else if (rem === 2) out.push(((m / 3) | 0) * 3 + 1);
      else if (rem === 3) out.push(((m / 3) | 0) * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// Fixed work budgets (node counts, never the clock) — the same work every run.
const P1_MAX_DEPTH = 12;
const P1_MAX_SOLUTIONS = 10000;
const P1_NODE_BUDGET = 30000000;
const P2_TOTAL_NODE_BUDGET = 5000000;
const P2_PER_CALL_NODE_CAP = 1000000;

function solveCube(cp0: number[], co0: number[], ep0: number[], eo0: number[]): number[] {
  const twist = twistOf(co0);
  const flip = flipOf(eo0);
  const slice = sliceOf(ep0);
  let best: number[] | null = null;
  let bestLen = 23; // first accept anything up to 22, then only improvements
  const p1counter = { n: 0 };
  const p2counter = { n: 0 };
  const sols: number[][] = [];
  enumPhase1(twist, flip, slice, P1_MAX_DEPTH, P1_MAX_SOLUTIONS, P1_NODE_BUDGET, sols, p1counter);
  for (const p1 of sols) {
    if (p2counter.n >= P2_TOTAL_NODE_BUDGET) break;
    const d1 = p1.length;
    const limit = bestLen - 1 - d1;
    if (limit < 0) continue;
    const cp = cp0.slice();
    const co = co0.slice();
    const ep = ep0.slice();
    const eo = eo0.slice();
    for (const m of p1) applyMove(cp, co, ep, eo, m);
    const corn = permToRank(cp);
    const edge = permToRank(ep.slice(0, 8));
    const mid = permToRank(ep.slice(8, 12).map((v) => v - 8));
    const lastFace = (p1[p1.length - 1] / 3) | 0;
    const callCounter = { n: 0 };
    const p2 = searchPhase2(corn, edge, mid, Math.min(limit, 14), lastFace, P2_PER_CALL_NODE_CAP, callCounter);
    p2counter.n += callCounter.n;
    if (p2) {
      const total = p1.concat(p2);
      if (total.length < bestLen) {
        best = total;
        bestLen = total.length;
      }
    }
  }
  if (best === null) {
    // Fallback: loosen the phase-2 limit for the first few prefixes.
    for (const p1 of sols.slice(0, 10)) {
      const cp = cp0.slice();
      const co = co0.slice();
      const ep = ep0.slice();
      const eo = eo0.slice();
      for (const m of p1) applyMove(cp, co, ep, eo, m);
      const corn = permToRank(cp);
      const edge = permToRank(ep.slice(0, 8));
      const mid = permToRank(ep.slice(8, 12).map((v) => v - 8));
      const lastFace = (p1[p1.length - 1] / 3) | 0;
      const callCounter = { n: 0 };
      const p2 = searchPhase2(corn, edge, mid, 18, lastFace, P2_PER_CALL_NODE_CAP, callCounter);
      if (p2) {
        best = p1.concat(p2);
        break;
      }
    }
  }
  return best === null ? [] : simplify(best);
}

// --------------------------------------------------------------------- I/O
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  let moves: number[] = [];
  try {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    moves = solveCube(cube.cp, cube.co, cube.ep, cube.eo);
  } catch {
    moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}


