/** Statistics the charts draw: least-squares and LOWESS trendlines, a Gaussian KDE, box-plot summaries.
 *
 * Each follows the library the Python charts used, so the same data gives the same curve: numpy's
 * polyfit (degree 1), statsmodels' lowess (frac 2/3, 3 robustifying iterations), scipy's gaussian_kde
 * (Scott's rule), and the box statistics of plotly/matplotlib (linear quantiles, 1.5 IQR whiskers,
 * notches at median ± 1.57 IQR / sqrt(n)).
 */

/** Slope and intercept of the least-squares line through (x, y). */
export function ols(x: number[], y: number[]): { slope: number; intercept: number } {
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i]! - mx) * (y[i]! - my);
    sxx += (x[i]! - mx) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return { slope, intercept: my - slope * mx };
}

const tricube = (u: number) => (u >= 1 ? 0 : (1 - u ** 3) ** 3);
const bisquare = (u: number) => (u >= 1 ? 0 : (1 - u ** 2) ** 2);

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** LOWESS as statsmodels computes it (delta 0): the smoothed y at every x, sorted by x. */
export function lowess(xIn: number[], yIn: number[], frac = 2 / 3, iterations = 3): Array<[number, number]> {
  const order = xIn.map((_, i) => i).sort((a, b) => xIn[a]! - xIn[b]!);
  const x = order.map((i) => xIn[i]!);
  const y = order.map((i) => yIn[i]!);
  const n = x.length;
  const k = Math.min(n, Math.max(2, Math.floor(frac * n + 1e-10)));
  let robust = new Array<number>(n).fill(1);
  let fitted = new Array<number>(n).fill(0);
  for (let pass = 0; pass <= iterations; pass++) {
    fitted = x.map((xi) => {
      // The k nearest neighbours of xi, as a window over the sorted x.
      let lo = 0;
      let hi = k - 1;
      while (hi < n - 1 && xi - x[lo]! > x[hi + 1]! - xi) {
        lo++;
        hi++;
      }
      const radius = Math.max(xi - x[lo]!, x[hi]! - xi);
      let sw = 0, swx = 0, swy = 0, swxx = 0, swxy = 0;
      for (let j = lo; j <= hi; j++) {
        const w = (radius > 0 ? tricube(Math.abs(x[j]! - xi) / radius) : 1) * robust[j]!;
        sw += w;
        swx += w * x[j]!;
        swy += w * y[j]!;
        swxx += w * x[j]! * x[j]!;
        swxy += w * x[j]! * y[j]!;
      }
      if (sw <= 0) return y[x.indexOf(xi)]!;
      const mx = swx / sw;
      const my = swy / sw;
      const varx = swxx / sw - mx * mx;
      const slope = varx > 1e-12 * Math.max(1, mx * mx) ? (swxy / sw - mx * my) / varx : 0;
      return my + slope * (xi - mx);
    });
    if (pass === iterations) break;
    const residuals = y.map((yi, i) => yi - fitted[i]!);
    const scale = 6 * median(residuals.map(Math.abs));
    if (scale === 0) break;
    robust = residuals.map((r) => bisquare(Math.abs(r) / scale));
  }
  return x.map((xi, i) => [xi, fitted[i]!]);
}

/** scipy.stats.gaussian_kde with Scott's rule: the density at each point of `grid`. */
export function gaussianKde(values: number[], grid: number[]): number[] {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const bandwidth = Math.sqrt(variance) * n ** (-1 / 5);
  const norm = 1 / (n * bandwidth * Math.sqrt(2 * Math.PI));
  return grid.map((g) => {
    let sum = 0;
    for (const v of values) sum += Math.exp(-0.5 * ((g - v) / bandwidth) ** 2);
    return sum * norm;
  });
}

/** Linear-interpolation quantile of sorted values (numpy's default). */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo]! : sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export interface BoxStats {
  q1: number;
  median: number;
  q3: number;
  /** The furthest values within 1.5 IQR of the box. */
  low: number;
  high: number;
  mean: number;
  /** The median's approximate 95% confidence interval, drawn as the notch. */
  notchLow: number;
  notchHigh: number;
  n: number;
  isOutlier(value: number): boolean;
}

export function boxStats(values: number[]): BoxStats {
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const med = quantile(sorted, 0.5);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  const lowerFence = q1 - 1.5 * iqr;
  const upperFence = q3 + 1.5 * iqr;
  const inside = sorted.filter((v) => v >= lowerFence && v <= upperFence);
  const half = (1.57 * iqr) / Math.sqrt(sorted.length);
  return {
    q1,
    median: med,
    q3,
    low: inside.length ? inside[0]! : q1,
    high: inside.length ? inside[inside.length - 1]! : q3,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    notchLow: med - half,
    notchHigh: med + half,
    n: sorted.length,
    isOutlier: (v) => v < lowerFence || v > upperFence,
  };
}
