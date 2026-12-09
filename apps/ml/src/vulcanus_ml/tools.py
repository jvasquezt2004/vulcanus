"""The ML tools. polars and scikit-learn are imported inside `run`, so `list` and `--help` stay fast."""

import math
from pathlib import Path
from typing import Any, Literal

from mcp_toolkit import Tool
from pydantic import BaseModel, Field


class InputError(ValueError):
    """Bad input data: reported as the tool's failure (exit code 1)."""


def _path(file: str) -> Path:
    path = Path(file).expanduser().resolve()
    if not path.is_file():
        raise InputError(f"No file at {path}")
    return path


def read_frame(file: str):
    """A polars DataFrame from CSV, TSV, Parquet, JSON (array of objects) or JSONL/NDJSON."""
    import polars as pl

    path = _path(file)
    suffix = path.suffix.lower()
    if suffix in (".parquet", ".pq"):
        return pl.read_parquet(path)
    if suffix in (".jsonl", ".ndjson"):
        return pl.read_ndjson(path)
    if suffix == ".json":
        return pl.read_json(path)
    return pl.read_csv(path, separator="\t" if suffix == ".tsv" else ",", infer_schema_length=10000, try_parse_dates=True)


def write_frame(frame, file: str) -> str:
    path = Path(file).expanduser().resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    suffix = path.suffix.lower()
    if suffix in (".parquet", ".pq"):
        frame.write_parquet(path)
    elif suffix in (".jsonl", ".ndjson"):
        frame.write_ndjson(path)
    elif suffix == ".json":
        frame.write_json(path)
    else:
        frame.write_csv(path)
    return str(path)


def _clean(value: Any) -> Any:
    """JSON-safe scalars: NaN/inf become None, dates become ISO strings."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


def _rows(frame, limit: int) -> list[dict]:
    return [{k: _clean(v) for k, v in row.items()} for row in frame.head(limit).to_dicts()]


# --- data -------------------------------------------------------------------------------------


class ProfileArgs(BaseModel):
    dataset: str = Field(description="CSV, TSV, Parquet, JSON or JSONL file.")
    top_values: int = Field(default=5, ge=0, le=50, description="Most frequent values listed per text column.")
    out: str | None = Field(default=None, description="Also write the full profile as JSON to this path.")


class ColumnProfile(BaseModel):
    name: str
    dtype: str
    nulls: int
    null_fraction: float
    unique: int
    min: Any = None
    max: Any = None
    mean: float | None = None
    std: float | None = None
    median: float | None = None
    q25: float | None = None
    q75: float | None = None
    top: list[dict] | None = None


class ProfileResult(BaseModel):
    rows: int
    columns: int
    duplicate_rows: int
    memory_mb: float
    profile: list[ColumnProfile]
    sample: list[dict]
    profile_file: str | None = None


class ProfileDataset(Tool[ProfileArgs, ProfileResult]):
    name = "profile_dataset"
    description = "Profile a dataset before analysis: size, each column's type, missing values, distinct values, numeric summary (min, quartiles, mean, std, max) and the most frequent text values, duplicate rows and a sample. CSV, Parquet, JSON or JSONL."

    def run(self, args: ProfileArgs) -> ProfileResult:
        import polars as pl

        frame = read_frame(args.dataset)
        height = frame.height
        columns = []
        for name in frame.columns:
            series = frame[name]
            nulls = series.null_count()
            profile = ColumnProfile(name=name, dtype=str(series.dtype), nulls=nulls, null_fraction=nulls / height if height else 0.0,
                                    unique=series.n_unique())
            if series.dtype.is_numeric() and height > nulls:
                data = series.drop_nulls().cast(pl.Float64)
                profile.min, profile.max = _clean(data.min()), _clean(data.max())
                profile.mean, profile.std, profile.median = _clean(data.mean()), _clean(data.std()), _clean(data.median())
                profile.q25, profile.q75 = _clean(data.quantile(0.25)), _clean(data.quantile(0.75))
            elif series.dtype.is_temporal() and height > nulls:
                profile.min, profile.max = _clean(series.min()), _clean(series.max())
            elif args.top_values:
                counts = series.drop_nulls().value_counts(sort=True).head(args.top_values)
                profile.top = [{"value": _clean(row[name]), "count": row["count"]} for row in counts.to_dicts()]
            columns.append(profile)
        result = ProfileResult(rows=height, columns=frame.width, duplicate_rows=int(frame.is_duplicated().sum()) if height else 0,
                               memory_mb=round(frame.estimated_size("mb"), 3), profile=columns, sample=_rows(frame, 5))
        if args.out:
            path = Path(args.out).expanduser().resolve()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(result.model_dump_json(indent=2))
            result.profile_file = str(path)
        return result


class QueryArgs(BaseModel):
    sql: str = Field(description='A SQL query over the tables, e.g. "SELECT region, SUM(units) AS units FROM sales GROUP BY region ORDER BY units DESC".')
    tables: list[str] = Field(description="The files to query, as name=path (sales=data/sales.csv); a bare path is named after its file stem.")
    out: str | None = Field(default=None, description="Write the full result to this file (.csv, .parquet, .json, .jsonl).")
    preview: int = Field(default=20, ge=0, le=500, description="Rows of the result returned in the answer.")


class QueryResult(BaseModel):
    rows: int
    columns: list[str]
    preview: list[dict]
    result_file: str | None = None


class QueryDataset(Tool[QueryArgs, QueryResult]):
    name = "query_dataset"
    description = "Run SQL (polars SQL: SELECT, JOIN, GROUP BY, window functions) over CSV, Parquet or JSON files: filter, aggregate, join, reshape and save the result. Faster and safer than ad-hoc scripts for ETL."

    def run(self, args: QueryArgs) -> QueryResult:
        import polars as pl

        context = pl.SQLContext()
        for spec in args.tables:
            name, _, file = spec.partition("=") if "=" in spec else (Path(spec).stem, "", spec)
            if not name.isidentifier():
                raise InputError(f"Table name {name!r} must be an identifier; use name=path")
            context.register(name, read_frame(file).lazy())
        try:
            frame = context.execute(args.sql, eager=True)
        except Exception as error:
            raise InputError(f"SQL failed: {error}") from error
        return QueryResult(rows=frame.height, columns=frame.columns, preview=_rows(frame, args.preview),
                           result_file=write_frame(frame, args.out) if args.out else None)


# --- models -----------------------------------------------------------------------------------


class TrainArgs(BaseModel):
    dataset: str = Field(description="Training data: CSV, Parquet, JSON or JSONL with one row per example.")
    target: str = Field(description="The column to predict.")
    features: list[str] | None = Field(default=None, description="Input columns; default: every other column. Text columns are one-hot encoded, missing values imputed.")
    task: Literal["auto", "classification", "regression"] = Field(default="auto", description="auto: classification for text/boolean targets or numeric targets with few distinct values.")
    model: Literal["linear", "random_forest", "gradient_boosting"] = Field(default="gradient_boosting", description="linear (logistic/ridge), random_forest, or gradient_boosting (histogram GBM, like LightGBM).")
    folds: int = Field(default=5, ge=2, le=20, description="Cross-validation folds for the reported metrics.")
    model_out: str = Field(description="Where to save the trained model (.joblib), for predict.")
    onnx_out: str | None = Field(default=None, description="Also export the model to ONNX (needs the `onnx` extra).")
    seed: int = Field(default=0, description="Random seed.")


class TrainResult(BaseModel):
    task: str
    model: str
    rows: int
    features: list[str]
    classes: list[Any] | None
    cv_metrics: dict[str, float] = Field(description="Mean cross-validated metrics.")
    cv_std: dict[str, float]
    baseline: dict[str, float] = Field(description="The same metrics for always predicting the majority class / the mean.")
    top_features: list[dict] = Field(description="Most important encoded features (impurity importance or |coefficient|).")
    model_file: str
    onnx_file: str | None = None


def _split_columns(frame, features: list[str]):
    """Numeric (and boolean) feature columns, then the text ones (one-hot encoded)."""
    import polars as pl

    numeric = [c for c in features if frame[c].dtype.is_numeric() or frame[c].dtype == pl.Boolean]
    return numeric, [c for c in features if c not in numeric]


def _pipeline(task: str, model: str, numeric_idx: list[int], text_idx: list[int], seed: int):
    from sklearn.compose import ColumnTransformer
    from sklearn.impute import SimpleImputer
    from sklearn.pipeline import Pipeline, make_pipeline
    from sklearn.preprocessing import OneHotEncoder, StandardScaler

    numeric_steps = [SimpleImputer(strategy="median")] + ([StandardScaler()] if model == "linear" else [])
    prep = ColumnTransformer([
        ("num", make_pipeline(*numeric_steps), numeric_idx),
        ("cat", make_pipeline(SimpleImputer(strategy="most_frequent"), OneHotEncoder(handle_unknown="ignore", max_categories=50, sparse_output=False)), text_idx),
    ], sparse_threshold=0)
    if task == "classification":
        from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
        from sklearn.linear_model import LogisticRegression

        estimator = {"linear": LogisticRegression(max_iter=2000), "random_forest": RandomForestClassifier(n_estimators=300, random_state=seed, n_jobs=-1),
                     "gradient_boosting": HistGradientBoostingClassifier(random_state=seed)}[model]
    else:
        from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
        from sklearn.linear_model import Ridge

        estimator = {"linear": Ridge(), "random_forest": RandomForestRegressor(n_estimators=300, random_state=seed, n_jobs=-1),
                     "gradient_boosting": HistGradientBoostingRegressor(random_state=seed)}[model]
    return Pipeline([("prep", prep), ("model", estimator)])


def _features_matrix(frame, features: list[str]):
    import numpy as np

    return np.array([frame[c].to_list() for c in features], dtype=object).T if features else np.empty((frame.height, 0))


class TrainModel(Tool[TrainArgs, TrainResult]):
    name = "train_model"
    description = "Train and cross-validate a tabular model (classification or regression) from a dataset: linear, random forest or gradient boosting, with missing values and text columns handled. Reports cross-validated metrics against a baseline and the top features, and saves the model for predict (optionally ONNX)."
    heavy = True

    def run(self, args: TrainArgs) -> TrainResult:
        import joblib
        import numpy as np
        import polars as pl
        from sklearn.model_selection import KFold, StratifiedKFold, cross_validate

        frame = read_frame(args.dataset)
        if args.target not in frame.columns:
            raise InputError(f"{args.dataset} has no column {args.target!r} (columns: {', '.join(frame.columns)})")
        frame = frame.filter(pl.col(args.target).is_not_null())
        features = args.features or [c for c in frame.columns if c != args.target]
        missing = [c for c in features if c not in frame.columns]
        if missing:
            raise InputError(f"Unknown feature columns: {', '.join(missing)}")
        target = frame[args.target]
        task = args.task
        if task == "auto":
            task = "regression" if target.dtype.is_numeric() and target.dtype != pl.Boolean and (target.dtype.is_float() or target.n_unique() > 20) else "classification"
        numeric, text = _split_columns(frame, features)
        ordered = numeric + text
        x = _features_matrix(frame, ordered)
        y = np.array(target.to_list())
        if task == "regression":
            y = y.astype(float)
        pipeline = _pipeline(task, args.model, list(range(len(numeric))), list(range(len(numeric), len(ordered))), args.seed)
        if task == "classification":
            counts = np.unique(y, return_counts=True)[1]
            folds = int(min(args.folds, counts.min()))
            if folds < 2:
                raise InputError("Every class needs at least 2 examples for cross-validation")
            splitter = StratifiedKFold(n_splits=folds, shuffle=True, random_state=args.seed)
            binary = len(counts) == 2
            scoring = {"accuracy": "accuracy", "f1": "f1_macro", "balanced_accuracy": "balanced_accuracy", **({"roc_auc": "roc_auc"} if binary else {})}
        else:
            folds = min(args.folds, len(y))
            splitter = KFold(n_splits=folds, shuffle=True, random_state=args.seed)
            scoring = {"r2": "r2", "rmse": "neg_root_mean_squared_error", "mae": "neg_mean_absolute_error"}
        scores = cross_validate(pipeline, x, y, cv=splitter, scoring=scoring)
        mean = {k: abs(float(scores[f"test_{k}"].mean())) if k in ("rmse", "mae") else float(scores[f"test_{k}"].mean()) for k in scoring}
        std = {k: float(scores[f"test_{k}"].std()) for k in scoring}
        if task == "classification":
            values, counts = np.unique(y, return_counts=True)
            baseline = {"accuracy": float(counts.max() / counts.sum()), "balanced_accuracy": 1 / len(values)}
        else:
            baseline = {"r2": 0.0, "rmse": float(np.sqrt(((y - y.mean()) ** 2).mean())), "mae": float(np.abs(y - y.mean()).mean())}
        pipeline.fit(x, y)
        names = list(pipeline.named_steps["prep"].get_feature_names_out(ordered)) if ordered else []
        names = [n.split("__", 1)[-1] for n in names]
        estimator = pipeline.named_steps["model"]
        weights = None
        if hasattr(estimator, "feature_importances_"):
            weights = np.asarray(estimator.feature_importances_)
        elif hasattr(estimator, "coef_"):
            weights = np.abs(np.asarray(estimator.coef_)).reshape(-1, len(names)).mean(axis=0)
        else:
            from sklearn.inspection import permutation_importance

            transformed = pipeline.named_steps["prep"].transform(x)
            weights = permutation_importance(estimator, transformed, y, n_repeats=3, random_state=args.seed).importances_mean
        top = sorted(({"feature": n, "importance": float(w)} for n, w in zip(names, weights)), key=lambda f: -f["importance"])[:15]
        classes = [_clean(c.item() if hasattr(c, "item") else c) for c in estimator.classes_] if task == "classification" else None
        model_path = Path(args.model_out).expanduser().resolve()
        model_path.parent.mkdir(parents=True, exist_ok=True)
        joblib.dump({"pipeline": pipeline, "features": ordered, "task": task, "target": args.target, "classes": classes, "format": "vulcanus-ml/1"}, model_path)
        onnx_file = None
        if args.onnx_out:
            try:
                from skl2onnx import to_onnx
            except ImportError as error:
                raise InputError("ONNX export needs the onnx extra: uv sync --project apps/ml --extra onnx") from error
            if text:
                raise InputError("ONNX export supports numeric features only; drop or encode the text columns first")
            onnx_path = Path(args.onnx_out).expanduser().resolve()
            onnx_path.write_bytes(to_onnx(pipeline, x[:1].astype(np.float32)).SerializeToString())
            onnx_file = str(onnx_path)
        return TrainResult(task=task, model=args.model, rows=len(y), features=ordered, classes=classes, cv_metrics=mean, cv_std=std,
                           baseline=baseline, top_features=top, model_file=str(model_path), onnx_file=onnx_file)


class PredictArgs(BaseModel):
    model: str = Field(description="A model saved by train_model (.joblib).")
    dataset: str = Field(description="Rows to predict: the same feature columns as in training (the target may be absent).")
    out: str = Field(description="Where to write the rows with their predictions (.csv, .parquet, .json, .jsonl).")
    probabilities: bool = Field(default=True, description="Classification: also add one probability column per class.")


class PredictResult(BaseModel):
    rows: int
    prediction_column: str
    result_file: str
    preview: list[dict]


class Predict(Tool[PredictArgs, PredictResult]):
    name = "predict"
    description = "Predict with a model saved by train_model: adds a prediction column (and class probabilities) to every row of a dataset and saves the result."

    def run(self, args: PredictArgs) -> PredictResult:
        import joblib
        import polars as pl

        bundle = joblib.load(_path(args.model))
        if not isinstance(bundle, dict) or bundle.get("format") != "vulcanus-ml/1":
            raise InputError(f"{args.model} is not a model saved by train_model")
        frame = read_frame(args.dataset)
        missing = [c for c in bundle["features"] if c not in frame.columns]
        if missing:
            raise InputError(f"{args.dataset} lacks the model's features: {', '.join(missing)}")
        x = _features_matrix(frame, bundle["features"])
        pipeline = bundle["pipeline"]
        column = f"predicted_{bundle['target']}"
        result = frame.with_columns(pl.Series(column, [_clean(v.item() if hasattr(v, "item") else v) for v in pipeline.predict(x)]))
        if bundle["task"] == "classification" and args.probabilities and hasattr(pipeline, "predict_proba"):
            probabilities = pipeline.predict_proba(x)
            result = result.with_columns([pl.Series(f"probability_{c}", probabilities[:, i]) for i, c in enumerate(bundle["classes"])])
        return PredictResult(rows=result.height, prediction_column=column, result_file=write_frame(result, args.out), preview=_rows(result, 5))


class EvaluateArgs(BaseModel):
    dataset: str = Field(description="A file with the true and predicted values (e.g. predict's output with the true target).")
    truth: str = Field(description="Column with the true values.")
    predicted: str = Field(description="Column with the predicted values.")
    score: str | None = Field(default=None, description="Binary classification: column with the predicted probability of the positive class, for ROC-AUC.")
    task: Literal["auto", "classification", "regression"] = Field(default="auto", description="auto: regression for float truths.")


class EvaluateResult(BaseModel):
    task: str
    rows: int
    metrics: dict[str, float | None]
    labels: list[Any] | None = None
    confusion_matrix: list[list[int]] | None = Field(default=None, description="Rows: true labels; columns: predicted labels, in `labels` order.")
    per_class: dict[str, dict[str, float]] | None = None


class EvaluatePredictions(Tool[EvaluateArgs, EvaluateResult]):
    name = "evaluate_predictions"
    description = "Score predictions against the truth: accuracy, precision, recall, F1, ROC-AUC, confusion matrix and per-class results for classification; RMSE, MAE, R² and MAPE for regression."

    def run(self, args: EvaluateArgs) -> EvaluateResult:
        import numpy as np
        import polars as pl
        from sklearn import metrics as m

        frame = read_frame(args.dataset)
        for column in (args.truth, args.predicted, *([args.score] if args.score else [])):
            if column not in frame.columns:
                raise InputError(f"{args.dataset} has no column {column!r} (columns: {', '.join(frame.columns)})")
        frame = frame.drop_nulls([args.truth, args.predicted])
        truth = frame[args.truth]
        task = args.task
        if task == "auto":
            task = "regression" if truth.dtype.is_float() else "classification"
        y = np.array(truth.to_list())
        p = np.array(frame[args.predicted].to_list())
        if task == "regression":
            y, p = y.astype(float), p.astype(float)
            nonzero = y != 0
            return EvaluateResult(task=task, rows=len(y), metrics={
                "rmse": float(np.sqrt(m.mean_squared_error(y, p))), "mae": float(m.mean_absolute_error(y, p)),
                "r2": float(m.r2_score(y, p)) if len(y) > 1 else None,
                "mape": float(np.mean(np.abs((y[nonzero] - p[nonzero]) / y[nonzero]))) if nonzero.any() else None,
            })
        y, p = y.astype(str), p.astype(str)
        labels = sorted(set(y) | set(p))
        report = m.classification_report(y, p, labels=labels, output_dict=True, zero_division=0)
        metrics: dict[str, float | None] = {
            "accuracy": float(m.accuracy_score(y, p)), "balanced_accuracy": float(m.balanced_accuracy_score(y, p)),
            "precision_macro": report["macro avg"]["precision"], "recall_macro": report["macro avg"]["recall"], "f1_macro": report["macro avg"]["f1-score"],
        }
        if args.score:
            scores = np.array(frame[args.score].cast(pl.Float64).to_list())
            classes = sorted(set(y))
            metrics["roc_auc"] = float(m.roc_auc_score(y == classes[-1], scores)) if len(classes) == 2 else None
        return EvaluateResult(task=task, rows=len(y), metrics=metrics, labels=labels,
                              confusion_matrix=m.confusion_matrix(y, p, labels=labels).tolist(),
                              per_class={label: {k: float(v) for k, v in report[label].items()} for label in labels})


TOOLS = [ProfileDataset(), QueryDataset(), TrainModel(), Predict(), EvaluatePredictions()]
