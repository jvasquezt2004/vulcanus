"""The math tools. numpy and scipy are imported inside `run`, so `list` and `--help` stay fast."""

import json
import math
from pathlib import Path
from typing import Literal

from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from .data import InputError, numeric_column, read_matrix, read_table, write_csv


def _finite(value: float) -> float | None:
    return float(value) if math.isfinite(value) else None


# --- linear algebra ---------------------------------------------------------------------------


class LinearSystemArgs(BaseModel):
    matrix: str = Field(description="CSV of the coefficient matrix A, one row per equation (an optional header row and row-label column are ignored).")
    rhs: str = Field(description="CSV of the right-hand side b: one value per row (one column), or a row of values.")


class LinearSystemResult(BaseModel):
    solution: list[float] = Field(description="x such that A·x = b (least-squares x when A is not square or is singular).")
    method: Literal["exact", "least_squares"]
    residual_norm: float = Field(description="‖A·x − b‖; near zero means an exact solution.")
    rank: int
    condition_number: float | None = Field(description="Large values (≫1e12) mean the answer is numerically unreliable.")


class SolveLinearSystem(Tool[LinearSystemArgs, LinearSystemResult]):
    name = "solve_linear_system"
    description = "Solve A·x = b for x from CSV files, exactly for a square well-conditioned A and by least squares otherwise (over- or under-determined, singular). Reports residual, rank and condition number."

    def run(self, args: LinearSystemArgs) -> LinearSystemResult:
        import numpy as np

        a = np.array(read_matrix(args.matrix)[0])
        b = np.array(read_matrix(args.rhs)[0]).reshape(-1)
        if b.shape[0] != a.shape[0]:
            raise InputError(f"A has {a.shape[0]} rows but b has {b.shape[0]} values")
        rank = int(np.linalg.matrix_rank(a))
        condition = _finite(np.linalg.cond(a))
        if a.shape[0] == a.shape[1] and rank == a.shape[0]:
            x, method = np.linalg.solve(a, b), "exact"
        else:
            x, method = np.linalg.lstsq(a, b, rcond=None)[0], "least_squares"
        return LinearSystemResult(solution=x.tolist(), method=method, residual_norm=float(np.linalg.norm(a @ x - b)), rank=rank, condition_number=condition)


class MatrixArgs(BaseModel):
    matrix: str = Field(description="CSV of the matrix (an optional header row and row-label column are ignored).")
    inverse_out: str | None = Field(default=None, description="Also write the inverse (or pseudo-inverse when singular or non-square) to this CSV.")


class MatrixResult(BaseModel):
    shape: list[int]
    rank: int
    determinant: float | None = Field(description="Square matrices only.")
    trace: float | None
    condition_number: float | None
    eigenvalues: list[list[float]] | None = Field(description="Square matrices: [real, imaginary] pairs, largest magnitude first.")
    singular_values: list[float]
    symmetric: bool
    positive_definite: bool
    inverse_file: str | None = None


class AnalyzeMatrix(Tool[MatrixArgs, MatrixResult]):
    name = "analyze_matrix"
    description = "Analyze a matrix from CSV: rank, determinant, trace, condition number, eigenvalues, singular values, symmetry and positive definiteness; optionally write its inverse or pseudo-inverse."

    def run(self, args: MatrixArgs) -> MatrixResult:
        import numpy as np

        m = np.array(read_matrix(args.matrix)[0])
        square = m.shape[0] == m.shape[1]
        symmetric = bool(square and np.allclose(m, m.T))
        eigen = None
        positive = False
        if square:
            values = np.linalg.eigvals(m)
            values = values[np.argsort(-np.abs(values))]
            eigen = [[float(v.real), float(v.imag)] for v in values]
            if symmetric:
                try:
                    np.linalg.cholesky(m)
                    positive = True
                except np.linalg.LinAlgError:
                    positive = False
        rank = int(np.linalg.matrix_rank(m))
        inverse_file = None
        if args.inverse_out:
            inverse = np.linalg.inv(m) if square and rank == m.shape[0] else np.linalg.pinv(m)
            inverse_file = write_csv(args.inverse_out, [f"c{i}" for i in range(inverse.shape[1])], inverse.tolist())
        return MatrixResult(
            shape=list(m.shape), rank=rank,
            determinant=float(np.linalg.det(m)) if square else None,
            trace=float(np.trace(m)) if square else None,
            condition_number=_finite(np.linalg.cond(m)),
            eigenvalues=eigen, singular_values=np.linalg.svd(m, compute_uv=False).tolist(),
            symmetric=symmetric, positive_definite=positive, inverse_file=inverse_file,
        )


# --- statistics -------------------------------------------------------------------------------

TESTS = Literal[
    "t_test_one_sample", "t_test_two_sample", "t_test_paired", "mann_whitney", "wilcoxon",
    "anova", "kruskal", "chi_square", "pearson", "spearman", "shapiro",
]


class TestArgs(BaseModel):
    dataset: str = Field(description="CSV or JSON file with the observations.")
    test: TESTS = Field(description=(
        "t_test_one_sample (column vs mu), t_test_two_sample (Welch; column vs column_b, or column split by group_column), "
        "t_test_paired and wilcoxon (column vs column_b, paired rows), mann_whitney (two groups, non-parametric), "
        "anova and kruskal (column split by group_column into 2+ groups), chi_square (independence of two categorical columns: column, column_b), "
        "pearson and spearman (correlation of column and column_b), shapiro (normality of column)."))
    column: str = Field(description="The measured column.")
    column_b: str | None = Field(default=None, description="The second column (two-sample, paired, correlation, chi_square).")
    group_column: str | None = Field(default=None, description="A column whose values split `column` into groups (long format).")
    mu: float = Field(default=0.0, description="The hypothesized mean for t_test_one_sample.")
    alpha: float = Field(default=0.05, gt=0, lt=1, description="Significance level for the conclusion.")
    alternative: Literal["two-sided", "less", "greater"] = Field(default="two-sided", description="The alternative hypothesis, where the test supports it.")


class TestResult(BaseModel):
    test: str
    statistic: float | None
    p_value: float | None
    significant: bool = Field(description="p_value < alpha.")
    effect_size: float | None = Field(description="Cohen's d for t-tests, r for correlations, eta² for ANOVA, Cramér's V for chi-square.")
    n: list[int] = Field(description="Observations per sample or group.")
    groups: list[str] | None = None
    conclusion: str


def _groups(table: dict[str, list], args: TestArgs) -> tuple[list[str], list[list[float]]]:
    if args.group_column:
        if args.group_column not in table:
            raise InputError(f"{args.dataset} has no column {args.group_column!r}")
        numeric_column(table, args.column, args.dataset)
        groups: dict[str, list[float]] = {}
        for value, group in zip(table[args.column], table[args.group_column]):
            if value is not None and group is not None:
                groups.setdefault(str(group), []).append(float(value))
        return list(groups), list(groups.values())
    if not args.column_b:
        raise InputError(f"{args.test} needs column_b or group_column")
    return [args.column, args.column_b], [numeric_column(table, args.column, args.dataset), numeric_column(table, args.column_b, args.dataset)]


class StatisticalTest(Tool[TestArgs, TestResult]):
    name = "statistical_test"
    description = "Run a hypothesis test on CSV/JSON data: t-tests (one-sample, Welch two-sample, paired), Mann-Whitney, Wilcoxon, ANOVA, Kruskal-Wallis, chi-square independence, Pearson/Spearman correlation, Shapiro-Wilk normality. Returns the statistic, p-value, effect size and a plain conclusion."

    def run(self, args: TestArgs) -> TestResult:
        import numpy as np
        from scipy import stats

        table = read_table(args.dataset)
        names = None
        effect = None
        if args.test in ("t_test_one_sample", "shapiro"):
            x = np.array(numeric_column(table, args.column, args.dataset))
            n = [len(x)]
            if args.test == "shapiro":
                result = stats.shapiro(x)
            else:
                result = stats.ttest_1samp(x, args.mu, alternative=args.alternative)
                effect = float((x.mean() - args.mu) / x.std(ddof=1)) if len(x) > 1 else None
        elif args.test in ("t_test_paired", "wilcoxon", "pearson", "spearman"):
            if not args.column_b:
                raise InputError(f"{args.test} needs column_b")
            rows = [(a, b) for a, b in zip(table.get(args.column, []), table.get(args.column_b, [])) if a is not None and b is not None]
            numeric_column(table, args.column, args.dataset)
            numeric_column(table, args.column_b, args.dataset)
            x = np.array([float(a) for a, _ in rows])
            y = np.array([float(b) for _, b in rows])
            n = [len(rows)]
            if args.test == "t_test_paired":
                result = stats.ttest_rel(x, y, alternative=args.alternative)
                diff = x - y
                effect = float(diff.mean() / diff.std(ddof=1)) if len(diff) > 1 and diff.std(ddof=1) else None
            elif args.test == "wilcoxon":
                result = stats.wilcoxon(x, y, alternative=args.alternative)
            elif args.test == "pearson":
                result = stats.pearsonr(x, y, alternative=args.alternative)
                effect = float(result.statistic)
            else:
                result = stats.spearmanr(x, y, alternative=args.alternative)
                effect = float(result.statistic)
        elif args.test == "chi_square":
            if not args.column_b:
                raise InputError("chi_square needs column_b")
            pairs = [(str(a), str(b)) for a, b in zip(table.get(args.column, []), table.get(args.column_b, [])) if a is not None and b is not None]
            rows_ = sorted({a for a, _ in pairs})
            cols_ = sorted({b for _, b in pairs})
            counts = np.zeros((len(rows_), len(cols_)))
            for a, b in pairs:
                counts[rows_.index(a), cols_.index(b)] += 1
            result = stats.chi2_contingency(counts)
            n = [len(pairs)]
            k = min(counts.shape) - 1
            effect = float(math.sqrt(result.statistic / (len(pairs) * k))) if k > 0 and pairs else None
        else:
            names, samples = _groups(table, args)
            arrays = [np.array(s) for s in samples]
            n = [len(s) for s in samples]
            if args.test in ("t_test_two_sample", "mann_whitney"):
                if len(arrays) != 2:
                    raise InputError(f"{args.test} compares exactly two groups; got {len(arrays)}: {', '.join(names)}")
                if args.test == "mann_whitney":
                    result = stats.mannwhitneyu(arrays[0], arrays[1], alternative=args.alternative)
                else:
                    result = stats.ttest_ind(arrays[0], arrays[1], equal_var=False, alternative=args.alternative)
                    pooled = math.sqrt((arrays[0].var(ddof=1) + arrays[1].var(ddof=1)) / 2)
                    effect = float((arrays[0].mean() - arrays[1].mean()) / pooled) if pooled else None
            else:
                if len(arrays) < 2:
                    raise InputError(f"{args.test} needs at least two groups")
                result = stats.f_oneway(*arrays) if args.test == "anova" else stats.kruskal(*arrays)
                if args.test == "anova":
                    everything = np.concatenate(arrays)
                    between = sum(len(a) * (a.mean() - everything.mean()) ** 2 for a in arrays)
                    total = ((everything - everything.mean()) ** 2).sum()
                    effect = float(between / total) if total else None
        statistic = _finite(float(result.statistic))
        p = _finite(float(result.pvalue))
        significant = p is not None and p < args.alpha
        if args.test == "shapiro":
            conclusion = f"{'Not normal' if significant else 'No evidence against normality'} (p={p:.4g}, alpha={args.alpha})."
        elif args.test in ("pearson", "spearman"):
            conclusion = f"{'Significant' if significant else 'No significant'} correlation r={effect:.3f} (p={p:.4g})." if effect is not None and p is not None else "Correlation undefined (constant input)."
        else:
            conclusion = f"{'Reject' if significant else 'Do not reject'} the null hypothesis at alpha={args.alpha} (p={p:.4g})." if p is not None else "The test is undefined for this data."
        return TestResult(test=args.test, statistic=statistic, p_value=p, significant=significant, effect_size=effect, n=n, groups=names, conclusion=conclusion)


class RegressionArgs(BaseModel):
    dataset: str = Field(description="CSV or JSON file with the observations.")
    target: str = Field(description="The column to predict (y).")
    features: list[str] | None = Field(default=None, description="Predictor columns; default: every other numeric column.")
    intercept: bool = Field(default=True, description="Fit an intercept term.")


class Coefficient(BaseModel):
    name: str
    estimate: float
    std_error: float | None
    t: float | None
    p_value: float | None
    ci_low: float | None
    ci_high: float | None


class RegressionResult(BaseModel):
    n: int
    coefficients: list[Coefficient]
    r_squared: float
    adjusted_r_squared: float | None
    f_statistic: float | None
    f_p_value: float | None
    residual_std_error: float | None


class LinearRegression(Tool[RegressionArgs, RegressionResult]):
    name = "linear_regression"
    description = "Ordinary least squares regression of a target column on predictor columns from CSV/JSON: coefficients with standard errors, t, p-values and 95% intervals, R², adjusted R² and the F test. Rows with missing values are dropped."

    def run(self, args: RegressionArgs) -> RegressionResult:
        import numpy as np
        from scipy import stats

        table = read_table(args.dataset)
        numeric_column(table, args.target, args.dataset)
        features = args.features or [
            name for name, values in table.items()
            if name != args.target and values and all(v is None or isinstance(v, float) for v in values)
        ]
        if not features:
            raise InputError("No numeric predictor columns")
        for name in features:
            numeric_column(table, name, args.dataset)
        rows = [i for i in range(len(table[args.target])) if all(table[c][i] is not None for c in [args.target, *features])]
        y = np.array([table[args.target][i] for i in rows], dtype=float)
        x = np.array([[table[c][i] for c in features] for i in rows], dtype=float)
        names = list(features)
        if args.intercept:
            x = np.column_stack([np.ones(len(rows)), x])
            names = ["intercept", *names]
        n, k = x.shape
        if n <= k:
            raise InputError(f"{n} complete rows are too few for {k} coefficients")
        beta, *_ = np.linalg.lstsq(x, y, rcond=None)
        residuals = y - x @ beta
        dof = n - k
        sigma2 = float(residuals @ residuals / dof)
        try:
            covariance = sigma2 * np.linalg.inv(x.T @ x)
            se = np.sqrt(np.diag(covariance))
        except np.linalg.LinAlgError:
            se = np.full(k, np.nan)
        t = beta / se
        p = 2 * stats.t.sf(np.abs(t), dof)
        q = stats.t.ppf(0.975, dof)
        total = float(((y - y.mean()) ** 2).sum()) if args.intercept else float((y**2).sum())
        r2 = 1 - float(residuals @ residuals) / total if total else 0.0
        predictors = k - 1 if args.intercept else k
        adjusted = 1 - (1 - r2) * (n - 1) / dof if args.intercept else None
        f = (r2 / predictors) / ((1 - r2) / dof) if predictors and r2 < 1 else None
        return RegressionResult(
            n=n,
            coefficients=[
                Coefficient(name=name, estimate=float(b), std_error=_finite(s), t=_finite(tt), p_value=_finite(pp),
                            ci_low=_finite(b - q * s), ci_high=_finite(b + q * s))
                for name, b, s, tt, pp in zip(names, beta, se, t, p)
            ],
            r_squared=r2, adjusted_r_squared=adjusted,
            f_statistic=_finite(f) if f is not None else None,
            f_p_value=_finite(float(stats.f.sf(f, predictors, dof))) if f is not None else None,
            residual_std_error=_finite(math.sqrt(sigma2)),
        )


# --- signals ----------------------------------------------------------------------------------


class SpectrumArgs(BaseModel):
    dataset: str = Field(description="CSV or JSON file with the signal.")
    column: str = Field(description="The column holding evenly spaced samples.")
    sample_rate: float = Field(default=1.0, gt=0, description="Samples per unit of time (Hz for samples per second).")
    peaks: int = Field(default=5, ge=1, le=100, description="How many strongest frequencies to report.")
    detrend: bool = Field(default=True, description="Remove the mean and linear trend first.")
    spectrum_out: str | None = Field(default=None, description="Also write frequency,amplitude rows to this CSV.")


class Peak(BaseModel):
    frequency: float
    period: float | None
    amplitude: float


class SpectrumResult(BaseModel):
    n: int
    resolution: float = Field(description="Frequency step between bins.")
    peaks: list[Peak]
    spectrum_file: str | None = None


class FrequencySpectrum(Tool[SpectrumArgs, SpectrumResult]):
    name = "frequency_spectrum"
    description = "Find the dominant frequencies (and periods) of an evenly sampled signal with a Hann-windowed FFT: seasonality, cycles, vibration. Optionally write the full amplitude spectrum to CSV."

    def run(self, args: SpectrumArgs) -> SpectrumResult:
        import numpy as np
        from scipy import signal

        x = np.array(numeric_column(read_table(args.dataset), args.column, args.dataset))
        if len(x) < 4:
            raise InputError("A spectrum needs at least 4 samples")
        if args.detrend:
            x = signal.detrend(x)
        window = np.hanning(len(x))
        amplitude = np.abs(np.fft.rfft(x * window)) * 2 / window.sum()
        frequency = np.fft.rfftfreq(len(x), d=1 / args.sample_rate)
        found, _ = signal.find_peaks(amplitude[1:])
        found = found + 1
        if not len(found):
            found = np.array([int(np.argmax(amplitude[1:])) + 1])
        top = found[np.argsort(-amplitude[found])][: args.peaks]
        spectrum_file = write_csv(args.spectrum_out, ["frequency", "amplitude"], np.column_stack([frequency, amplitude]).tolist()) if args.spectrum_out else None
        return SpectrumResult(
            n=len(x), resolution=float(frequency[1]),
            peaks=[Peak(frequency=float(frequency[i]), period=float(1 / frequency[i]) if frequency[i] else None, amplitude=float(amplitude[i])) for i in top],
            spectrum_file=spectrum_file,
        )


# --- optimization -----------------------------------------------------------------------------


class ProgramArgs(BaseModel):
    problem: str = Field(description=(
        'JSON file: {"sense": "max"|"min", "objective": {"x": 3, "y": 2}, '
        '"constraints": [{"name": "wood", "coefficients": {"x": 1, "y": 2}, "max": 14}, {"coefficients": {"x": 1}, "min": 1}, {"coefficients": {"x": 1, "y": -1}, "equal": 0}], '
        '"bounds": {"x": [0, null]}, "integer": ["x"]}. Variables default to bounds [0, unbounded].'))


class ProgramResult(BaseModel):
    status: str
    optimal: bool
    objective: float | None
    values: dict[str, float]
    constraints: list[dict] = Field(description="Each constraint's left-hand value, slack and (pure LPs) shadow price.")


class OptimizeLinearProgram(Tool[ProgramArgs, ProgramResult]):
    name = "optimize_linear_program"
    description = "Solve a linear or mixed-integer program (production planning, diets, blending, allocation, knapsack) with the HiGHS solver: maximize or minimize a linear objective under linear constraints, with integer variables if needed. Reports the optimum, each variable's value and constraint slack and shadow prices."

    def run(self, args: ProgramArgs) -> ProgramResult:
        import numpy as np
        from scipy.optimize import Bounds, LinearConstraint, linprog, milp

        try:
            spec = json.loads(Path(args.problem).expanduser().read_text(encoding="utf-8"))
        except FileNotFoundError as error:
            raise InputError(f"No file at {Path(args.problem).resolve()}") from error
        objective: dict[str, float] = spec.get("objective") or {}
        constraints: list[dict] = spec.get("constraints") or []
        names = list(dict.fromkeys([*objective, *(v for c in constraints for v in c.get("coefficients", {})), *spec.get("bounds", {})]))
        if not names:
            raise InputError("The problem has no variables")
        maximize = spec.get("sense", "min") == "max"
        c = np.array([float(objective.get(v, 0)) for v in names]) * (-1 if maximize else 1)
        lower, upper, rows = [], [], []
        for constraint in constraints:
            row = [float(constraint.get("coefficients", {}).get(v, 0)) for v in names]
            low = constraint.get("min", -np.inf)
            high = constraint.get("max", np.inf)
            if "equal" in constraint:
                low = high = constraint["equal"]
            rows.append(row)
            lower.append(float(low))
            upper.append(float(high))
        bounds = spec.get("bounds", {})
        lb = [float(bounds.get(v, [0, None])[0]) if bounds.get(v, [0, None])[0] is not None else -np.inf for v in names]
        ub = [float(bounds.get(v, [0, None])[1]) if bounds.get(v, [0, None])[1] is not None else np.inf for v in names]
        integer = set(spec.get("integer", []))
        unknown = integer - set(names)
        if unknown:
            raise InputError(f"Integer variables not in the problem: {', '.join(sorted(unknown))}")
        a = np.array(rows) if rows else np.zeros((0, len(names)))
        duals = None
        if integer:
            result = milp(c, constraints=[LinearConstraint(a, lower, upper)] if rows else None,
                          integrality=np.array([1 if v in integer else 0 for v in names]), bounds=Bounds(lb, ub))
            x, status, success = result.x, result.message, result.success
        else:
            # linprog for the shadow prices: split ranges into <= rows and equalities.
            ub_rows, ub_values, eq_rows, eq_values, mapping = [], [], [], [], []
            for i, (row, low, high) in enumerate(zip(rows, lower, upper)):
                if low == high:
                    mapping.append(("eq", len(eq_rows), 1.0))
                    eq_rows.append(row)
                    eq_values.append(high)
                    continue
                if np.isfinite(high):
                    mapping.append(("ub", len(ub_rows), 1.0))
                    ub_rows.append(row)
                    ub_values.append(high)
                if np.isfinite(low):
                    mapping.append(("ub", len(ub_rows), -1.0))
                    ub_rows.append([-v for v in row])
                    ub_values.append(-low)
            result = linprog(c, A_ub=ub_rows or None, b_ub=ub_values or None, A_eq=eq_rows or None, b_eq=eq_values or None,
                             bounds=list(zip([None if not np.isfinite(v) else v for v in lb], [None if not np.isfinite(v) else v for v in ub])), method="highs")
            x, status, success = result.x, result.message, result.success
            if success:
                ineq = getattr(result, "ineqlin", None)
                eq = getattr(result, "eqlin", None)
                duals = []
                cursor = 0
                for i, (low, high) in enumerate(zip(lower, upper)):
                    value = 0.0
                    parts = 1 if low == high else int(np.isfinite(high)) + int(np.isfinite(low))
                    for kind, index, sign in mapping[cursor:cursor + parts]:
                        marginal = (eq.marginals if kind == "eq" else ineq.marginals)[index]
                        value += sign * float(marginal)
                    cursor += parts
                    duals.append((-value if maximize else value) + 0.0)  # no -0.0
        values = {v: float(round(x[i])) if v in integer else float(x[i]) for i, v in enumerate(names)} if success else {}
        report = []
        for i, constraint in enumerate(constraints):
            entry: dict = {"name": constraint.get("name", f"c{i + 1}")}
            if success:
                lhs = float(a[i] @ x)
                entry["value"] = lhs
                entry["slack"] = float(min(upper[i] - lhs, lhs - lower[i]))
                if duals is not None:
                    entry["shadow_price"] = duals[i]
            report.append(entry)
        value = float(objective_value) if success and (objective_value := sum(objective.get(v, 0) * values[v] for v in names)) is not None else None
        return ProgramResult(status=str(status), optimal=bool(success), objective=value, values=values, constraints=report)


TOOLS = [SolveLinearSystem(), AnalyzeMatrix(), StatisticalTest(), LinearRegression(), FrequencySpectrum(), OptimizeLinearProgram()]
