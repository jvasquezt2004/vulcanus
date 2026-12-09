"""Known answers for every tool, run as the CLI runs them (validated arguments in, a result model out)."""

import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

from vulcanus_math.main import main
from vulcanus_math.tools import TOOLS

BY_NAME = {tool.name: tool for tool in TOOLS}
ROOT = Path(__file__).parent.parent


def call(name: str, **arguments):
    return BY_NAME[name].call(arguments)


def write(path: Path, text: str) -> str:
    path.write_text(text)
    return str(path)


def test_linear_systems_exact_and_least_squares(tmp_path):
    exact = call("solve_linear_system", matrix=write(tmp_path / "a.csv", "2,1\n1,3\n"), rhs=write(tmp_path / "b.csv", "3\n5\n"))
    assert exact.method == "exact"
    assert exact.solution == pytest.approx([0.8, 1.4])
    # Fit y = a + b·x through (0,1), (1,3), (2,5), (3,7.2): overdetermined.
    fit = call("solve_linear_system", matrix=write(tmp_path / "x.csv", "1,0\n1,1\n1,2\n1,3\n"), rhs=write(tmp_path / "y.csv", "1\n3\n5\n7.2\n"))
    assert fit.method == "least_squares"
    assert fit.solution == pytest.approx([0.96, 2.06])
    assert fit.residual_norm > 0


def test_matrix_analysis_with_headers_labels_and_inverse(tmp_path):
    matrix = write(tmp_path / "m.csv", "row,a,b\nr1,4,1\nr2,1,3\n")
    result = call("analyze_matrix", matrix=matrix, inverse_out=str(tmp_path / "inv.csv"))
    assert result.shape == [2, 2]
    assert result.determinant == pytest.approx(11)
    assert result.symmetric and result.positive_definite
    inverse = [[float(v) for v in line.split(",")] for line in (tmp_path / "inv.csv").read_text().splitlines()[1:]]
    assert [v for row in inverse for v in row] == pytest.approx([3 / 11, -1 / 11, -1 / 11, 4 / 11])
    singular = call("analyze_matrix", matrix=write(tmp_path / "s.csv", "1,2\n2,4\n"))
    assert singular.rank == 1 and not singular.positive_definite


def test_statistical_tests(tmp_path):
    data = write(tmp_path / "d.csv", "score,group,before,after,smoker,sick\n"
                 + "\n".join(f"{s},{g},{b},{a},{sm},{si}" for s, g, b, a, sm, si in [
                     (5.1, "a", 10, 12, "y", "y"), (4.9, "a", 11, 13, "y", "y"), (5.3, "a", 9, 12, "y", "n"), (5.0, "a", 12, 15, "n", "n"),
                     (6.2, "b", 10, 11, "n", "n"), (6.0, "b", 13, 15, "n", "n"), (6.4, "b", 11, 14, "y", "y"), (6.1, "b", 10, 12, "n", "n"),
                 ]))
    welch = call("statistical_test", dataset=data, test="t_test_two_sample", column="score", group_column="group")
    assert welch.significant and welch.groups == ["a", "b"] and welch.n == [4, 4]
    assert welch.effect_size < -3  # a is far below b
    paired = call("statistical_test", dataset=data, test="t_test_paired", column="before", column_b="after")
    assert paired.significant and paired.n == [8]
    one = call("statistical_test", dataset=data, test="t_test_one_sample", column="score", mu=5.6)
    assert not one.significant and "Do not reject" in one.conclusion
    anova = call("statistical_test", dataset=data, test="anova", column="score", group_column="group")
    assert 0 < anova.effect_size <= 1
    corr = call("statistical_test", dataset=data, test="pearson", column="before", column_b="after")
    assert corr.effect_size == pytest.approx(0.8, abs=0.15)
    chi = call("statistical_test", dataset=data, test="chi_square", column="smoker", column_b="sick")
    assert chi.n == [8] and 0 <= chi.effect_size <= 1
    assert call("statistical_test", dataset=data, test="shapiro", column="score").p_value is not None
    with pytest.raises(Exception, match="column_b or group_column"):
        call("statistical_test", dataset=data, test="mann_whitney", column="score")


def test_regression_recovers_known_coefficients(tmp_path):
    rows = [(x1, x2, 2 + 3 * x1 - 1.5 * x2 + e) for (x1, x2), e in zip([(i, (i * 7) % 5) for i in range(20)], [0.1, -0.1] * 10)]
    data = write(tmp_path / "r.csv", "x1,x2,y\n" + "\n".join(f"{a},{b},{c}" for a, b, c in rows))
    fit = call("linear_regression", dataset=data, target="y")
    estimates = {c.name: c.estimate for c in fit.coefficients}
    assert estimates == pytest.approx({"intercept": 2, "x1": 3, "x2": -1.5}, abs=0.1)
    assert fit.r_squared > 0.999 and fit.n == 20
    assert all(c.p_value < 1e-6 for c in fit.coefficients if c.name != "intercept")


def test_spectrum_finds_the_frequencies(tmp_path):
    rate = 100
    samples = [math.sin(2 * math.pi * 5 * t / rate) + 0.5 * math.sin(2 * math.pi * 12 * t / rate) for t in range(400)]
    data = write(tmp_path / "s.csv", "v\n" + "\n".join(str(v) for v in samples))
    result = call("frequency_spectrum", dataset=data, column="v", sample_rate=rate, peaks=2, spectrum_out=str(tmp_path / "spec.csv"))
    assert [p.frequency for p in result.peaks] == pytest.approx([5, 12], abs=result.resolution)
    assert result.peaks[0].period == pytest.approx(0.2, abs=0.01)
    assert (tmp_path / "spec.csv").exists()


def test_linear_and_integer_programs(tmp_path):
    lp = write(tmp_path / "lp.json", json.dumps({"sense": "max", "objective": {"x": 3, "y": 2}, "constraints": [
        {"name": "wood", "coefficients": {"x": 1, "y": 1}, "max": 4}, {"name": "labor", "coefficients": {"x": 1, "y": 3}, "max": 6}]}))
    result = call("optimize_linear_program", problem=lp)
    assert result.optimal and result.objective == pytest.approx(12)
    assert result.constraints[0]["shadow_price"] == pytest.approx(3) and result.constraints[1]["shadow_price"] == 0
    mip = write(tmp_path / "mip.json", json.dumps({"sense": "max", "objective": {"x": 5, "y": 4}, "constraints": [
        {"coefficients": {"x": 6, "y": 4}, "max": 24}, {"coefficients": {"x": 1, "y": 2}, "max": 6}], "integer": ["x", "y"]}))
    assert call("optimize_linear_program", problem=mip).objective == pytest.approx(20)
    infeasible = write(tmp_path / "bad.json", json.dumps({"objective": {"x": 1}, "constraints": [{"coefficients": {"x": 1}, "min": 5, "max": 2}]}))
    assert not call("optimize_linear_program", problem=infeasible).optimal


def test_cli_contract(tmp_path, capsys):
    with pytest.raises(SystemExit) as code:
        main(["list"])
    assert code.value.code == 0 and "optimize_linear_program" in capsys.readouterr().out
    with pytest.raises(SystemExit) as code:
        main(["solve_linear_system"])
    assert code.value.code == 2
    with pytest.raises(SystemExit) as code:
        main(["solve_linear_system", "--matrix", "/nonexistent.csv", "--rhs", "/nonexistent.csv"])
    assert code.value.code == 1


def test_list_does_not_import_scipy():
    out = subprocess.run([sys.executable, "-c", "import sys; from vulcanus_math.main import main\n"
                          "try: main(['list'])\nexcept SystemExit: pass\nprint('scipy' in sys.modules, 'numpy' in sys.modules, file=sys.stderr)"],
                         capture_output=True, text=True)
    assert out.stderr.strip().endswith("False False")
