"""
Substance Load Simulator
Generates realistic multi-sensor time-series for substance load monitoring & prediction.
Models flow dynamics Q(t), surrogate sensor signals, true chemical concentration C(t),
and substance load L(t) = Q(t) * C(t) with seasonal cycles and surge/spill anomalies.
"""

import math
import random
import csv
from datetime import datetime, timedelta
from typing import List, Dict, Any

def generate_substance_dataset(
    start_time: datetime = datetime(2026, 1, 1, 0, 0),
    num_hours: int = 720,  # 30 days of hourly data
    sample_interval_minutes: int = 60,
    random_seed: int = 42,
) -> List[Dict[str, Any]]:
    """
    Generates synthetic industrial / environmental sensor time-series:
    - flow_rate (Q in m^3/h): diurnal human/industrial activity + random surges (e.g. rainfall)
    - uv254 (absorbance cm^-1): surrogate optical sensor correlating with organic matter
    - turbidity (NTU): suspended solids surrogate
    - conductivity (uS/cm): dissolved ionic substances
    - ph: acidity/alkalinity
    - temperature (C): ambient / water temp
    - true_concentration (C in mg/L): unmeasured / laboratory ground truth
    - true_load (L in kg/h): Q(t) * C(t) / 1000
    - is_anomaly: boolean flag marking unexpected discharge / chemical spill events
    """
    random.seed(random_seed)
    records = []
    current_time = start_time
    total_steps = (num_hours * 60) // sample_interval_minutes

    for step in range(total_steps):
        hour_of_day = current_time.hour + current_time.minute / 60.0
        day_of_week = current_time.weekday()

        # 1. Base Diurnal Flow Rate Q(t) [m^3/h]
        # Peak flow during morning (9:00) and evening (19:00), lower at night
        diurnal_flow = (
            250.0
            + 90.0 * math.sin(2 * math.pi * (hour_of_day - 6) / 24)
            + 40.0 * math.sin(4 * math.pi * (hour_of_day - 6) / 24)
        )
        # Weekend industrial reduction
        if day_of_week >= 5:
            diurnal_flow *= 0.75

        # Occasional rainfall / inflow surge events (every ~100 hours lasting 4-8 hours)
        storm_event = (step % 120 < 6)
        storm_flow = 180.0 * math.sin(math.pi * (step % 120) / 6) if storm_event else 0.0

        flow_noise = random.gauss(0, 10.0)
        flow_rate = max(20.0, diurnal_flow + storm_flow + flow_noise)

        # 2. Ambient & Process Temperature [Celsius]
        temp = 18.0 + 5.0 * math.sin(2 * math.pi * (hour_of_day - 14) / 24) + random.gauss(0, 0.5)

        # 3. Base Concentration C(t) [mg/L]
        # Organic / chemical substance concentration inversely related to rain dilution,
        # but with daily industrial production batches peaking in early afternoon
        batch_effect = 45.0 * math.exp(-0.5 * ((hour_of_day - 14) / 3.0) ** 2)
        base_conc = 60.0 + batch_effect

        # Dilution effect from storm runoff
        if storm_flow > 0:
            dilution_factor = diurnal_flow / (diurnal_flow + storm_flow)
            base_conc *= (0.6 + 0.4 * dilution_factor)

        # 4. Spills / Anomaly injection (unexpected chemical batch release)
        # Every ~180 steps, inject a 3-hour concentration spike
        is_spill = (step % 180 in [45, 46, 47])
        spill_magnitude = 140.0 if is_spill else 0.0

        true_concentration = max(5.0, base_conc + spill_magnitude + random.gauss(0, 4.0))

        # 5. Surrogate Sensor Signals
        # UV254 correlates strongly with organic substance concentration
        uv254 = 0.005 * true_concentration + 0.04 + random.gauss(0, 0.015)
        uv254 = max(0.01, uv254)

        # Turbidity correlates with suspended solids & storm runoff
        turbidity = 12.0 + 0.15 * true_concentration + (0.3 * storm_flow) + random.gauss(0, 2.0)
        turbidity = max(1.0, turbidity)

        # Electrical Conductivity reflects ionic dissolved substances
        conductivity = 450.0 + 3.2 * true_concentration + random.gauss(0, 15.0)
        conductivity = max(100.0, conductivity)

        # pH fluctuates around 7.2; drops during high organic loading / acidic release
        ph = 7.3 - (0.004 * true_concentration) + random.gauss(0, 0.08)

        # 6. Substance Load L(t) [kg/h]
        # L = Q [m^3/h] * C [mg/L] * (1000 L / m^3) * (1 kg / 1,000,000 mg) = Q * C / 1000
        true_load = (flow_rate * true_concentration) / 1000.0

        records.append({
            "timestamp": current_time.strftime("%Y-%m-%d %H:%M:%S"),
            "flow_rate": round(flow_rate, 2),
            "uv254": round(uv254, 4),
            "turbidity": round(turbidity, 2),
            "conductivity": round(conductivity, 2),
            "ph": round(ph, 2),
            "temperature": round(temp, 2),
            "true_concentration": round(true_concentration, 2),
            "true_load": round(true_load, 3),
            "is_anomaly": 1 if is_spill else 0,
        })

        current_time += timedelta(minutes=sample_interval_minutes)

    return records

def save_to_csv(records: List[Dict[str, Any]], filepath: str) -> None:
    """Saves records to CSV file."""
    if not records:
        return
    fieldnames = list(records[0].keys())
    with open(filepath, mode="w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(records)

if __name__ == "__main__":
    import os
    out_dir = os.path.join(os.path.dirname(__file__), "..", "data")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, "synthetic_substance_data.csv")
    data = generate_substance_dataset(num_hours=720)
    save_to_csv(data, out_path)
    print(f"Generated {len(data)} simulated sensor samples at {out_path}")
