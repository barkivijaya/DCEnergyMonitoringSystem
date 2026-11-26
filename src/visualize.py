"""
Text and Terminal Visualizer for Substance Load Monitoring & Forecasting
Renders ASCII sparklines, summary tables, and alerts in the terminal without requiring GUI libraries.
"""

from typing import List, Dict, Any

def render_ascii_sparkline(values: List[float], width: int = 40) -> str:
    """Renders a 1D list of numerical values as an ASCII sparkline."""
    if not values:
        return ""
    ticks = [" ", "▂", "▃", "▄", "▅", "▆", "▇", "█"]
    min_v = min(values)
    max_v = max(values)
    range_v = max_v - min_v if max_v > min_v else 1.0

    # Resample or truncate to width
    step = len(values) / width if len(values) > width else 1.0
    resampled = [values[min(int(i * step), len(values) - 1)] for i in range(width)]

    chars = []
    for v in resampled:
        idx = int((v - min_v) / range_v * (len(ticks) - 1))
        idx = max(0, min(len(ticks) - 1, idx))
        chars.append(ticks[idx])
    return "".join(chars)

def print_dashboard_banner() -> None:
    print("=" * 80)
    print("      AI-BASED SUBSTANCE LOAD MONITORING & PREDICTION SYSTEM")
    print("=" * 80)

def print_metrics_table(soft_sensor_metrics: Dict[str, float], forecaster_metrics: Dict[str, float]) -> None:
    print("\n--- MODEL PERFORMANCE EVALUATION (TEST SET) ---")
    print(f"{'Component':<35} | {'MAE':<10} | {'RMSE':<10} | {'R² Score':<10}")
    print("-" * 75)
    print(
        f"{'Soft-Sensor (Concentration C mg/L)':<35} | "
        f"{soft_sensor_metrics.get('MAE', 0.0):<10} | "
        f"{soft_sensor_metrics.get('RMSE', 0.0):<10} | "
        f"{soft_sensor_metrics.get('R2', 0.0):<10}"
    )
    print(
        f"{'Load Forecaster (Load L kg/h)':<35} | "
        f"{forecaster_metrics.get('MAE', 0.0):<10} | "
        f"{forecaster_metrics.get('RMSE', 0.0):<10} | "
        f"{forecaster_metrics.get('R2', 0.0):<10}"
    )
    print("-" * 75)

def print_forecast_table(forecast_steps: List[Dict[str, Any]]) -> None:
    print("\n--- 24-HOUR DYNAMIC SUBSTANCE LOAD FORECAST (kg/h) ---")
    print(f"{'Horizon':<10} | {'Timestamp':<20} | {'Predicted Load (kg/h)':<22} | {'Risk Level':<12}")
    print("-" * 70)
    loads = [s["predicted_load_kgh"] for s in forecast_steps]
    max_load = max(loads) if loads else 1.0

    for step in forecast_steps:
        load = step["predicted_load_kgh"]
        risk = "HIGH CRITICAL" if load > 25.0 else ("ELEVATED" if load > 18.0 else "NORMAL")
        print(f"+{step['step_hours']:<2} hrs     | {step['forecast_time']:<20} | {load:<22.2f} | {risk:<12}")

    print("-" * 70)
    print(f"Forecast Trend Profile: [{render_ascii_sparkline(loads, width=35)}]")
    print(f"Min: {min(loads):.2f} kg/h | Max: {max_load:.2f} kg/h | Mean: {sum(loads)/len(loads):.2f} kg/h")

def print_anomalies_summary(anomalies: List[Dict[str, Any]]) -> None:
    print(f"\n--- ANOMALY & SPILL DETECTION ALERTS ({len(anomalies)} EVENTS FLAGGED) ---")
    if not anomalies:
        print("No anomalous substance discharges detected.")
        return

    print(f"{'Timestamp':<20} | {'Measured Load':<14} | {'Dynamic Limit':<14} | {'Z-Score':<8} | {'Status'}")
    print("-" * 75)
    for a in anomalies[:10]:  # Show first 10
        print(
            f"{a['timestamp']:<20} | "
            f"{a['estimated_load']:<14.2f} | "
            f"{a['dynamic_upper_limit']:<14.2f} | "
            f"{a['z_score']:<8.2f} | "
            f"⚠️  SPILL / SURGE"
        )
    if len(anomalies) > 10:
        print(f"... and {len(anomalies) - 10} additional anomaly instances recorded.")
    print("=" * 80)
