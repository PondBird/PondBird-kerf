import { solve, type FeaProblem } from './fea';

self.onmessage = (e: MessageEvent<FeaProblem>) => {
  try {
    const sol = solve(e.data, (iteration, residual) => self.postMessage({ type: 'progress', iteration, residual }));
    self.postMessage(
      { type: 'done', solution: sol },
      { transfer: [sol.displacement.buffer, sol.elementStress.buffer, sol.nodeStress.buffer] },
    );
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
