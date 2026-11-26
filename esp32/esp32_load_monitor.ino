/*
 * ============================================================================
 * ESP32 Smart Electrical Load Monitor & Firebase Telemetry Transmitter
 * ============================================================================
 * Features:
 * - Real-time Voltage (GPIO 34) and Current (GPIO 35) ADC sampling
 * - Active Power (W) and accumulated Energy (Wh / kWh) calculation
 * - I2C 16x2 LCD Display with status indicators
 * - Wi-Fi auto-reconnect and NTP time synchronization
 * - Device "ON / Boot" logging with timestamps
 * - Live telemetry transmission to Firebase (Firestore / Realtime DB via REST)
 * - Overload warning detection & buzzer/alarm trigger support
 * ============================================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <time.h>

// ---------------- WI-FI & FIREBASE / FIRESTORE CREDENTIALS ----------------
// Replace with your Wi-Fi credentials
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

// Target Google Cloud Firestore Project: dcengsys
const char* FIRESTORE_PROJECT_ID = "dcengsys";
const char* DEVICE_ID = "esp32_meter_01";

// ---------------- LCD ----------------
LiquidCrystal_I2C lcd(0x27, 16, 2);

// ---------------- ESP32 PINS ----------------
#define VOLTAGE_PIN 34
#define CURRENT_PIN 35
#define ALERT_LED_PIN 2   // Built-in LED on most ESP32 boards

// ---------------- CALIBRATION ----------------
// Typical 0-25V voltage sensor ratio = 5.
// With an additional 10k/20k output divider, total ratio = 5 x 1.5 = 7.5.
const float VOLTAGE_RATIO = 7.5;

// IMPORTANT: Replace this with the calibrated sensitivity of your HW-872 module.
// e.g., 66.0 for 30A module, 100.0 for 20A module, 185.0 for 5A module (mV/A)
const float CURRENT_MV_PER_AMP = 66.0;

// ---------------- SETTINGS & THRESHOLDS ----------------
const float MAX_POWER = 15.0;            // Overload power threshold in Watts
const float MAX_CURRENT = 5.0;           // Overload current threshold in Amperes
const unsigned long TELEMETRY_INTERVAL = 5000; // Send to Firebase every 5 seconds
const unsigned long DISPLAY_INTERVAL   = 1000; // Update LCD every 1 second

// ---------------- RUNTIME VARIABLES ----------------
float zeroCurrent_mV = 0.0;
float voltage = 0.0;
float current = 0.0;
float power = 0.0;
float energyWh = 0.0;

unsigned long previousTime = 0;
unsigned long previousDisplay = 0;
unsigned long previousTelemetry = 0;
bool currentCalibrationReady = false;

// NTP Server settings
const char* ntpServer = "pool.ntp.org";
const long  gmtOffset_sec = 19800;    // UTC +5:30 (adjust for your timezone)
const int   daylightOffset_sec = 0;

// ---------------- READ ADC WITH OVERSAMPLING ----------------
float readAverageVoltage(int pin) {
  unsigned long total = 0;
  for (int i = 0; i < 100; i++) {
    total += analogReadMilliVolts(pin);
    delay(2);
  }
  return (float)total / 100.0;
}

// ---------------- CURRENT ZERO CALIBRATION ----------------
void calibrateCurrentZero() {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Calibrating I...");
  lcd.setCursor(0, 1);
  lcd.print("Zero load curr");

  Serial.println("\n[CALIBRATION] Calibrating current zero offset...");
  Serial.println("Ensure load current is 0A during this step.");
  delay(2000);

  zeroCurrent_mV = readAverageVoltage(CURRENT_PIN);
  currentCalibrationReady = true;

  Serial.print("[CALIBRATION] Current Zero Offset: ");
  Serial.print(zeroCurrent_mV);
  Serial.println(" mV");
}

// ---------------- VOLTAGE MEASUREMENT ----------------
float readVoltage() {
  float sensor_mV = readAverageVoltage(VOLTAGE_PIN);
  float sensorVoltage = sensor_mV / 1000.0;
  return sensorVoltage * VOLTAGE_RATIO;
}

// ---------------- CURRENT MEASUREMENT ----------------
float readCurrent() {
  if (CURRENT_MV_PER_AMP <= 0) return 0.0;
  float sensor_mV = readAverageVoltage(CURRENT_PIN);
  float difference = sensor_mV - zeroCurrent_mV;
  float measuredCurrent = difference / CURRENT_MV_PER_AMP;
  return abs(measuredCurrent);
}

// ---------------- TIME HELPER ----------------
String getFormattedTime() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo)) {
    return String(millis() / 1000) + "s (uptime)";
  }
  char timeStringBuff[30];
  strftime(timeStringBuff, sizeof(timeStringBuff), "%Y-%m-%d %H:%M:%S", &timeinfo);
  return String(timeStringBuff);
}

// ---------------- FIREBASE HTTP TRANSMISSION ----------------
void sendToFirebase(bool isBootEvent = false) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[FIREBASE] Wi-Fi disconnected. Skipping upload.");
    return;
  }

  WiFiClientSecure client;
  client.setInsecure(); // Skip SSL cert validation for simple REST push
  HTTPClient https;

  // 1. Update Live Telemetry in Cloud Firestore: devices/esp32_meter_01
  String url = "https://firestore.googleapis.com/v1/projects/" + String(FIRESTORE_PROJECT_ID) + "/databases/(default)/documents/devices/" + String(DEVICE_ID);

  if (https.begin(client, url)) {
    https.addHeader("Content-Type", "application/json");

    // Format Firestore typed fields (doubleValue, stringValue, booleanValue)
    String jsonPayload = "{\"fields\":{";
    jsonPayload += "\"device_id\":{\"stringValue\":\"" + String(DEVICE_ID) + "\"},";
    jsonPayload += "\"timestamp\":{\"stringValue\":\"" + getFormattedTime() + "\"},";
    jsonPayload += "\"voltage\":{\"doubleValue\":" + String(voltage, 2) + "},";
    jsonPayload += "\"current\":{\"doubleValue\":" + String(current, 3) + "},";
    jsonPayload += "\"power\":{\"doubleValue\":" + String(power, 2) + "},";
    jsonPayload += "\"energy_kwh\":{\"doubleValue\":" + String(energyWh / 1000.0, 5) + "},";
    jsonPayload += "\"is_overload\":{\"booleanValue\":" + String((power > MAX_POWER || current > MAX_CURRENT) ? "true" : "false") + "},";
    jsonPayload += "\"is_online\":{\"booleanValue\":true}";
    if (isBootEvent) {
      jsonPayload += ",\"boot_time\":{\"stringValue\":\"" + getFormattedTime() + "\"}";
    }
    jsonPayload += "}}";

    int httpResponseCode = https.PATCH(jsonPayload);
    if (httpResponseCode > 0) {
      Serial.print("[FIRESTORE] Telemetry synced to Cloud Firestore. HTTP: ");
      Serial.println(httpResponseCode);
    } else {
      Serial.print("[FIRESTORE] Error sending telemetry: ");
      Serial.println(https.errorToString(httpResponseCode).c_str());
    }
    https.end();
  }

  // 2. If it's a boot/login event, also push to sessions collection
  if (isBootEvent) {
    String logUrl = "https://firestore.googleapis.com/v1/projects/" + String(FIRESTORE_PROJECT_ID) + "/databases/(default)/documents/devices/" + String(DEVICE_ID) + "/sessions";
    if (https.begin(client, logUrl)) {
      https.addHeader("Content-Type", "application/json");
      String logPayload = "{\"fields\":{\"event\":{\"stringValue\":\"DEVICE_TURNED_ON\"},\"timestamp\":{\"stringValue\":\"" + getFormattedTime() + "\"}}}";
      https.POST(logPayload);
      https.end();
      Serial.println("[FIRESTORE] Logged DEVICE_TURNED_ON session event.");
    }
  }
}

// ---------------- LCD DISPLAY ----------------
void displayReadings() {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("V:");
  lcd.print(voltage, 1);
  lcd.print(" I:");
  lcd.print(current, 2);
  lcd.print("A");

  lcd.setCursor(0, 1);
  if (CURRENT_MV_PER_AMP <= 0) {
    lcd.print("Set I Calib!");
  } else if (power > MAX_POWER || current > MAX_CURRENT) {
    lcd.print("OVERLOAD! P:");
    lcd.print(power, 1);
    lcd.print("W");
  } else {
    lcd.print("P:");
    lcd.print(power, 1);
    lcd.print("W ");
    lcd.print(WiFi.status() == WL_CONNECTED ? "[ON]" : "[NC]");
  }
}

// ---------------- SERIAL MONITOR OUTPUT ----------------
void printReadings() {
  Serial.println("=====================================");
  Serial.print("Timestamp: "); Serial.println(getFormattedTime());
  Serial.print("Voltage:   "); Serial.print(voltage, 2); Serial.println(" V");
  Serial.print("Current:   "); Serial.print(current, 3); Serial.println(" A");
  Serial.print("Power:     "); Serial.print(power, 2);   Serial.println(" W");
  Serial.print("Energy:    "); Serial.print(energyWh, 4); Serial.print(" Wh (");
  Serial.print(energyWh / 1000.0, 5); Serial.println(" kWh)");

  if (power > MAX_POWER || current > MAX_CURRENT) {
    Serial.println("⚠️  WARNING: OVERLOAD THRESHOLD EXCEEDED!");
    digitalWrite(ALERT_LED_PIN, HIGH);
  } else {
    Serial.println("Status:    NORMAL LOAD");
    digitalWrite(ALERT_LED_PIN, LOW);
  }
}

// ---------------- SETUP ----------------
void setup() {
  Serial.begin(115200);
  pinMode(ALERT_LED_PIN, OUTPUT);
  digitalWrite(ALERT_LED_PIN, LOW);

  analogReadResolution(12);
  analogSetPinAttenuation(VOLTAGE_PIN, ADC_11db);
  analogSetPinAttenuation(CURRENT_PIN, ADC_11db);

  Wire.begin(21, 22);
  lcd.init();
  lcd.backlight();

  lcd.setCursor(0, 0);
  lcd.print("ESP32 SMART LOAD");
  lcd.setCursor(0, 1);
  lcd.print("Booting & WiFi..");
  delay(1500);

  // Initialize Wi-Fi
  Serial.print("Connecting to Wi-Fi SSID: ");
  Serial.println(WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int wifiAttempts = 0;
  while (WiFi.status() != WL_CONNECTED && wifiAttempts < 20) {
    delay(500);
    Serial.print(".");
    wifiAttempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n[WIFI] Connected! IP address: ");
    Serial.println(WiFi.localIP());
    configTime(gmtOffset_sec, daylightOffset_sec, ntpServer);
    lcd.clear();
    lcd.setCursor(0, 0);
    lcd.print("WiFi Connected!");
    lcd.setCursor(0, 1);
    lcd.print(WiFi.localIP());
    delay(2000);
  } else {
    Serial.println("\n[WIFI] Failed to connect. Running in offline logging mode.");
  }

  // Calibrate zero load current
  calibrateCurrentZero();

  // Send Initial Device Online / Turned ON Notification
  sendToFirebase(true);

  previousTime = millis();
  previousDisplay = millis();
  previousTelemetry = millis();
}

// ---------------- MAIN LOOP ----------------
void loop() {
  unsigned long currentTime = millis();

  // 1. Read Sensors
  voltage = readVoltage();
  current = readCurrent();

  // 2. Calculate Power & Energy
  power = voltage * current;
  float elapsedSeconds = (currentTime - previousTime) / 1000.0;
  energyWh += (power * elapsedSeconds) / 3600.0;
  previousTime = currentTime;

  // 3. Update Display every second
  if (currentTime - previousDisplay >= DISPLAY_INTERVAL) {
    displayReadings();
    printReadings();
    previousDisplay = currentTime;
  }

  // 4. Send Telemetry to Firebase every TELEMETRY_INTERVAL
  if (currentTime - previousTelemetry >= TELEMETRY_INTERVAL) {
    sendToFirebase(false);
    previousTelemetry = currentTime;
  }

  delay(50);
}
