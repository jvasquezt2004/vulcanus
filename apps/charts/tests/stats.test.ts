/** The statistics behind trendlines, KDE curves and boxes, pinned to the libraries the Python charts used
 * (numpy.polyfit, statsmodels lowess, scipy gaussian_kde): values computed with those libraries. */
import { describe, expect, test } from "bun:test";
import { boxStats, gaussianKde, lowess, ols, quantile } from "../src/stats";

const X = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const Y = [2.1, 3.9, 6.2, 7.8, 10.1, 30, 14.2, 15.8, 18.1, 20.2, 21.9, 24.1];

describe("stats", () => {
  test("ols matches numpy.polyfit(deg=1)", () => {
    const { slope, intercept } = ols(X, Y);
    expect(slope).toBeCloseTo(1.93986014, 7);
    expect(intercept).toBeCloseTo(1.92424242, 7);
  });

  test("lowess matches statsmodels (frac 2/3, it 3), outlier down-weighted", () => {
    const expected = [2.040101, 4.029833, 6.023442, 8.029155, 10.043009, 12.029482, 14.047443, 16.064517, 18.048759, 20.048276, 22.054302, 24.058115];
    const fitted = lowess(X, Y);
    fitted.forEach(([x, y], i) => {
      expect(x).toBe(X[i]!);
      expect(y).toBeCloseTo(expected[i]!, 5);
    });
  });

  test("lowess sorts unsorted input by x", () => {
    const fitted = lowess([...X].reverse(), [...Y].reverse());
    expect(fitted.map(([x]) => x)).toEqual(X);
  });

  test("gaussian kde matches scipy (Scott's rule)", () => {
    const density = gaussianKde([1, 2, 2.5, 4, 7], [0, 2, 3, 5]);
    [0.081772, 0.155945, 0.150674, 0.091556].forEach((v, i) => expect(density[i]!).toBeCloseTo(v, 5));
  });

  test("quantiles interpolate linearly, like numpy", () => {
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75, 10);
    expect(quantile([1, 2, 3, 4], 0.5)).toBeCloseTo(2.5, 10);
  });

  test("box stats: whiskers stop at the last value inside 1.5 IQR", () => {
    const s = boxStats([10, 11, 12, 11, 10, 12, 11, 40]);
    expect(s.median).toBe(11);
    expect(s.high).toBe(12);
    expect(s.low).toBe(10);
    expect(s.isOutlier(40)).toBe(true);
    expect(s.isOutlier(12)).toBe(false);
    expect(s.mean).toBeCloseTo(14.625, 10);
    expect(s.notchHigh - s.median).toBeCloseTo((1.57 * (s.q3 - s.q1)) / Math.sqrt(8), 10);
  });
});
