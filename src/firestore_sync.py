"""
Firestore Cloud Sync for ESP32 AI Load Predictor
Syncs latest predictions, monthly bill estimates, and alerts directly
to Google Cloud Firestore using the project: dcengsys.
"""

import os
import sys
import json
import urllib.request
import urllib.error

FIRESTORE_PROJECT = "dcengsys"
DEVICE_ID = "esp32_meter_01"
BASE_URL = f"https://firestore.googleapis.com/v1/projects/{FIRESTORE_PROJECT}/databases/(default)/documents"

def dict_to_firestore_fields(data):
    """Recursively formats a Python dict into Firestore REST API typed format."""
    fields = {}
    for k, v in data.items():
        if isinstance(v, bool):
            fields[k] = {"booleanValue": v}
        elif isinstance(v, (int, float)):
            fields[k] = {"doubleValue": float(v)}
        elif isinstance(v, str):
            fields[k] = {"stringValue": v}
        elif isinstance(v, list):
            fields[k] = {
                "arrayValue": {
                    "values": [
                        {"mapValue": {"fields": dict_to_firestore_fields(item)}} if isinstance(item, dict)
                        else ({"stringValue": str(item)} if not isinstance(item, (int, float)) else {"doubleValue": float(item)})
                        for item in v
                    ]
                }
            }
        elif isinstance(v, dict):
            fields[k] = {"mapValue": {"fields": dict_to_firestore_fields(v)}}
    return fields

def push_to_firestore(doc_path: str, data: dict):
    url = f"{BASE_URL}/{doc_path}"
    payload = {"fields": dict_to_firestore_fields(data)}
    json_bytes = json.dumps(payload).encode("utf-8")

    req = urllib.request.Request(
        url,
        data=json_bytes,
        headers={"Content-Type": "application/json"},
        method="PATCH"
    )

    try:
        with urllib.request.urlopen(req) as resp:
            resp_body = resp.read().decode("utf-8")
            return json.loads(resp_body)
    except urllib.error.HTTPError as e:
        print(f"Error syncing to Firestore ({e.code}): {e.read().decode('utf-8')}")
        return None

def sync_predictions():
    # Read generated predictions
    pred_path = os.path.join(os.path.dirname(__file__), "..", "output", "energy_predictions.json")
    if not os.path.exists(pred_path):
        print("Running AI Energy Predictor first to generate output...")
        from ai_energy_predictor import AIEnergyPredictor
        p = AIEnergyPredictor()
        p.generate_full_report(pred_path)

    with open(pred_path, "r", encoding="utf-8") as f:
        predictions = json.load(f)

    # 1. Push predictions to Firestore: devices/esp32_meter_01_predictions
    print(f"Uploading AI energy predictions to Firestore (Project: {FIRESTORE_PROJECT})...")
    flat_summary = {
        "device_id": DEVICE_ID,
        "updated_at": predictions["last_reading"]["timestamp"],
        "mtd_kwh": predictions["monthly_projections"]["mtd_kwh"],
        "mtd_cost": predictions["monthly_projections"]["mtd_cost"],
        "projected_eom_kwh": predictions["monthly_projections"]["projected_eom_kwh"],
        "projected_eom_bill": predictions["monthly_projections"]["projected_eom_bill"],
        "next_month_kwh": predictions["monthly_projections"]["next_month_kwh"],
        "next_month_bill": predictions["monthly_projections"]["next_month_bill"],
        "monthly_budget": predictions["monthly_projections"]["monthly_budget"],
        "budget_used_pct": predictions["monthly_projections"]["budget_used_pct"],
        "is_over_budget": predictions["monthly_projections"]["is_over_budget"],
        "safe_daily_cost_limit": predictions["monthly_projections"]["safe_daily_cost_limit"]
    }
    res = push_to_firestore(f"devices/{DEVICE_ID}_predictions", flat_summary)
    if res:
        print("✅ Successfully synchronized AI Predictions to Cloud Firestore!")
        print(f"   Document: projects/{FIRESTORE_PROJECT}/databases/(default)/documents/devices/{DEVICE_ID}_predictions")

if __name__ == "__main__":
    sync_predictions()
