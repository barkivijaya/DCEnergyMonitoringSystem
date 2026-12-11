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
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <time.h>

// ---------------- WI-FI & FIREBASE / FIRESTORE CREDENTIALS ----------------
// Optional fallback Wi-Fi credentials (or leave empty to configure via AP at 192.168.4.1)
const char* DEFAULT_WIFI_SSID     = "";
const char* DEFAULT_WIFI_PASSWORD = "";
const char* AP_SETUP_PASSWORD     = "voltguard123";

// Target Google Cloud Firestore Project: dcengsys
const char* FIRESTORE_PROJECT_ID = "dcengsys";

// Hold BOOT button (GPIO 0) for 2 seconds to open Wi-Fi AP setup anytime
const int CONFIG_BUTTON_PIN = 0;
const unsigned long CONFIG_HOLD_MS = 2000;
const byte DNS_PORT = 53;

Preferences prefs;
WebServer apServer(80);
DNSServer dnsServer;

bool apModeActive = false;
unsigned long buttonPressStartMs = 0;
String cfgWifiSsid;
String cfgWifiPass;
String hardwareDeviceId;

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

  // 1. Update Live Telemetry in Cloud Firestore: devices/<hardwareDeviceId>
  String url = "https://firestore.googleapis.com/v1/projects/" + String(FIRESTORE_PROJECT_ID) + "/databases/(default)/documents/devices/" + hardwareDeviceId;

  if (https.begin(client, url)) {
    https.addHeader("Content-Type", "application/json");

    // Format Firestore typed fields (doubleValue, stringValue, booleanValue)
    String jsonPayload = "{\"fields\":{";
    jsonPayload += "\"device_id\":{\"stringValue\":\"" + hardwareDeviceId + "\"},";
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
    String logUrl = "https://firestore.googleapis.com/v1/projects/" + String(FIRESTORE_PROJECT_ID) + "/databases/(default)/documents/devices/" + hardwareDeviceId + "/sessions";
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

// ---------------- HARDWARE UID & AP WI-FI SETUP ----------------
String sanitizeIdToken(const String& raw) {
  String out;
  out.reserve(raw.length());
  for (size_t i = 0; i < raw.length(); i++) {
    char c = raw.charAt(i);
    if (isalnum((unsigned char)c) || c == '-' || c == '_') out += c;
    else if (c == ' ') out += '-';
  }
  return out;
}

void initHardwareDeviceId() {
  String chipModel = sanitizeIdToken(String(ESP.getChipModel()));
  if (chipModel.length() == 0) chipModel = "ESP32";
  uint8_t chipRev = ESP.getChipRevision();
  uint64_t efuseMac = ESP.getEfuseMac();
  char macHex[13];
  snprintf(macHex, sizeof(macHex), "%04X%08X", (uint16_t)(efuseMac >> 32), (uint32_t)efuseMac);

  hardwareDeviceId = chipModel + "-R" + String(chipRev) + "-" + String(macHex);
  if (hardwareDeviceId.length() > 40) {
    hardwareDeviceId = hardwareDeviceId.substring(0, 40);
  }
}

String htmlEscape(const String& s) {
  String out;
  out.reserve(s.length() + 12);
  for (size_t i = 0; i < s.length(); i++) {
    char c = s.charAt(i);
    if (c == '&') out += "&amp;";
    else if (c == '<') out += "&lt;";
    else if (c == '>') out += "&gt;";
    else if (c == '"') out += "&quot;";
    else out += c;
  }
  return out;
}

void loadWifiConfig() {
  prefs.begin("voltguard", true);
  cfgWifiSsid = prefs.getString("wifi_ssid", DEFAULT_WIFI_SSID);
  cfgWifiPass = prefs.getString("wifi_pass", DEFAULT_WIFI_PASSWORD);
  prefs.end();
}

void saveWifiConfig(const String& ssid, const String& pass) {
  prefs.begin("voltguard", false);
  prefs.putString("wifi_ssid", ssid);
  prefs.putString("wifi_pass", pass);
  prefs.end();
}

void handleApRoot() {
  String page = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
    "<title>VoltGuard Wi-Fi Setup</title>"
    "<style>body{font-family:sans-serif;max-width:400px;margin:24px auto;padding:0 16px;background:#0f172a;color:#e2e8f0;}"
    "input{width:100%;padding:10px;margin:6px 0 14px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;}"
    "button{width:100%;padding:12px;border:0;border-radius:8px;background:#38bdf8;color:#0f172a;font-weight:700;font-size:16px;cursor:pointer;}"
    ".meta{background:#1e293b;padding:10px 12px;border-radius:8px;margin-bottom:16px;font-size:13px;word-break:break-all;}</style></head><body>"
    "<h2>VoltGuard Wi-Fi Setup</h2>"
    "<div class='meta'><strong>Unique Device UID:</strong><br>" + htmlEscape(hardwareDeviceId) + "</div>"
    "<form method='POST' action='/save'>"
    "<label>Wi-Fi SSID</label><input name='ssid' value='" + htmlEscape(cfgWifiSsid) + "' required>"
    "<label>Wi-Fi Password</label><input name='pass' type='password' placeholder='Enter Wi-Fi password'>"
    "<button type='submit'>Save &amp; Connect</button>"
    "</form></body></html>";
  apServer.send(200, "text/html", page);
}

void handleApSave() {
  String newSsid = apServer.arg("ssid");
  String newPass = apServer.arg("pass");
  newSsid.trim();
  if (newPass.length() == 0) newPass = cfgWifiPass;
  saveWifiConfig(newSsid, newPass);

  apServer.send(
    200,
    "text/html",
    "<html><body style='font-family:sans-serif;background:#0f172a;color:#e2e8f0;padding:24px;'>"
    "<h3>Saved!</h3><p>Rebooting ESP32 and connecting to Wi-Fi...</p></body></html>"
  );
  delay(1000);
  ESP.restart();
}

void handleApCaptiveRedirect() {
  apServer.sendHeader("Location", "http://" + WiFi.softAPIP().toString() + "/", true);
  apServer.send(302, "text/plain", "");
}

void startApPortal() {
  if (apModeActive) return;
  apModeActive = true;

  String apSsid = "VoltGuard-" + hardwareDeviceId.substring(max(0, (int)hardwareDeviceId.length() - 4));
  WiFi.mode(WIFI_AP_STA);
  if (strlen(AP_SETUP_PASSWORD) >= 8) {
    WiFi.softAP(apSsid.c_str(), AP_SETUP_PASSWORD);
  } else {
    WiFi.softAP(apSsid.c_str());
  }

  dnsServer.start(DNS_PORT, "*", WiFi.softAPIP());
  apServer.on("/", HTTP_GET, handleApRoot);
  apServer.on("/save", HTTP_POST, handleApSave);
  apServer.onNotFound(handleApCaptiveRedirect);
  apServer.begin();

  Serial.println("\n[AP] Captive portal active. Connect to: " + apSsid);
  Serial.println("[AP] Open http://dcmonitor.local or http://" + WiFi.softAPIP().toString());
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("AP:" + apSsid.substring(0, 13));
  lcd.setCursor(0, 1);
  lcd.print(WiFi.softAPIP());
}

void checkConfigButton() {
  if (digitalRead(CONFIG_BUTTON_PIN) == LOW) {
    if (buttonPressStartMs == 0) buttonPressStartMs = millis();
    else if (!apModeActive && (millis() - buttonPressStartMs >= CONFIG_HOLD_MS)) {
      startApPortal();
    }
  } else {
    buttonPressStartMs = 0;
  }
}

// ---------------- SETUP ----------------
void setup() {
  Serial.begin(115200);
  pinMode(CONFIG_BUTTON_PIN, INPUT_PULLUP);
  pinMode(ALERT_LED_PIN, OUTPUT);
  digitalWrite(ALERT_LED_PIN, LOW);

  initHardwareDeviceId();
  loadWifiConfig();
  Serial.println("\n[DEVICE] Unique Hardware UID: " + hardwareDeviceId);

  analogReadResolution(12);
  analogSetPinAttenuation(VOLTAGE_PIN, ADC_11db);
  analogSetPinAttenuation(CURRENT_PIN, ADC_11db);

  Wire.begin(21, 22);
  lcd.init();
  lcd.backlight();

  lcd.setCursor(0, 0);
  lcd.print("ESP32 SMART LOAD");
  lcd.setCursor(0, 1);
  lcd.print(hardwareDeviceId.substring(max(0, (int)hardwareDeviceId.length() - 16)));
  delay(1500);

  if (cfgWifiSsid.length() == 0) {
    startApPortal();
    return;
  }

  // Initialize Wi-Fi
  Serial.print("Connecting to Wi-Fi SSID: ");
  Serial.println(cfgWifiSsid);
  WiFi.mode(WIFI_STA);
  WiFi.begin(cfgWifiSsid.c_str(), cfgWifiPass.c_str());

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
    Serial.println("\n[WIFI] Failed to connect. Opening AP setup portal...");
    startApPortal();
    return;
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
  checkConfigButton();

  if (apModeActive) {
    dnsServer.processNextRequest();
    apServer.handleClient();
    delay(10);
    return;
  }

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
