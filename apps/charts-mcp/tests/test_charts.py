"""Every chart tool is run the way the gateway runs it: validated arguments in, an HTML file and (on request) a PNG out."""

import numpy as np
import pandas as pd
import pytest
from matplotlib import pyplot as plt

from charts_mcp import main, output
from charts_mcp.main import TOOLS
from charts_mcp.tools.points import marker_sizes

BY_NAME = {tool.name: tool for tool in TOOLS}

# one minimal request per tool, against the dataset of the `data` fixture
REQUESTS = {
    "generate_scatter_plot": {"x": "price", "y": "units"},
    "generate_bubble_plot": {"x": "price", "y": "units", "size": "stock"},
    "generate_line_plot": {"x": "month", "y": "units", "color": "region"},
    "generate_bar_plot": {"x": "month", "y": "units"},
    "generate_pie_plot": {"names": "region", "values": "stock"},
    "generate_contour_plot": {"x": "price", "y": "units"},
    "generate_heatmap_plot": {"x": "month", "y": "region", "z": "units"},
    "generate_imshow_plot": {},
    "generate_ternary_plot": {"a": "price", "b": "units", "c": "stock"},
    "generate_log_plot": {"x": "price", "y": "stock"},
    "generate_error_bar_plot": {"x": "price", "y": "units", "error_y": "error"},
    "generate_box_plot": {"y": "units", "x": "region"},
    "generate_histogram_plot": {"x": "price"},
    "generate_distplot": {"x": "price"},
    "generate_2d_histogram_plot": {"x": "price", "y": "units"},
}


@pytest.fixture
def data(tmp_path):
    rng = np.random.default_rng(7)
    rows = 60
    frame = pd.DataFrame({
        "month": np.tile(["jan", "feb", "mar"], rows // 3),
        "region": np.repeat(["north", "south"], rows // 2),
        "price": rng.uniform(1, 50, rows),
        "units": rng.normal(20, 5, rows),
        "stock": rng.uniform(1, 9, rows),
        "error": rng.uniform(0.1, 1, rows),
        "shade": rng.uniform(0, 1, rows),
    })
    frame.to_csv(tmp_path / "data.csv", index=False)
    pd.DataFrame(rng.normal(size=(3, 4)), index=list("abc"), columns=list("wxyz")).to_csv(tmp_path / "matrix.csv")
    return tmp_path


@pytest.fixture
def figures(monkeypatch):
    """The matplotlib figures the tools drew, kept open so a test can look at what is in them."""
    drawn, close = [], plt.close
    monkeypatch.setattr(output.plt, "close", drawn.append)
    yield drawn
    for figure in drawn:
        close(figure)


def run(name: str, folder, dataset: str = "data.csv", **request):
    tool = BY_NAME[name]
    arguments = {"dataset": folder / dataset, "out": folder / "chart", "title": name, **request}
    return tool.run(tool.args_model.model_validate(arguments))


def test_every_tool_has_a_request():
    assert set(REQUESTS) == set(BY_NAME)


@pytest.mark.parametrize("name", REQUESTS)
@pytest.mark.parametrize("png", [False, True])
def test_tool_writes_its_files(name, png, data):
    result = run(name, data, "matrix.csv" if name == "generate_imshow_plot" else "data.csv", png=png, **REQUESTS[name])
    assert "plotly" in result.html_path.read_text(encoding="utf-8")
    if png:
        assert result.image_path.read_bytes().startswith(b"\x89PNG")
    else:
        assert result.image_path is None and not (data / "chart.png").exists()


@pytest.mark.parametrize("name", [name for name in REQUESTS if REQUESTS[name]])
def test_missing_column_names_the_ones_that_exist(name, data):
    request = dict(REQUESTS[name])
    request[next(iter(request))] = "nope"
    with pytest.raises(ValueError, match="Column 'nope' is not in the dataset. Available columns: month, region"):
        run(name, data, **request)


def test_horizontal_bars_are_named_after_their_categories(data, figures):
    run("generate_bar_plot", data, x="units", y="month", png=True)
    assert [tick.get_text() for tick in figures[0].axes[0].get_yticklabels()] == ["jan", "feb", "mar"]


def test_bars_on_a_numeric_axis_do_not_overlap(tmp_path, figures):
    pd.DataFrame({"dose": [0.1, 0.2, 0.3], "effect": [1, 2, 3]}).to_csv(tmp_path / "data.csv", index=False)
    run("generate_bar_plot", tmp_path, x="dose", y="effect", png=True)
    assert [bar.get_width() for bar in figures[0].axes[0].patches] == pytest.approx([0.08] * 3)


def test_trendline_over_a_color_scale_is_one_line(data, figures):
    run("generate_scatter_plot", data, x="price", y="units", color="shade", trendline="ols", png=True)
    assert len(figures[0].axes[0].lines) == 1


def test_stacked_bins_without_a_value_do_not_hide_the_bars_above(tmp_path, figures):
    # group "a" has no rows in the last bin, so its average there is missing; "b" must still be drawn from zero
    pd.DataFrame({"x": [1, 2, 9.5], "y": [5, 6, 8], "group": ["a", "a", "b"]}).to_csv(tmp_path / "data.csv", index=False)
    run("generate_histogram_plot", tmp_path, x="x", y="y", color="group", histfunc="avg", barmode="stack", nbins=4, png=True)
    bars = [bar for bar in figures[0].axes[0].patches if np.isfinite(bar.get_height())]
    assert sorted(bar.get_y() + bar.get_height() for bar in bars) == pytest.approx([5.5, 8])


def test_bubble_areas_are_proportional_to_the_values_like_plotly():
    areas = marker_sizes(pd.Series([100.0, 50.0, 0.0, -5.0]), size_max=20)
    assert areas == pytest.approx([400, 200, 0, 0])  # the largest is 20 wide; half the value, half the area


def test_imshow_keeps_the_first_row_on_top(data, figures):
    result = run("generate_imshow_plot", data, "matrix.csv", png=True)
    axes = figures[0].axes[0]
    low, high = axes.get_ylim()
    assert low > high  # row 0 ("a") is drawn at the top, as in the file
    assert [tick.get_text() for tick in axes.get_yticklabels()] == ["a", "b", "c"]
    assert '"autorange":"reversed"' in result.html_path.read_text(encoding="utf-8").replace(" ", "")


def test_tools_run_from_the_command_line(data, capsys):
    with pytest.raises(SystemExit) as stop:
        main.cli_main(["generate_bar_plot", "--dataset", str(data / "data.csv"), "--out", str(data / "cli"),
                   "--title", "Units", "--x", "month", "--y", "units", "--png"])
    assert stop.value.code == 0
    assert (data / "cli.html").exists() and (data / "cli.png").exists()
    assert '"image_path":"' in capsys.readouterr().out


def test_run_gives_a_script_the_plotting_libraries(data, monkeypatch):
    monkeypatch.setattr("sys.argv", [])  # `run` hands the script its own arguments
    script = data / "own.py"
    script.write_text("import sys, plotly.express as px\npx.bar(x=['a', 'b'], y=[1, 2]).write_html(sys.argv[1])\n", encoding="utf-8")
    assert main.run_script([str(script), str(data / "own.html")]) == 0
    assert "plotly" in (data / "own.html").read_text(encoding="utf-8")
