"""Every tool on a small synthetic dataset with a known signal, run as the CLI runs them."""

import random
import subprocess
import sys

import polars as pl
import pytest

from vulcanus_ml.main import main
from vulcanus_ml.tools import TOOLS

BY_NAME = {tool.name: tool for tool in TOOLS}


def call(name: str, **arguments):
    return BY_NAME[name].call(arguments)


@pytest.fixture
def data(tmp_path):
    """Churn depends on tenure and plan; spend is linear in usage. Some missing values and a text column."""
    rng = random.Random(1)
    rows = []
    for i in range(240):
        tenure = rng.randint(1, 60)
        plan = rng.choice(["basic", "pro", "team"])
        usage = rng.uniform(0, 100)
        churn = "yes" if (tenure < 20 and plan == "basic") or rng.random() < 0.05 else "no"
        rows.append({"id": i, "tenure": tenure if i % 17 else None, "plan": plan, "usage": usage,
                     "spend": 10 + 2.5 * usage + rng.gauss(0, 3), "churn": churn})
    path = tmp_path / "customers.csv"
    pl.DataFrame(rows).write_csv(path)
    return path


def test_profile(data):
    profile = call("profile_dataset", dataset=str(data), out=str(data.parent / "p.json"))
    assert profile.rows == 240 and profile.columns == 6 and profile.duplicate_rows == 0
    by_name = {c.name: c for c in profile.profile}
    assert by_name["tenure"].nulls == 15 and by_name["tenure"].min >= 1
    assert {t["value"] for t in by_name["plan"].top} == {"basic", "pro", "team"}
    assert (data.parent / "p.json").exists()


def test_query_with_join_and_output(data, tmp_path):
    plans = tmp_path / "plans.csv"
    plans.write_text("plan,price\nbasic,10\npro,30\nteam,50\n")
    result = call("query_dataset", tables=[f"c={data}", str(plans)], out=str(tmp_path / "q.parquet"),
                  sql="SELECT c.plan, COUNT(*) AS n, MAX(p.price) AS price FROM c JOIN plans p ON c.plan = p.plan GROUP BY c.plan ORDER BY c.plan")
    assert result.rows == 3 and result.columns == ["plan", "n", "price"]
    assert sum(row["n"] for row in result.preview) == 240
    assert pl.read_parquet(tmp_path / "q.parquet").height == 3
    with pytest.raises(Exception, match="SQL failed"):
        call("query_dataset", tables=[f"c={data}"], sql="SELECT nope FROM c")


def test_classification_train_predict_evaluate(data, tmp_path):
    model = tmp_path / "churn.joblib"
    trained = call("train_model", dataset=str(data), target="churn", features=["tenure", "plan", "usage"], model_out=str(model))
    assert trained.task == "classification" and trained.classes == ["no", "yes"]
    assert trained.cv_metrics["balanced_accuracy"] > trained.baseline["balanced_accuracy"] + 0.2
    assert trained.cv_metrics["roc_auc"] > 0.8
    assert {f["feature"] for f in trained.top_features[:3]} & {"tenure", "plan_basic"}
    predicted = call("predict", model=str(model), dataset=str(data), out=str(tmp_path / "pred.csv"))
    assert predicted.rows == 240 and predicted.prediction_column == "predicted_churn"
    frame = pl.read_csv(tmp_path / "pred.csv")
    assert {"probability_no", "probability_yes"} <= set(frame.columns)
    scored = call("evaluate_predictions", dataset=str(tmp_path / "pred.csv"), truth="churn", predicted="predicted_churn", score="probability_yes")
    assert scored.metrics["accuracy"] > 0.85 and scored.metrics["roc_auc"] > 0.9
    assert scored.labels == ["no", "yes"] and sum(map(sum, scored.confusion_matrix)) == 240


@pytest.mark.parametrize("model", ["linear", "random_forest", "gradient_boosting"])
def test_regression_models(data, tmp_path, model):
    trained = call("train_model", dataset=str(data), target="spend", features=["usage", "plan"], model=model, folds=3, model_out=str(tmp_path / f"{model}.joblib"))
    assert trained.task == "regression"
    assert trained.cv_metrics["r2"] > 0.95 and trained.cv_metrics["rmse"] < trained.baseline["rmse"] / 3
    assert trained.top_features[0]["feature"] == "usage"


def test_errors_and_cli(data, capsys):
    with pytest.raises(Exception, match="no column 'nope'"):
        call("train_model", dataset=str(data), target="nope", model_out="/tmp/x.joblib")
    with pytest.raises(Exception, match="not a model saved by train_model"):
        bogus = data.parent / "bogus.joblib"
        import joblib

        joblib.dump({"x": 1}, bogus)
        call("predict", model=str(bogus), dataset=str(data), out=str(data.parent / "o.csv"))
    with pytest.raises(SystemExit) as code:
        main(["profile_dataset", "--dataset", str(data)])
    assert code.value.code == 0 and '"rows":240' in capsys.readouterr().out.replace(" ", "")
    with pytest.raises(SystemExit) as code:
        main(["train_model"])
    assert code.value.code == 2


def test_list_does_not_import_polars_or_sklearn():
    out = subprocess.run([sys.executable, "-c", "import sys; from vulcanus_ml.main import main\n"
                          "try: main(['list'])\nexcept SystemExit: pass\nprint('polars' in sys.modules, 'sklearn' in sys.modules, file=sys.stderr)"],
                         capture_output=True, text=True)
    assert out.stderr.strip().endswith("False False")
