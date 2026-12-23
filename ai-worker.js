import { ChessEngine } from './engine.js';
import { chooseMoveFromEngine } from './ai.js';

self.onmessage = (event) => {
  const data = event.data || {};
  const { id, level, fen, historyHashes } = data;
  try {
    const engine = new ChessEngine(fen);
    const stats = {};
    const started = performance.now();
    const move = chooseMoveFromEngine(engine, level, { historyHashes, stats });
    self.postMessage({
      id,
      move,
      stats: {
        depth: stats.depth || 0,
        nodes: stats.nodes || 0,
        ms: Math.round(performance.now() - started),
      },
    });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
