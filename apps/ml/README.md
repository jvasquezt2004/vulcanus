# vulcanus-ml

A CLI for tabular data and machine learning, so coding agents run a tested pipeline instead of writing a
notebook: profile a dataset, query files with SQL, train and cross-validate a model, predict, and evaluate.
Python with `polars` and `scikit-learn`, imported only when a tool runs, so `list` and `--help` stay fast. The
[tabular-ml skill](../../skills/tabular-ml/SKILL.md) tells agents when to use it.

| Tool | What it does |
|---|---|
| `profile_dataset` | rows, types, missing values, distinct values, numeric summary, top values, duplicates, sample |
| `query_dataset` | polars SQL over CSV/Parquet/JSON files (joins, group by, windows); result to a file |
| `train_model` | classification or regression with linear, random forest or histogram gradient boosting; imputation and one-hot encoding; cross-validated metrics vs a baseline; top features; saves `.joblib` (ONNX with the `onnx` extra) |
| `predict` | adds predictions (and class probabilities) to a dataset with a saved model |
| `evaluate_predictions` | accuracy, F1, ROC-AUC, confusion matrix, per class; or RMSE, MAE, R², MAPE |

```bash
cd apps/ml
uv sync                    # add --extra onnx for ONNX export
uv run vulcanus-ml list
uv run vulcanus-ml train_model --help
uv run pytest
```

Inputs are CSV, TSV, Parquet, JSON or JSONL files relative to the working folder. One JSON result goes to
stdout; errors go to stderr with exit code 1, invalid arguments exit with 2. Saved models are pickles
(joblib): only load models you trained yourself. The desktop runs it from `vulcanus-capability.json` with
`uv run --project apps/ml vulcanus-ml`, or `vulcanus-ml` on PATH.
