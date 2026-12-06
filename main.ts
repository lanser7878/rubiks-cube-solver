// Rubik's Cube solver for make.fun's rubiks-cube-solver-01 bounty (MIT).
//
// Kociemba's two-phase algorithm, written from the algorithm's standard
// cubie definitions: phase 1 orients every cubie and puts the four
// slice edges into the slice (twist / flip / slice coordinates), phase
// 2 permutes within the subgroup (corner / UD-edge / slice-edge
// permutation coordinates). Coordinate move tables and pruning tables
// are generated at startup from the cubie move definitions. Search is
// IDA* on both phases, deepening phase 1 and keeping the shortest
// total solution found within a fixed node budget per cube (never the
// clock, so two runs write the same bytes); the inverse cube is solved
// too and the shorter answer kept.
//
// Input: /input/<id>/cube.txt, a 54-letter facelet string in Kociemba
// order (faces U, R, F, D, L, B). Output: /output/<id>/solution.txt,
// moves separated by spaces in half-turn metric.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Cubies: corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// Move tables for U, R, F, D, L, B quarter turns: perm[i] is the cubie
// that moves into position i, orient[i] its orientation change there.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
// Facelets of each corner / edge position, indices into the 54 string
// (U 0-8, R 9-17, F 18-26, D 27-35, L 36-44, B 45-53).
const CF = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
            [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EF = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
            [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CCOL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const ECOL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function applyMove(c, m) { // m: face 0..5, quarter turn clockwise
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[CP[m][i]]; co[i] = (c.co[CP[m][i]] + CO[m][i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[EP[m][i]]; eo[i] = (c.eo[EP[m][i]] + EO[m][i]) % 2; }
  return { cp, co, ep, eo };
}
function applySeq(c, seq) { // seq: move ids face*3 + (power-1), power 1..3
  for (const mv of seq) for (let k = 0; k <= mv % 3; k++) c = applyMove(c, (mv / 3) | 0);
  return c;
}
function invertCube(c) {
  const r = solvedCube();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}
function parseFacelets(s) {
  const c = solvedCube();
  for (let i = 0; i < 8; i++) {
    const cols = CF[i].map((j) => s[j]);
    const cubie = CCOL.findIndex((name) => [...name].every((ch) => cols.includes(ch)));
    if (cubie < 0) throw new Error('bad corner');
    c.cp[i] = cubie;
    c.co[i] = cols.findIndex((ch) => ch === 'U' || ch === 'D');
  }
  for (let i = 0; i < 12; i++) {
    const cols = EF[i].map((j) => s[j]);
    const cubie = ECOL.findIndex((name) => [...name].every((ch) => cols.includes(ch)));
    if (cubie < 0) throw new Error('bad edge');
    c.ep[i] = cubie;
    const primary = cubie < 8 ? 'UD' : 'FB';
    c.eo[i] = primary.includes(cols[0]) ? 0 : 1;
  }
  return c;
}

// --- coordinates ---
function twistOf(c) { let x = 0; for (let i = 0; i < 7; i++) x = x * 3 + c.co[i]; return x; }
function flipOf(c) { let x = 0; for (let i = 0; i < 11; i++) x = x * 2 + c.eo[i]; return x; }
const Cnk = [];
for (let n = 0; n < 13; n++) { Cnk[n] = [1]; for (let k = 1; k <= n; k++) Cnk[n][k] = (Cnk[n - 1][k - 1] || 0) + (Cnk[n - 1][k] || 0); }
function sliceOf(c) { // combination rank of slice-edge positions, 0..494
  let x = 0, k = 0;
  for (let i = 11; i >= 0; i--) if (c.ep[i] >= 8) { x += Cnk[11 - i][k + 1] || 0; k++; }
  return x;
}
function permRank(p) {
  let x = 0;
  for (let i = 0; i < p.length; i++) { let n = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) n++; x = x * (p.length - i) + n; }
  return x;
}
function permUnrank(x, n, base) {
  const p = [], avail = [...Array(n).keys()];
  const fact = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
  for (let i = n - 1; i >= 0; i--) { const f = fact[i]; const k = (x / f) | 0; x %= f; p.push(avail.splice(k, 1)[0] + base); }
  return p;
}
const cpermOf = (c) => permRank(c.cp);
const epermOf = (c) => permRank(c.ep.slice(0, 8));
const spermOf = (c) => permRank(c.ep.slice(8).map((e) => e - 8));

// Representative cube for a coordinate value, to derive move tables.
function cubeForTwist(x) { const c = solvedCube(); let s = 0; for (let i = 6; i >= 0; i--) { c.co[i] = x % 3; s += c.co[i]; x = (x / 3) | 0; } c.co[7] = (3 - (s % 3)) % 3; return c; }
function cubeForFlip(x) { const c = solvedCube(); let s = 0; for (let i = 10; i >= 0; i--) { c.eo[i] = x % 2; s += c.eo[i]; x = (x / 2) | 0; } c.eo[11] = s % 2; return c; }
function cubeForSlice(x) {
  const c = solvedCube(); const pos = [];
  let k = 4;
  for (let i = 0; i < 12 && k > 0; i++) {
    const comb = Cnk[11 - i][k] || 0;
    if (x >= comb) { x -= comb; pos.push(i); k--; }
  }
  const rest = [0, 1, 2, 3, 4, 5, 6, 7]; let ri = 0, si = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = pos.includes(i) ? 8 + si++ : rest[ri++];
  return c;
}
function cubeForCperm(x) { const c = solvedCube(); c.cp = permUnrank(x, 8, 0); return c; }
function cubeForEperm(x) { const c = solvedCube(); c.ep = [...permUnrank(x, 8, 0), 8, 9, 10, 11]; return c; }
function cubeForSperm(x) { const c = solvedCube(); c.ep = [0, 1, 2, 3, 4, 5, 6, 7, ...permUnrank(x, 4, 8)]; return c; }

const MOVES18 = [...Array(18).keys()]; // face*3 + power-1
const MOVES_P2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
function moveTable(size, cubeFor, coordOf, moves) {
  const table = new Int32Array(size * moves.length);
  for (let x = 0; x < size; x++) {
    const c = cubeFor(x);
    moves.forEach((mv, j) => { table[x * moves.length + j] = coordOf(applySeq(c, [mv])); });
  }
  return table;
}
function pruneTable(sizeA, sizeB, tableA, tableB, moves) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  dist[0] = 0;
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0, b = s % sizeB, d = dist[s] + 1;
    for (let j = 0; j < moves.length; j++) {
      const ns = tableA[a * moves.length + j] * sizeB + tableB[b * moves.length + j];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

function permMoveTable(size, n, base, moves, kind) {
  // Coordinate transition by composing permutations directly: the
  // move's own permutation (from the solved cube) applied to the
  // coordinate's permutation, then ranked again. For eperm the eight
  // UD edges permute among themselves under phase-2 moves; for sperm
  // the four slice edges do, offset by base.
  const movePerms = moves.map((mv) => {
    const c = applySeq(solvedCube(), [mv]);
    return kind === 'cp' ? c.cp : c.ep;
  });
  const table = new Int32Array(size * moves.length);
  for (let x = 0; x < size; x++) {
    const p = permUnrank(x, n, base);
    moves.forEach((mv, j) => {
      const mp = movePerms[j];
      const q = [];
      for (let i = 0; i < n; i++) q.push(p[mp[base + i] - base]);
      table[x * moves.length + j] = permRank(q.map((v) => v - base));
    });
  }
  return table;
}
let T = null;
function initTables() {
  if (T) return T;
  const twistM = moveTable(2187, cubeForTwist, twistOf, MOVES18);
  const flipM = moveTable(2048, cubeForFlip, flipOf, MOVES18);
  const sliceM = moveTable(495, cubeForSlice, sliceOf, MOVES18);
  const cpermM = permMoveTable(40320, 8, 0, MOVES_P2, 'cp');
  const epermM = permMoveTable(40320, 8, 0, MOVES_P2, 'ep');
  const spermM = permMoveTable(24, 4, 8, MOVES_P2, 'ep');
  T = {
    twistM, flipM, sliceM, cpermM, epermM, spermM,
    pruneTS: pruneTable(2187, 495, twistM, sliceM, MOVES18),
    pruneTF: pruneTable(2187, 2048, twistM, flipM, MOVES18),
    pruneFS: pruneTable(2048, 495, flipM, sliceM, MOVES18),
    pruneCS: pruneTable(40320, 24, cpermM, spermM, MOVES_P2),
    pruneES: pruneTable(40320, 24, epermM, spermM, MOVES_P2),
  };
  return T;
}

// --- search ---
let nodes = 0, nodeBudget = 0;
class Abort extends Error {}
const faceOf = (mv) => (mv / 3) | 0;
// Next move may not repeat the face, nor follow the opposite face of
// the same axis after it (canonical order U<D, R<L, F<B).
const ALLOWED = [];
for (let prev = -1; prev < 18; prev++) {
  const row = [];
  for (let mv = 0; mv < 18; mv++) {
    const f = faceOf(mv), pf = faceOf(prev);
    row.push(prev < 0 || (f !== pf && !(f % 3 === pf % 3 && f < pf)));
  }
  ALLOWED.push(row);
}
const allowed = (mv, prev) => ALLOWED[prev + 1][mv];
function searchP2(cp, ep, sp, depth, prev, path) {
  if (++nodes > nodeBudget) throw new Abort();
  if (cp === 0 && ep === 0 && sp === 0) return [...path];
  if (depth === 0) return null;
  const h = Math.max(T.pruneCS[cp * 24 + sp], T.pruneES[ep * 24 + sp]);
  if (h > depth) return null;
  for (let j = 0; j < MOVES_P2.length; j++) {
    const mv = MOVES_P2[j];
    if (!allowed(mv, prev)) continue;
    path.push(mv);
    const r = searchP2(T.cpermM[cp * 10 + j], T.epermM[ep * 10 + j], T.spermM[sp * 10 + j], depth - 1, mv, path);
    if (r) return r;
    path.pop();
  }
  return null;
}
function solvePhase2(cube, maxDepth, prev) {
  const cp = cpermOf(cube), ep = epermOf(cube), sp = spermOf(cube);
  const h = Math.max(T.pruneCS[cp * 24 + sp], T.pruneES[ep * 24 + sp]);
  if (h > maxDepth) return null;
  return searchP2(cp, ep, sp, maxDepth, prev, []);
}
let bestSol = null;
const h1Of = (twist, flip, slice) => Math.max(
  T.pruneTS[twist * 495 + slice], T.pruneFS[flip * 495 + slice],
  T.pruneTF[twist * 2048 + flip]);
function searchP1(cube, twist, flip, slice, depth, prev, path) {
  if (++nodes > nodeBudget) throw new Abort();
  if (h1Of(twist, flip, slice) > depth) return;
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === 0) {
      const rest = solvePhase2(applySeq(cube, path), bestSol.length - path.length - 1, prev);
      if (rest) bestSol = [...path, ...rest];
    }
    return;
  }
  for (let mv = 0; mv < 18; mv++) {
    if (!allowed(mv, prev)) continue;
    const nt = T.twistM[twist * 18 + mv], nf = T.flipM[flip * 18 + mv], ns = T.sliceM[slice * 18 + mv];
    if (h1Of(nt, nf, ns) >= depth) continue;
    path.push(mv);
    searchP1(cube, nt, nf, ns, depth - 1, mv, path);
    path.pop();
  }
}
function solveCube(cube, budget) {
  initTables();
  nodes = 0; nodeBudget = budget;
  bestSol = new Array(23).fill(0);
  const twist = twistOf(cube), flip = flipOf(cube), slice = sliceOf(cube);
  try {
    for (let d = h1Of(twist, flip, slice); d <= 12 && d < bestSol.length; d++)
      searchP1(cube, twist, flip, slice, d, -1, []);
  } catch (e) {
    if (!(e instanceof Abort)) throw e;
  }
  return bestSol.length <= 22 ? bestSol : null;
}
const NAMES = ['U', 'R', 'F', 'D', 'L', 'B'];
const moveName = (mv) => NAMES[faceOf(mv)] + ['', '2', "'"][mv % 3];

// Views: rotate the whole cube so another axis is vertical (R up, or
// F up), solve there, and map the moves back. Facelet geometry gives
// the rotation permutation; colours are relabelled to the faces they
// land on.
function faceletGeom() {
  const g = [];
  const add = (pos, n) => g.push([pos, n]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add([c - 1, 1, r - 1], [0, 1, 0]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add([1, 1 - r, 1 - c], [1, 0, 0]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add([c - 1, 1 - r, 1], [0, 0, 1]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add([c - 1, -1, 1 - r], [0, -1, 0]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add([-1, 1 - r, c - 1], [-1, 0, 0]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add([1 - c, 1 - r, -1], [0, 0, -1]);
  return g;
}
const GEOM = faceletGeom();
const GEOM_INDEX = new Map(GEOM.map(([pos, n], i) => [pos.join(',') + '|' + n.join(','), i]));
const FACE_OF_NORMAL = { '0,1,0': 'U', '1,0,0': 'R', '0,0,1': 'F', '0,-1,0': 'D', '-1,0,0': 'L', '0,0,-1': 'B' };
const NORMAL_OF_FACE = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };
// Rotations: identity; R up (about z); F up (about x).
const ROTATIONS = [
  ([x, y, z]) => [x, y, z],
  ([x, y, z]) => [-y, x, z],
  ([x, y, z]) => [x, z, -y],
];
function rotateFacelets(s, rot) {
  const out = new Array(54);
  const relabel = {};
  for (const f of NAMES) relabel[f] = FACE_OF_NORMAL[rot(NORMAL_OF_FACE[f]).join(',')];
  for (let i = 0; i < 54; i++) {
    const [pos, n] = GEOM[i];
    out[GEOM_INDEX.get(rot(pos).join(',') + '|' + rot(n).join(','))] = relabel[s[i]];
  }
  return { text: out.join(''), relabel };
}
function solveFacelets(s, budget) {
  initTables();
  let best = null;
  const perSolve = Math.max(200000, (budget / 6) | 0);
  for (const rot of ROTATIONS) {
    const { text, relabel } = rotateFacelets(s, rot);
    const back = {};
    for (const f of NAMES) back[relabel[f]] = f;
    const cube = parseFacelets(text);
    for (const [c, inverse] of [[cube, false], [invertCube(cube), true]]) {
      let sol = solveCube(c, perSolve);
      if (!sol) continue;
      if (inverse) sol = sol.slice().reverse().map((mv) => faceOf(mv) * 3 + (2 - mv % 3));
      const mapped = sol.map((mv) => NAMES.indexOf(back[NAMES[faceOf(mv)]]) * 3 + mv % 3);
      if (!best || mapped.length < best.length) best = mapped;
      if (best.length <= 18) return best.map(moveName);
    }
  }
  if (!best) {
    // Rare hard cube: spend a larger budget on the plain view rather
    // than leave the instance unanswered.
    const cube = parseFacelets(s);
    best = solveCube(cube, 30000000);
    if (!best) {
      const inv = solveCube(invertCube(cube), 30000000);
      if (inv) best = inv.slice().reverse().map((mv) => faceOf(mv) * 3 + (2 - mv % 3));
    }
  }
  if (!best) throw new Error('no solution found');
  return best.map(moveName);
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveFacelets(s, 3000000);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.join(' ') + '\n');
}
