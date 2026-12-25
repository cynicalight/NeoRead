// Copyright (c) 2024 PaddlePaddle Authors. All Rights Reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// Adapted from PaddleX PP-DocLayoutV4 reading order.
// https://github.com/PaddlePaddle/PaddleX/blob/4d1f6ef6c8b25b4321a61486e505ebc027c05723/paddlex/inference/models/layout_analysis/utils.py

type Edges = Map<number, number>[];

function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new RangeError("Invalid reading order index");
  return value;
}

function removeCycles(edges: Edges): void {
  const state = new Uint8Array(edges.length);
  const path: number[] = [];

  function findCycle(node: number): number {
    state[node] = 1;
    path.push(node);
    for (const next of defined(edges[node]).keys()) {
      if (state[next] === 1) return path.indexOf(next);
      if (state[next] === 0) {
        const start = findCycle(next);
        if (start !== -1) return start;
      }
    }
    path.pop();
    state[node] = 2;
    return -1;
  }

  for (;;) {
    state.fill(0);
    path.length = 0;
    let start = -1;
    for (let node = 0; node < edges.length && start === -1; node++) {
      if (state[node] === 0) start = findCycle(node);
    }
    if (start === -1) return;

    // The first edge at the minimum confidence wins ties in DFS cycle order.
    const first = defined(path[start]);
    let weakestFrom = defined(path[path.length - 1]);
    let weakestTo = first;
    let min = Infinity;
    for (let i = start; i < path.length; i++) {
      const from = defined(path[i]);
      const to = path[i + 1] ?? first;
      const confidence = defined(defined(edges[from]).get(to));
      if (confidence < min) {
        min = confidence;
        weakestFrom = from;
        weakestTo = to;
      }
    }
    defined(edges[weakestFrom]).delete(weakestTo);
  }
}

function topologicalSort(
  nodes: number[],
  edges: Edges,
  inDegree: Uint32Array,
  scores: Float32Array,
): number[] {
  const candidates = nodes.filter((node) => inDegree[node] === 0);
  const order: number[] = [];
  const count = edges.length;
  while (candidates.length > 0) {
    let best = 0;
    if (candidates.length > 1) {
      let bestScore = -1;
      for (const [i, node] of candidates.entries()) {
        let score = 0;
        for (const other of candidates) {
          if (other !== node) {
            score = Math.fround(score + defined(scores[other * count + node]));
          }
        }
        if (
          score > bestScore ||
          (score === bestScore && node < defined(candidates[best]))
        ) {
          bestScore = score;
          best = i;
        }
      }
    }
    const node = defined(candidates[best]);
    candidates.splice(best, 1);
    order.push(node);
    for (const next of defined(edges[node]).keys()) {
      const degree = defined(inDegree[next]) - 1;
      inDegree[next] = degree;
      if (degree === 0) candidates.push(next);
    }
  }
  return order;
}

// Match NumPy's pairwise float32 summation of contiguous data.
// Summing in a different order can break ties between components.
function sumFloat32(
  values: Float32Array,
  start: number,
  end: number,
  partial: Float32Array,
): number {
  const round = Math.fround;
  const length = end - start;
  if (length > 128) {
    const split = start + Math.floor(length / 16) * 8;
    return round(
      sumFloat32(values, start, split, partial) +
        sumFloat32(values, split, end, partial),
    );
  }

  let sum = 0;
  let i = start;
  if (length >= 8) {
    const blockEnd = end - (length % 8);
    for (let lane = 0; lane < 8; lane++) partial[lane] = defined(values[start + lane]);
    for (i += 8; i < blockEnd; i += 8) {
      for (let lane = 0; lane < 8; lane++) {
        partial[lane] = defined(partial[lane]) + defined(values[i + lane]);
      }
    }
    const left = round(
      round(defined(partial[0]) + defined(partial[1])) +
        round(defined(partial[2]) + defined(partial[3])),
    );
    const right = round(
      round(defined(partial[4]) + defined(partial[5])) +
        round(defined(partial[6]) + defined(partial[7])),
    );
    sum = round(left + right);
  }
  for (; i < end; i++) sum = round(sum + defined(values[i]));
  return sum;
}

/** Decode ranks for the selected query IDs from row-major model logits. */
export function readingOrder(
  queries: readonly number[],
  relative: Float32Array,
  successor: Float32Array,
  stride: number,
): number[] {
  const unique = [...new Set(queries)].sort((a, b) => a - b);
  const count = unique.length;
  if (count <= 1) return queries.map(() => 0);

  const edges: Edges = [];
  // PaddleX's indexed submatrix has contiguous columns, which it sums for votes.
  const scores = new Float32Array(count * count);
  for (const [from, query] of unique.entries()) {
    const row = query * stride;
    const outgoing = new Map<number, number>();
    edges.push(outgoing);
    for (const [to, other] of unique.entries()) {
      if (to === from) continue;
      const index = row + other;
      const confidence = defined(successor[index]);
      if (confidence > 0) outgoing.set(to, confidence);

      const logit = defined(relative[index]);
      const exp = Math.fround(Math.exp(-Math.abs(logit)));
      const score = Math.fround(
        (logit >= 0 ? 1 : exp) / Math.fround(1 + exp),
      );
      scores[to * count + from] = score;
    }
  }
  removeCycles(edges);

  // Group the nodes in their first-seen order using the undirected view of the DAG.
  const parent = unique.map((_, node) => node);
  function root(node: number): number {
    while (parent[node] !== node) {
      const grandparent = defined(parent[defined(parent[node])]);
      parent[node] = grandparent;
      node = grandparent;
    }
    return node;
  }

  const inDegree = new Uint32Array(count);
  for (const [from, outgoing] of edges.entries()) {
    for (const to of outgoing.keys()) {
      parent[root(from)] = root(to);
      inDegree[to] = defined(inDegree[to]) + 1;
    }
  }
  const groups = new Map<number, number[]>();
  for (let node = 0; node < count; node++) {
    const id = root(node);
    const group = groups.get(id);
    if (group) group.push(node);
    else groups.set(id, [node]);
  }

  const votes = new Float32Array(count);
  const partial = new Float32Array(8);
  const components = Array.from(groups.values(), (nodes) => {
    for (const [i, node] of nodes.entries()) {
      const start = node * count;
      votes[i] = sumFloat32(scores, start, start + count, partial);
    }
    // Relative order votes are summed down columns, so lower means earlier.
    const mean = Math.fround(
      sumFloat32(votes, 0, nodes.length, partial) / nodes.length,
    );
    return { nodes, mean };
  });
  components.sort((a, b) => a.mean - b.mean);

  const ranks = new Map<number, number>();
  for (const { nodes } of components) {
    const order =
      nodes.length === 1 ? nodes : topologicalSort(nodes, edges, inDegree, scores);
    for (const node of order) ranks.set(defined(unique[node]), ranks.size);
  }
  return queries.map((query) => defined(ranks.get(query)));
}
