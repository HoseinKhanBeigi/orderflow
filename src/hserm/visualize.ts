import { symmetricEigen } from './linalg.js';
import type { EffortResponsePoint, Prediction, SequentialState, TrajectoryFeatures } from './types.js';

function svgWrap(width: number, height: number, body: string, title: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><title>${title}</title><rect width="100%" height="100%" fill="#0f1419"/>${body}</svg>`;
}

function scale(value: number, min: number, max: number, start: number, size: number): number {
  if (!(max > min)) return start + size / 2;
  return start + ((value - min) / (max - min)) * size;
}

function bounds(values: number[]): { min: number; max: number } {
  const finite = values.filter((value) => Number.isFinite(value));
  if (!finite.length) return { min: -1, max: 1 };
  return { min: Math.min(...finite), max: Math.max(...finite) };
}

/** Structured plot data plus SVG renderings for the effort–response state space. */
export class StateSpaceVisualizer {
  effortResponseSpace(points: EffortResponsePoint[], currentIndex?: number): { svg: string; points: Array<{ effort: number; response: number; index: number }> } {
    const usable = points.filter((point) => point.valid);
    const data = usable.map((point) => ({ effort: point.effort, response: point.response, index: point.index }));
    const xb = bounds(data.map((point) => point.effort));
    const yb = bounds(data.map((point) => point.response));
    const circles = data
      .map((point) => {
        const x = scale(point.effort, xb.min, xb.max, 30, 340);
        const y = 200 - scale(point.response, yb.min, yb.max, 20, 160);
        const current = point.index === currentIndex;
        return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${current ? 4 : 2}" fill="${current ? '#f0b429' : '#5aa2ff'}" />`;
      })
      .join('');
    return {
      points: data,
      svg: svgWrap(400, 220, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Effort–response state space</text>${circles}`, 'Effort-response state space'),
    };
  }

  trajectory(points: EffortResponsePoint[], from: number, to: number): string {
    const slice = points.filter((point) => point.valid && point.index >= from && point.index <= to);
    if (!slice.length) return svgWrap(400, 220, '', 'Historical market trajectory');
    const xb = bounds(slice.map((point) => point.effort));
    const yb = bounds(slice.map((point) => point.response));
    const path = slice
      .map((point, i) => {
        const x = scale(point.effort, xb.min, xb.max, 30, 340);
        const y = 200 - scale(point.response, yb.min, yb.max, 20, 160);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(' ');
    return svgWrap(400, 220, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Historical trajectory</text><path d="${path}" fill="none" stroke="#7ddea0" stroke-width="1.5"/>`, 'Historical market trajectory');
  }

  velocity(features: Array<TrajectoryFeatures | null>): string {
    const usable = features.filter((item): item is TrajectoryFeatures => item != null);
    const bars = usable.slice(-40).map((item, i) => {
      const h = Math.min(140, item.contentDisplacement * 40);
      return `<rect x="${20 + i * 9}" y="${180 - h}" width="6" height="${h}" fill="#c792ea"/>`;
    }).join('');
    return svgWrap(400, 200, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Content displacement (candle-state change)</text>${bars}`, 'State velocity');
  }

  acceleration(features: Array<TrajectoryFeatures | null>): string {
    const usable = features.filter((item): item is TrajectoryFeatures => item != null);
    const bars = usable.slice(-40).map((item, i) => {
      const magnitude = Math.hypot(...item.windowAcceleration.slice(0, 2));
      const h = Math.min(140, magnitude * 30);
      return `<rect x="${20 + i * 9}" y="${180 - h}" width="6" height="${h}" fill="#f78c6c"/>`;
    }).join('');
    return svgWrap(400, 200, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Window acceleration magnitude</text>${bars}`, 'State acceleration');
  }

  transitions(features: Array<TrajectoryFeatures | null>): string {
    const usable = features.filter((item): item is TrajectoryFeatures => item != null).slice(-60);
    const marks = usable
      .map((item, i) => (item.regimeChanged ? `<circle cx="${16 + i * 6}" cy="100" r="3" fill="#f0b429"/>` : `<circle cx="${16 + i * 6}" cy="100" r="2" fill="#4c5a68"/>`))
      .join('');
    return svgWrap(400, 180, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Geometric state transitions</text>${marks}`, 'State transitions');
  }

  neighbors(queryIndex: number, neighborIndices: number[]): string {
    const marks = neighborIndices
      .map((index, i) => `<text x="16" y="${36 + i * 14}" fill="#d7e0ea" font-size="11">neighbor ${index}</text>`)
      .join('');
    return svgWrap(320, 40 + neighborIndices.length * 14, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Nearest contexts for ${queryIndex}</text>${marks}`, 'Nearest-neighbor contexts');
  }

  kernelMatrix(matrix: number[][]): string {
    const n = matrix.length;
    const cell = n ? Math.max(2, Math.floor(180 / n)) : 2;
    let body = `<text x="12" y="16" fill="#d7e0ea" font-size="11">Kernel similarity</text>`;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const value = Math.max(0, Math.min(1, matrix[i]![j]!));
        const shade = Math.round(40 + value * 200);
        body += `<rect x="${20 + j * cell}" y="${24 + i * cell}" width="${cell}" height="${cell}" fill="rgb(${shade},${Math.round(shade * 0.7)},80)"/>`;
      }
    }
    return svgWrap(40 + n * cell, 40 + n * cell, body, 'Kernel similarity matrix');
  }

  eigenmodes(values: Array<{ re: number; im: number }>): string {
    const marks = values
      .map((value) => {
        const x = 200 + value.re * 60;
        const y = 110 - value.im * 60;
        return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3" fill="#5aa2ff"/>`;
      })
      .join('');
    return svgWrap(400, 220, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Evolution eigenvalues</text><circle cx="200" cy="110" r="60" fill="none" stroke="#4c5a68"/>${marks}`, 'Eigenmodes of market evolution');
  }

  probabilities(prediction: Prediction): string {
    const entries: Array<[string, number, string]> = [
      ['DOWN', prediction.probabilities.down, '#f07178'],
      ['NEUTRAL', prediction.probabilities.neutral, '#8b9aab'],
      ['UP', prediction.probabilities.up, '#7ddea0'],
    ];
    const bars = entries
      .map(([label, value, color], i) => {
        const width = Math.max(0, value) * 260;
        return `<text x="16" y="${48 + i * 36}" fill="#d7e0ea" font-size="11">${label}</text><rect x="80" y="${36 + i * 36}" width="${width.toFixed(1)}" height="16" fill="${color}"/>`;
      })
      .join('');
    return svgWrap(380, 160, `<text x="12" y="16" fill="#d7e0ea" font-size="11">Next-state probabilities${prediction.abstained ? ' · abstained' : ''}</text>${bars}`, 'Predicted probabilities');
  }

  uncertainty(prediction: Prediction): string {
    const width = Math.max(0, Math.min(1, prediction.uncertainty)) * 260;
    return svgWrap(
      380,
      90,
      `<text x="12" y="16" fill="#d7e0ea" font-size="11">Predictive uncertainty</text><rect x="20" y="40" width="${width.toFixed(1)}" height="16" fill="#f0b429"/><text x="20" y="76" fill="#d7e0ea" font-size="11">confidence ${prediction.confidence.toFixed(3)}</text>`,
      'Prediction uncertainty',
    );
  }

  projection(states: SequentialState[]): { svg: string; note: string } {
    const rows = states.filter((state) => state.valid).map((state) => state.vector);
    const note = 'PCA projection of sequential states. This is an illustrative projection, not an experimentally confirmed cluster structure.';
    if (rows.length < 3) return { svg: svgWrap(400, 220, '', 'State-space projection'), note };
    const dim = rows[0]!.length;
    const means = Array.from({ length: dim }, (_, j) => rows.reduce((sum, row) => sum + (row[j] ?? 0), 0) / rows.length);
    const cov = Array.from({ length: dim }, () => Array<number>(dim).fill(0));
    for (const row of rows) {
      for (let i = 0; i < dim; i++) {
        for (let j = 0; j < dim; j++) cov[i]![j]! += ((row[i] ?? 0) - means[i]!) * ((row[j] ?? 0) - means[j]!);
      }
    }
    const eigen = symmetricEigen(cov);
    const pc1 = eigen.vectors.map((row) => row[0] ?? 0);
    const pc2 = eigen.vectors.map((row) => row[1] ?? 0);
    const projected = rows.map((row) => {
      let x = 0;
      let y = 0;
      for (let j = 0; j < dim; j++) {
        const centered = (row[j] ?? 0) - means[j]!;
        x += centered * pc1[j]!;
        y += centered * pc2[j]!;
      }
      return { x, y };
    });
    const xb = bounds(projected.map((point) => point.x));
    const yb = bounds(projected.map((point) => point.y));
    const circles = projected
      .map((point) => {
        const x = scale(point.x, xb.min, xb.max, 30, 340);
        const y = 200 - scale(point.y, yb.min, yb.max, 20, 160);
        return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="2" fill="#5aa2ff"/>`;
      })
      .join('');
    return {
      note,
      svg: svgWrap(400, 220, `<text x="12" y="16" fill="#d7e0ea" font-size="11">PCA projection (illustrative)</text>${circles}`, 'High-dimensional projection'),
    };
  }
}
