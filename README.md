# Rubik's Cube solver

An original two-phase (Kociemba-style) solver for the make.fun
rubiks-cube-solver-01 bounty, written from the algorithm's principles.

## How it works

The cube is held in cubie form (corner/edge permutation and orientation).

- **Phase 1** searches for a move sequence that brings the cube into the
  subgroup G1 (all edges and corners oriented, middle-slice edges in the
  middle slice), guided by two pruning tables built by breadth-first search
  over the (slice, twist) and (slice, flip) coordinates.
- **Phase 2** finishes the cube using only the ten G1 moves (U, U2, U', D,
  D2, D', R2, L2, F2, B2), guided by two more pruning tables over the
  (middle-slice, corner permutation) and (middle-slice, edge permutation)
  coordinates.

Unlike a first-solution-only two-phase search, this solver enumerates many
phase-1 prefixes (all of them up to depth 12, within a fixed node budget)
and completes each with an optimal phase-2 search, keeping the shortest
total. That is what beats the house baseline, which stops at its first
solution of at most 22 moves.

## Determinism

Every budget is a fixed node count, never the wall clock, so two runs write
identical bytes. The program reads no clock, no network, and no files
outside its input and output directories.

## Results (practice set)

- Practice score: **662,198** (mean 662.2 points per cube), vs the house
  baseline's 564,967.
- Solution lengths: 16, 20, 20, 21, 19, 20, 20, 19, 20, 20 (mean 19.5,
  baseline mean 21.8).
- Runtime: ~12 seconds for the full 10-cube set (budget is 60 seconds).

## Files

- `main.ts` — the whole solver (cube model, coordinate tables, pruning
  tables, search, I/O). Run as `node main.ts` with `MAKEFUN_INPUT_DIR` and
  `MAKEFUN_OUTPUT_DIR` set; it reads `<id>/cube.txt` and writes
  `<id>/solution.txt` for every instance.
- `LICENSE` — MIT.
