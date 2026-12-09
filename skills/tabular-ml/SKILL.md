---
name: tabular-ml
description: Explore tabular data and build machine-learning models with the Vulcanus ml CLI instead of writing pipelines by hand. Use to profile a CSV/Parquet/JSON dataset, filter/aggregate/join files with SQL, train and cross-validate a classifier or regressor (linear, random forest, gradient boosting), predict on new rows, and evaluate predictions (accuracy, F1, ROC-AUC, confusion matrix, RMSE, R²).
---

# Tabular ML

Use the `ml` CLI through the shell. In Vulcanus, use the exact invocation prefix for `ml` from the app's CLI capability note (often `uv run --project .../apps/ml vulcanus-ml`). Start with `ml list`, then `ml <tool> --help`.

Typical flow, with files in the working folder:

1. **Understand the data:** `ml profile_dataset --dataset data.csv` — types, missing values, distinct counts, numeric summary, top values. Look for the target's balance, leaking columns (ids, timestamps after the outcome, columns derived from the target) and columns with mostly missing values.
2. **Prepare it:** `ml query_dataset --tables sales=sales.csv regions=regions.csv --sql "SELECT ... FROM sales JOIN regions USING (region_id)" --out prepared.parquet` (polars SQL: joins, GROUP BY, window functions, CASE). Prefer this to ad-hoc scripts for filtering, aggregation and joins.
3. **Train:** `ml train_model --dataset prepared.parquet --target churn --features tenure plan usage --model-out churn.joblib`. Text columns are one-hot encoded and missing values imputed automatically. Default model `gradient_boosting`; try `linear` for an interpretable baseline and `random_forest` for comparison. Pass `--features` explicitly to exclude ids and leaking columns.
4. **Predict:** `ml predict --model churn.joblib --dataset new.csv --out scored.csv` adds `predicted_<target>` and, for classification, `probability_<class>` columns.
5. **Evaluate** held-out or later data: `ml evaluate_predictions --dataset scored.csv --truth churn --predicted predicted_churn --score probability_yes`.

Each command prints one JSON result on stdout; errors go to stderr (exit 1 for bad data, 2 for invalid arguments).

Report cross-validated metrics next to the baseline the tool returns (majority class or mean): a model is only useful if it clearly beats it. For imbalanced classes rely on balanced accuracy, F1 and ROC-AUC rather than accuracy. Feature importance shows what the model uses, not causes. State the rows used and anything dropped. Saved models are pickles: load only models trained here. If the CLI is unavailable or disabled, say so before writing your own pipeline.
