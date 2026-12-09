# vulcanus-math

A CLI of numerical tools for coding agents, so they get exact answers instead of improvising them:
linear systems, matrix analysis, hypothesis tests, OLS regression, frequency spectra and linear /
mixed-integer programming. Python with `numpy` and `scipy` (HiGHS for optimization), imported only when a
tool runs, so `list` and `--help` stay fast. The [math-statistics skill](../../skills/math-statistics/SKILL.md)
tells agents when to use it.

| Tool | What it does |
|---|---|
| `solve_linear_system` | A·x = b, exact or least squares, with residual, rank and condition number |
| `analyze_matrix` | rank, determinant, trace, eigenvalues, singular values, definiteness; inverse to CSV |
| `statistical_test` | t-tests, Mann-Whitney, Wilcoxon, ANOVA, Kruskal-Wallis, chi-square, Pearson/Spearman, Shapiro-Wilk, with effect sizes |
| `linear_regression` | OLS coefficients, standard errors, p-values, 95% intervals, R², F test |
| `frequency_spectrum` | Hann-windowed FFT peaks (frequency, period, amplitude); spectrum to CSV |
| `optimize_linear_program` | LP / MIP from a JSON spec with HiGHS: optimum, values, slack, shadow prices |

```bash
cd apps/math
uv sync
uv run vulcanus-math list
uv run vulcanus-math statistical_test --help
uv run pytest
```

Inputs are CSV (header row) or JSON files relative to the working folder; matrices are plain numeric CSV
(an optional header row and row-label column are ignored). One JSON result goes to stdout; errors go to
stderr with exit code 1, invalid arguments exit with 2. The desktop runs it from `vulcanus-capability.json`
with `uv run --project apps/math vulcanus-math`, or `vulcanus-math` on PATH (`uv tool install ./apps/math`
with `--with ./packages/mcp-toolkit`).
