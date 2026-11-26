"""
Main Pipeline CLI for AI-based Substance Load Monitoring and Prediction
Orchestrates:
1. Data loading / synthetic sensor stream generation
2. Temporal & surrogate feature engineering
3. Soft-Sensor model training & validation (Concentration C(t) estimation)
4. Substance Load computation L(t) = Q(t) * C(t)
5. Multi-step Load Forecasting
6. Dynamic Anomaly / Surge Spill Detection
7. Terminal report & output CSV generation
"""

import os
import sys
import csv
import json
import argparse
from datetime import datetime, timedelta

from simulator import generate_substance_dataset, save_to_csv
from features import engineer_features
from models import (
    SoftSensorConcentrationModel,
    SubstanceLoadForecaster,
    LoadAnomalyDetector,
    compute_metrics,
)
from visualize import (
    print_dashboard_banner,
    print_metrics_table,
    print_forecast_table,
    print_anomalies_summary,
)

def run_pipeline(
    data_path: str = None,
    output_dir: str = "output",
    forecast_horizon: int = 24,
    train_ratio: float = 0.75,
) -> None:
    print_dashboard_banner()

    # Step 1: Ingest or Simulate Data
    if not data_path or not os.path.exists(data_path):
        print("[1/6] No input dataset provided. Generating synthetic 30-day multi-sensor stream...")
        raw_records = generate_substance_dataset(num_hours=720, sample_interval_minutes=60)
        data_dir = os.path.join(os.path.dirname(__file__), "..", "data")
        os.makedirs(data_dir, exist_ok=True)
        default_data_path = os.path.join(data_dir, "sensor_stream.csv")
        save_to_csv(raw_records, default_data_path)
        print(f"      Saved 720 sensor samples to {default_data_path}")
    else:
        print(f"[1/6] Loading sensor records from {data_path}...")
        with open(data_path, mode="r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            raw_records = [row for row in reader]
        print(f"      Loaded {len(raw_records)} records.")

    # Step 2: Feature Engineering
    print("[2/6] Running feature engineering (diurnal harmonics, lags, rolling dynamics)...")
    enriched_records = engineer_features(raw_records)

    # Step 3: Train / Test Split
    split_idx = int(len(enriched_records) * train_ratio)
    train_records = enriched_records[:split_idx]
    test_records = enriched_records[split_idx:]
    print(f"      Data split: {len(train_records)} training steps | {len(test_records)} evaluation steps")

    # Step 4: Soft-Sensor Virtual Metrology (Estimates C(t))
    print("[3/6] Training Soft-Sensor Model for Substance Concentration C(t)...")
    soft_sensor = SoftSensorConcentrationModel()
    soft_sensor.fit(train_records, target_key="true_concentration")

    # Evaluate on test set
    test_pred_conc = soft_sensor.predict(test_records)
    test_true_conc = [float(r["true_concentration"]) for r in test_records]
    soft_metrics = compute_metrics(test_true_conc, test_pred_conc)

    # Apply soft-sensor to all records to generate estimated concentration & load
    all_pred_conc = soft_sensor.predict(enriched_records)
    for i, r in enumerate(enriched_records):
        est_c = all_pred_conc[i]
        r["estimated_concentration"] = round(est_c, 2)
        # Compute Load L = Q [m^3/h] * C [mg/L] / 1000 = kg/h
        flow_q = float(r["flow_rate"])
        r["estimated_load"] = round((flow_q * est_c) / 1000.0, 3)

    # Step 5: Dynamic Substance Load Forecasting
    print(f"[4/6] Training Multi-step Dynamic Load Forecaster (Horizon: {forecast_horizon}h)...")
    forecaster = SubstanceLoadForecaster(horizon_hours=forecast_horizon)
    forecaster.fit(enriched_records[:split_idx], load_key="estimated_load")

    # Evaluate load prediction on test set (1-hour ahead benchmark)
    test_pred_load_1h = []
    test_true_load_1h = []
    for k in range(split_idx, len(enriched_records) - 1):
        history = enriched_records[:k]
        pred_l = forecaster.forecast_step(history, step=1, load_key="estimated_load")
        test_pred_load_1h.append(pred_l)
        test_true_load_1h.append(float(enriched_records[k + 1]["true_load"]))

    forecaster_metrics = compute_metrics(test_true_load_1h, test_pred_load_1h)
    print_metrics_table(soft_metrics, forecaster_metrics)

    # Generate Future Forecast from the latest available timestamp
    print(f"[5/6] Generating future {forecast_horizon}-hour substance load forecast...")
    latest_time = datetime.strptime(enriched_records[-1]["timestamp"], "%Y-%m-%d %H:%M:%S")
    forecast_results = []
    for step in range(1, forecast_horizon + 1):
        fc_time = latest_time + timedelta(hours=step)
        fc_load = forecaster.forecast_step(enriched_records, step=step, load_key="estimated_load")
        forecast_results.append({
            "step_hours": step,
            "forecast_time": fc_time.strftime("%Y-%m-%d %H:%M:%S"),
            "predicted_load_kgh": round(fc_load, 2)
        })
    print_forecast_table(forecast_results)

    # Step 6: Real-time Anomaly & Surge Detection
    print("[6/6] Running Real-Time EWMA Surge & Spill Anomaly Detection...")
    anomaly_detector = LoadAnomalyDetector(alpha_ewma=0.2, threshold_sigma=2.6)
    detected_anomalies = []

    for r in enriched_records:
        load_val = float(r["estimated_load"])
        is_ano, limit, z = anomaly_detector.detect(load_val)
        r["dynamic_upper_limit"] = limit
        r["z_score"] = z
        r["anomaly_alert"] = 1 if is_ano else 0
        if is_ano:
            detected_anomalies.append(r)

    print_anomalies_summary(detected_anomalies)

    # Save output artifacts
    os.makedirs(output_dir, exist_ok=True)
    results_path = os.path.join(output_dir, "substance_monitoring_results.csv")
    forecast_path = os.path.join(output_dir, "load_forecast_24h.csv")
    anomalies_path = os.path.join(output_dir, "detected_anomalies.csv")
    summary_path = os.path.join(output_dir, "metrics_summary.json")

    save_to_csv(enriched_records, results_path)
    save_to_csv(forecast_results, forecast_path)
    save_to_csv(detected_anomalies, anomalies_path)

    metrics_payload = {
        "soft_sensor_metrics": soft_metrics,
        "forecaster_metrics_1h": forecaster_metrics,
        "total_steps_monitored": len(enriched_records),
        "total_anomalies_flagged": len(detected_anomalies),
        "mean_load_kgh": round(sum(float(r['estimated_load']) for r in enriched_records) / len(enriched_records), 2),
        "max_load_kgh": max(float(r['estimated_load']) for r in enriched_records)
    }
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(metrics_payload, f, indent=2)

    print("\n✅ Execution Complete! Output artifacts saved to:")
    print(f"   • Full Results:   {os.path.abspath(results_path)}")
    print(f"   • 24h Forecast:   {os.path.abspath(forecast_path)}")
    print(f"   • Anomaly Alerts: {os.path.abspath(anomalies_path)}")
    print(f"   • Metrics JSON:   {os.path.abspath(summary_path)}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="AI-Based Substance Load Monitoring & Forecasting")
    parser.add_argument("--data", default=None, help="Path to input sensor CSV")
    parser.add_argument("--output-dir", default="output", help="Directory to save output CSVs")
    parser.add_argument("--forecast-horizon", type=int, default=24, help="Forecasting horizon in hours")
    args = parser.parse_args()

    run_pipeline(
        data_path=args.data,
        output_dir=args.output_dir,
        forecast_horizon=args.forecast_horizon
    )
