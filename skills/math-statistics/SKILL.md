---
name: math-statistics
description: Get exact numerical answers with the Vulcanus math CLI instead of improvising them. Use for solving linear systems, matrix properties (rank, determinant, eigenvalues, inverse), hypothesis tests (t-tests, Mann-Whitney, ANOVA, chi-square, correlation, normality), OLS regression with p-values, dominant frequencies or seasonality of a signal, and linear or integer optimization (production planning, allocation, blending, knapsack).
---

# Math and statistics

Use the `math` CLI through the shell. In Vulcanus, use the exact invocation prefix for `math` from the app's CLI capability note (often `uv run --project .../apps/math vulcanus-math`). Start with `math list`, then `math <tool> --help` for the arguments and their defaults.

Save the data to a file in the working folder first (CSV with a header row, or JSON). Each command prints one JSON result on stdout; errors go to stderr. Exit codes: 0 success, 1 failed (bad data), 2 invalid arguments.

| Question | Tool |
|---|---|
| Solve A·x = b; best fit of an over-determined system | `solve_linear_system --matrix A.csv --rhs b.csv` |
| Rank, determinant, eigenvalues, definiteness, inverse | `analyze_matrix --matrix M.csv [--inverse-out inv.csv]` |
| Is the difference / association significant? | `statistical_test --dataset d.csv --test <test> --column x [--column-b y \| --group-column g]` |
| Effect of predictors on an outcome, with p-values | `linear_regression --dataset d.csv --target y [--features a b]` |
| Dominant cycles, seasonality, vibration frequencies | `frequency_spectrum --dataset d.csv --column v --sample-rate 100` |
| Best plan under linear constraints, integer decisions | `optimize_linear_program --problem problem.json` |

Choosing a test: `t_test_two_sample` (Welch) for two groups of roughly normal values, `mann_whitney` when skewed or ordinal; `t_test_paired`/`wilcoxon` for before/after on the same units; `anova`/`kruskal` for three or more groups; `chi_square` for two categorical columns; `pearson` (linear) or `spearman` (monotonic) for correlation; `shapiro` to check normality. Long-format data (a value column and a group column) uses `--group-column`.

The optimization problem is a JSON file:

```json
{"sense": "max", "objective": {"chairs": 30, "tables": 50},
 "constraints": [{"name": "wood", "coefficients": {"chairs": 2, "tables": 5}, "max": 100},
                 {"name": "hours", "coefficients": {"chairs": 1, "tables": 2}, "max": 40}],
 "integer": ["chairs", "tables"]}
```

Constraints take `max`, `min` or `equal`; variables are non-negative unless `bounds` says otherwise (`"bounds": {"x": [-10, null]}`). Shadow prices (pure LPs) tell what one more unit of a constraint is worth.

Report results with their meaning: the p-value together with the effect size and sample sizes, coefficients with their intervals, the condition number when a solution may be unstable, and whether an optimization was optimal, infeasible or unbounded. Do not claim causation from a regression or correlation. If the CLI is unavailable or disabled, say so before computing by hand.
