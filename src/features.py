"""
Feature Engineering Module for Substance Load Monitoring
Extracts temporal, lagging, rolling, and differential features from sensor streams.
"""

import math
from datetime import datetime
from typing import List, Dict, Any, Tuple

def parse_iso(ts_str: str) -> datetime:
    try:
        return datetime.strptime(ts_str, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return datetime.fromisoformat(ts_str)

def engineer_features(
    records: List[Dict[str, Any]],
    lags: List[int] = [1, 2, 3],
    rolling_windows: List[int] = [3, 6],
) -> List[Dict[str, Any]]:
    """
    Transforms raw sensor readings into engineered ML features:
    1. Cyclical time features: sin/cos hour of day and day of week
    2. Lag features for surrogate sensors (uv254_lag1, turbidity_lag1, etc.)
    3. Flow rate differential (rate of inflow change dQ/dt)
    4. Rolling window mean & std for flow rate and surrogate sensors
    """
    enriched = []
    n = len(records)

    for i in range(n):
        row = dict(records[i])
        dt = parse_iso(row["timestamp"])
        hour = dt.hour + dt.minute / 60.0
        dow = dt.weekday()

        # Cyclical diurnal & weekly representations
        row["sin_hour"] = round(math.sin(2 * math.pi * hour / 24.0), 4)
        row["cos_hour"] = round(math.cos(2 * math.pi * hour / 24.0), 4)
        row["sin_dow"] = round(math.sin(2 * math.pi * dow / 7.0), 4)
        row["cos_dow"] = round(math.cos(2 * math.pi * dow / 7.0), 4)

        # Rate of change for flow
        if i >= 1:
            prev_flow = float(records[i - 1]["flow_rate"])
            curr_flow = float(row["flow_rate"])
            row["flow_diff_1h"] = round(curr_flow - prev_flow, 2)
        else:
            row["flow_diff_1h"] = 0.0

        # Lags
        for lag in lags:
            idx = max(0, i - lag)
            row[f"flow_lag_{lag}"] = float(records[idx]["flow_rate"])
            row[f"uv254_lag_{lag}"] = float(records[idx]["uv254"])
            row[f"turbidity_lag_{lag}"] = float(records[idx]["turbidity"])
            row[f"conductivity_lag_{lag}"] = float(records[idx]["conductivity"])

        # Rolling statistics
        for w in rolling_windows:
            start_idx = max(0, i - w + 1)
            window_flows = [float(records[k]["flow_rate"]) for k in range(start_idx, i + 1)]
            window_uv = [float(records[k]["uv254"]) for k in range(start_idx, i + 1)]

            mean_flow = sum(window_flows) / len(window_flows)
            var_flow = sum((x - mean_flow) ** 2 for x in window_flows) / len(window_flows)
            std_flow = math.sqrt(var_flow)

            mean_uv = sum(window_uv) / len(window_uv)

            row[f"flow_roll_mean_{w}"] = round(mean_flow, 2)
            row[f"flow_roll_std_{w}"] = round(std_flow, 2)
            row[f"uv254_roll_mean_{w}"] = round(mean_uv, 4)

        enriched.append(row)

    return enriched
