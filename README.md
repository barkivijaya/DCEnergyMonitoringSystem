# ESP32 Smart Electrical Load Monitor & AI Energy Forecaster

An end-to-end IoT & AI system for **real-time electrical load monitoring, auto-learning amp/power consumption forecasting, monthly electricity bill estimation, and smart budget planning** hosted on **Firebase**.

---

## 🏗️ System Architecture

```
[ ESP32 Hardware Unit ]
  - Voltage Sensor (GPIO 34, Ratio 7.5)
  - Current Sensor HW-872 (GPIO 35)
  - 16x2 I2C LCD (0x27) on Pins 21/22
  - Wi-Fi + NTP Client + HTTP REST Push
               │
               ▼ (Live Telemetry every 5s + Device Turn-On Login Event)
[ Firebase Cloud Platform ]
  - Firestore / Realtime Database (`/devices/esp32_meter_01/live`)
  - Firebase Hosting (Web Dashboard)
               │
               ▼
[ AI Prediction & Forecasting Engine ]
  - Pre-trained on Kaggle / UCI Household Power Consumption profiles
  - 24-Hour dynamic Current (Amps) & Power (Watts) forecast
  - Month-to-Date (MTD) and End-of-Month (EOM) total kWh & bill calculation
  - Next Month estimated consumption & seasonal projection
  - Budget Tracker: Safe daily spend vs actual burn rate & over-consumption alerts
```

---

## 📂 Project Directory Structure

```
AiBased/
├── esp32/
│   └── esp32_load_monitor.ino     # Enhanced ESP32 Arduino code with Wi-Fi & Firebase sync
├── src/
│   └── ai_energy_predictor.py     # AI auto-learning consumption & bill prediction engine
├── public/                        # Firebase Hosting web dashboard
│   ├── index.html                 # Classic, easy-to-understand visual dashboard
│   ├── styles.css                 # Responsive modern dark-theme styles
│   ├── app.js                     # Live charts, budget meter & predictive calculations
│   └── firebase-config.js         # Firebase client configuration
├── output/
│   └── energy_predictions.json    # Exported prediction summary
├── firebase.json                  # Firebase Hosting configuration
├── .firebaserc                    # Firebase project definition
├── firestore.rules                # Database security rules
└── README.md                      # Complete documentation
```

---

## ⚡ Step-by-Step Setup Guide

### 1️⃣ Flash the ESP32
1. Open [`esp32/esp32_load_monitor.ino`](file:///Users/vijaya/Documents/AiBased/esp32/esp32_load_monitor.ino) in the Arduino IDE.
2. In the code, set your Wi-Fi credentials and Firebase database URL:
   ```cpp
   const char* WIFI_SSID     = "YOUR_WIFI_SSID";
   const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
   const char* FIREBASE_HOST = "https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com";
   const char* FIREBASE_AUTH = "YOUR_DATABASE_SECRET";
   ```
3. Set your HW-872 sensitivity (e.g. `66.0` for 30A module, `100.0` for 20A module).
4. Connect your ESP32 via USB and upload the sketch.
5. On boot, the ESP32:
   * Connects to Wi-Fi and synchronizes with NTP.
   * Auto-calibrates the current sensor zero offset.
   * Logs a `DEVICE_TURNED_ON` login event with timestamp.
   * Transmits live Voltage, Current, Power, and Wh to Firebase every 5 seconds.

---

### 2️⃣ Run the AI Energy Prediction Engine
The predictive model uses auto-learning diurnal factors derived from electrical load datasets to forecast consumption and bill projections.

Run the predictor locally:
```bash
/Library/Frameworks/Python.framework/Versions/3.11/bin/python3 src/ai_energy_predictor.py
```
Output:
```text
======================================================================
     AI ENERGY CONSUMPTION & BILL PREDICTION ENGINE
======================================================================
Month-to-Date Consumed:      235.52 kWh ($35.33)
Projected Month-End Total:   271.76 kWh ($40.76)
Next Month Expected Total:   285.34 kWh ($42.80)
Budget Status:               90.6% of $45.00 budget
```

---

### 3️⃣ Test the Web Dashboard Locally
You can preview the dashboard locally without any installation:
```bash
python3 -m http.server 8080 --directory public
```
Open **[http://localhost:8080](http://localhost:8080)** in your browser.

---

### 4️⃣ Deploy Backend to Render (Free Tier)
1. Push this repository to **GitHub**.
2. Go to **[dashboard.render.com](https://dashboard.render.com)** -> Click **New +** -> **Blueprint**.
3. Select your repository. Render automatically reads [`render.yaml`](file:///Users/vijaya/Documents/AiBased/render.yaml) and creates:
   * **Service Name**: `voltguard-backend`
   * **Runtime**: Python 3.11 (`uvicorn backend.main:app`)
   * **Plan**: Free
4. Once deployed, copy your Render URL (e.g. `https://voltguard-backend.onrender.com`).
5. Paste it in [`public/firebase-config.js`](file:///Users/vijaya/Documents/AiBased/public/firebase-config.js) under `renderBackendUrl`.

---

### 5️⃣ Deploy Frontend to Firebase Hosting
```bash
firebase deploy --only hosting
```
Your multi-window product will be live at: **`https://dcengsys.web.app`**.
# DCEnergyMonitoringSystem
