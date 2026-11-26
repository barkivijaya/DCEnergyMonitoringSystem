// ==========================================================================
// VoltGuard AI™ Enterprise - Core Engine & Multi-Window Manager
// ==========================================================================

// Global State
let currentBudgetINR = 2800.0;
let currentTariffINR = 7.85;
const CEA_CO2_FACTOR = 0.82; // 0.82 kg CO2 / kWh (India CEA Grid Factor)

let forecastChart = null;
let liveStreamChart = null;
let isSimulatorMode = false;
let liveTimer = null;

// Telemetry State (Indian Grid 230V Nominal Single Phase)
let currentTelemetry = {
  voltage: 230.8,
  current: 1.88,
  power: 433.9,
  energy_kwh: 250.30,
  is_online: true,
  is_overload: false,
  timestamp: new Date().toLocaleTimeString(),
  boot_timestamp: "26-Nov-2026 18:04:12"
};

// 24-Hour Diurnal Factors (Kaggle/UCI Household Power Consumption profile)
const DIURNAL_FACTORS = [
  0.35, 0.28, 0.25, 0.22, 0.26, 0.40,
  0.75, 1.25, 1.40, 1.15, 0.90, 0.85,
  0.95, 0.88, 0.82, 0.80, 0.90, 1.10,
  1.50, 1.65, 1.55, 1.30, 0.95, 0.60
];

// Indian Rupee Currency Formatter
const formatINR = (val) => {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2
  }).format(val || 0);
};

// Indian Electricity Board Tiered Slab Calculation
function calculateIndianSlabBill(units) {
  let energyCharge = 0.0;
  if (units <= 100) {
    energyCharge = units * 4.75;
  } else if (units <= 200) {
    energyCharge = (100 * 4.75) + ((units - 100) * 7.25);
  } else {
    energyCharge = (100 * 4.75) + (100 * 7.25) + ((units - 200) * 9.50);
  }
  const fixedMeterCharge = 75.0;
  const subtotal = energyCharge + fixedMeterCharge;
  const dutyTax = subtotal * 0.05; // 5% State electricity duty
  return subtotal + dutyTax;
}

// Initialize on DOM ready
document.addEventListener("DOMContentLoaded", () => {
  setupCharts();
  loadData();
  startLiveStreaming();
  initFirebaseListener();
});

// Setup Chart.js instances
function setupCharts() {
  // 1. AI 24h Load Forecast Chart (Amps & Watts)
  const ctxForecast = document.getElementById("forecastChart").getContext("2d");
  forecastChart = new Chart(ctxForecast, {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          label: "Predicted Current (Amps)",
          data: [],
          borderColor: "#38bdf8",
          backgroundColor: "rgba(56, 189, 248, 0.12)",
          borderWidth: 2.5,
          yAxisID: "yAmps",
          fill: true,
          tension: 0.35,
          pointRadius: 3,
          pointBackgroundColor: "#38bdf8"
        },
        {
          label: "Predicted Active Power (Watts)",
          data: [],
          borderColor: "#818cf8",
          backgroundColor: "transparent",
          borderWidth: 2,
          borderDash: [5, 4],
          yAxisID: "yWatts",
          tension: 0.35,
          pointRadius: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { grid: { color: "rgba(255,255,255,0.05)" }, ticks: { color: "#94a3b8" } },
        yAmps: {
          type: "linear",
          position: "left",
          title: { display: true, text: "Current (Amps)", color: "#38bdf8", font: { weight: "bold" } },
          grid: { color: "rgba(255,255,255,0.06)" },
          ticks: { color: "#94a3b8" }
        },
        yWatts: {
          type: "linear",
          position: "right",
          title: { display: true, text: "Power (Watts)", color: "#818cf8", font: { weight: "bold" } },
          grid: { drawOnChartArea: false },
          ticks: { color: "#94a3b8" }
        }
      },
      plugins: {
        legend: { labels: { color: "#f8fafc", font: { size: 12, weight: 600 } } }
      }
    }
  });

  // 2. Real-Time Oscilloscope Telemetry Chart
  const ctxLive = document.getElementById("liveStreamChart").getContext("2d");
  liveStreamChart = new Chart(ctxLive, {
    type: "line",
    data: {
      labels: [],
      datasets: [{
        label: "Real-time Active Power (Watts)",
        data: [],
        borderColor: "#10b981",
        backgroundColor: "rgba(16, 185, 129, 0.12)",
        borderWidth: 2,
        fill: true,
        tension: 0.25,
        pointRadius: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#94a3b8", maxTicksLimit: 10 } },
        y: { grid: { color: "rgba(255,255,255,0.06)" }, ticks: { color: "#94a3b8" } }
      },
      plugins: {
        legend: { labels: { color: "#f8fafc" } }
      }
    }
  });
}

// 24-Hour AI Prediction Generator (Render Backend with Client-Side Fallback)
async function generatePredictions(currentAmps, currentVoltage) {
  // If Render Backend URL is configured, try calling it
  if (firebaseConfig && firebaseConfig.renderBackendUrl) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500); // 2.5s fallback
      const resp = await fetch(`${firebaseConfig.renderBackendUrl}/api/predict`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voltage: currentVoltage,
          current: currentAmps,
          energy_kwh: currentTelemetry.energy_kwh,
          monthly_budget: currentBudgetINR
        }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (resp.ok) {
        const data = await resp.json();
        if (data.forecast_24h && data.forecast_24h.length > 0) {
          const labels = data.forecast_24h.map(f => f.step + " (" + f.time + ")");
          const ampData = data.forecast_24h.map(f => f.predicted_amps);
          const wattData = data.forecast_24h.map(f => f.predicted_watts);

          forecastChart.data.labels = labels;
          forecastChart.data.datasets[0].data = ampData;
          forecastChart.data.datasets[1].data = wattData;
          forecastChart.update();

          const maxAmp = Math.max(...ampData);
          const maxWatt = Math.max(...wattData);
          document.getElementById("peak-amp-fc").innerText = `${maxAmp.toFixed(2)} A (Render)`;
          document.getElementById("peak-watt-fc").innerText = `${maxWatt.toFixed(1)} W`;
          return;
        }
      }
    } catch (e) {
      console.warn("Render backend unreachable or timed out; using client-side AI engine.");
    }
  }

  // Standalone Client-Side AI Engine Fallback
  const now = new Date();
  const currentHour = now.getHours();
  const baseScale = currentAmps / Math.max(0.1, DIURNAL_FACTORS[currentHour]);

  const labels = [];
  const ampData = [];
  const wattData = [];

  for (let h = 1; h <= 24; h++) {
    const fcHour = (currentHour + h) % 24;
    const factor = DIURNAL_FACTORS[fcHour];
    const predAmp = +(baseScale * factor).toFixed(2);
    const predWatt = +(predAmp * currentVoltage).toFixed(1);

    labels.push(`+${h}h (${String(fcHour).padStart(2, "0")}:00)`);
    ampData.push(predAmp);
    wattData.push(predWatt);
  }

  forecastChart.data.labels = labels;
  forecastChart.data.datasets[0].data = ampData;
  forecastChart.data.datasets[1].data = wattData;
  forecastChart.update();

  const maxAmp = Math.max(...ampData);
  const maxWatt = Math.max(...wattData);
  document.getElementById("peak-amp-fc").innerText = `${maxAmp.toFixed(2)} A`;
  document.getElementById("peak-watt-fc").innerText = `${maxWatt.toFixed(1)} W`;
}

// Compute Indian Monthly Projections & Slab Billing
function updateMonthlyProjections() {
  const now = new Date();
  const currentDay = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysRemaining = Math.max(0, daysInMonth - currentDay);

  const mtdUnits = currentTelemetry.energy_kwh;
  const mtdCostINR = calculateIndianSlabBill(mtdUnits);

  const avgDailyUnits = mtdUnits / Math.max(1, currentDay);
  const projectedEomUnits = mtdUnits + (avgDailyUnits * daysRemaining);
  const projectedEomBillINR = calculateIndianSlabBill(projectedEomUnits);

  const nextMonthUnits = projectedEomUnits * 1.05; // seasonal 5% bump
  const nextMonthBillINR = calculateIndianSlabBill(nextMonthUnits);

  // Carbon Footprint in kg CO2
  const co2Kg = mtdUnits * CEA_CO2_FACTOR;

  // Active Slab Determination
  let slabBadge = "Slab 1 (0-100 Units)";
  if (mtdUnits > 200) slabBadge = "Slab 3 (> 200 Units)";
  else if (mtdUnits > 100) slabBadge = "Slab 2 (101-200 Units)";
  document.getElementById("active-slab-badge").innerText = slabBadge;

  // Render to UI
  document.getElementById("kpi-mtd-cost").innerText = formatINR(mtdCostINR);
  document.getElementById("kpi-mtd-kwh").innerText = `${mtdUnits.toFixed(1)} Units`;
  document.getElementById("eom-bill").innerText = formatINR(projectedEomBillINR);
  document.getElementById("eom-kwh").innerText = `${projectedEomUnits.toFixed(1)} Units`;
  document.getElementById("next-month-bill").innerText = formatINR(nextMonthBillINR);
  document.getElementById("next-month-kwh").innerText = `${nextMonthUnits.toFixed(1)} Units`;
  document.getElementById("co2-metric").innerText = `${co2Kg.toFixed(1)} kg CO₂e`;

  // Budget calculations in INR ₹
  const pctUsed = Math.min(100, (mtdCostINR / currentBudgetINR) * 100);
  const progressFill = document.getElementById("budget-progress-bar");
  progressFill.style.width = `${pctUsed}%`;

  const isOverBudget = projectedEomBillINR > currentBudgetINR;
  if (isOverBudget) {
    progressFill.classList.add("over-budget");
  } else {
    progressFill.classList.remove("over-budget");
  }

  document.getElementById("budget-pct-text").innerText = `${pctUsed.toFixed(1)}% of ${formatINR(currentBudgetINR)} budget used`;
  document.getElementById("days-left-text").innerText = `${daysRemaining} days remaining`;

  // Safe Daily Spending Limit
  const safeDailyBudgetINR = daysRemaining > 0 ? (currentBudgetINR - mtdCostINR) / daysRemaining : 0.0;
  document.getElementById("safe-daily-limit").innerText = `${formatINR(Math.max(0, safeDailyBudgetINR))}/day`;
  document.getElementById("curr-daily-burn").innerText = `${formatINR(mtdCostINR / Math.max(1, currentDay))}/day`;

  // Trigger Alerts
  updateAlertsList(isOverBudget, projectedEomBillINR, currentTelemetry.is_overload);
}

// Alert Notification Engine
function updateAlertsList(isOverBudget, projectedEomBillINR, isOverload) {
  const container = document.getElementById("alerts-container");
  container.innerHTML = "";

  if (isOverload) {
    const el = document.createElement("div");
    el.className = "alert-card critical";
    el.innerHTML = `<span>🚨</span><div><strong>LOAD SPIKE / OVERLOAD ALERT:</strong> Real-time power or current exceeded threshold (>4.0A). Inspect domestic heating/motor equipment immediately.</div>`;
    container.appendChild(el);
    triggerSystemNotification("OVERLOAD SPIKE ALERT", "Current exceeded threshold (>4.0A). Power load is surging!", "critical");
  }

  if (isOverBudget) {
    const el = document.createElement("div");
    el.className = "alert-card warning";
    el.innerHTML = `<span>⚠️</span><div><strong>TARIFF SLAB BUDGET ALERT:</strong> Projected monthly bill of <strong>${formatINR(projectedEomBillINR)}</strong> will breach your defined <strong>${formatINR(currentBudgetINR)}</strong> ceiling.</div>`;
    container.appendChild(el);
    triggerSystemNotification("BUDGET CEILING BREACH", `Projected bill of ${formatINR(projectedEomBillINR)} exceeds your defined budget.`, "warning");
  }

  const bootEl = document.createElement("div");
  bootEl.className = "alert-card info";
  bootEl.innerHTML = `<span>🟢</span><div><strong>DEVICE BOOT / SESSION LOG:</strong> Meter esp32_meter_01 connected and telemetry streaming authenticated via Cloud Firestore.</div>`;
  container.appendChild(bootEl);
}

// Render Telemetry
function renderTelemetry(data) {
  document.getElementById("live-voltage").innerHTML = `${data.voltage.toFixed(1)} <span>V</span>`;
  document.getElementById("live-current").innerHTML = `${data.current.toFixed(2)} <span>A</span>`;
  document.getElementById("live-power").innerHTML = `${data.power.toFixed(1)} <span>W</span>`;

  const badge = document.getElementById("device-status-badge");
  if (data.is_overload) {
    badge.style.background = "rgba(244, 63, 94, 0.2)";
    badge.style.color = "#f43f5e";
    badge.innerHTML = `<span class="pulse-dot" style="background: #f43f5e; box-shadow: 0 0 10px #f43f5e;"></span> OVERLOAD ALERT`;
  } else {
    badge.style.background = "rgba(16, 185, 129, 0.12)";
    badge.style.color = "#34d399";
    badge.innerHTML = `<span class="pulse-dot"></span> SYSTEM LIVE`;
  }

  const nowStr = new Date().toLocaleTimeString();
  liveStreamChart.data.labels.push(nowStr);
  liveStreamChart.data.datasets[0].data.push(data.power);

  if (liveStreamChart.data.labels.length > 20) {
    liveStreamChart.data.labels.shift();
    liveStreamChart.data.datasets[0].data.shift();
  }
  liveStreamChart.update();
}

// Live Simulated Jitter Stream
function startLiveStreaming() {
  liveTimer = setInterval(() => {
    if (isSimulatorMode) {
      const noise = (Math.random() - 0.5) * 0.08;
      currentTelemetry.current = Math.max(0.25, +(currentTelemetry.current + noise).toFixed(2));
      currentTelemetry.voltage = +(230.0 + (Math.random() - 0.5) * 2.2).toFixed(1);
      currentTelemetry.power = +(currentTelemetry.voltage * currentTelemetry.current).toFixed(1);
      currentTelemetry.energy_kwh += +(currentTelemetry.power / (1000 * 3600)).toFixed(5);
      currentTelemetry.is_overload = currentTelemetry.power > 750.0 || currentTelemetry.current > 4.0;
      renderTelemetry(currentTelemetry);
    }
  }, 2000);
}

// Budget Input Change Handler
function updateBudgetConfig() {
  const bInput = parseFloat(document.getElementById("inp-budget").value);
  const tInput = parseFloat(document.getElementById("inp-tariff").value);
  if (!isNaN(bInput) && bInput > 0) currentBudgetINR = bInput;
  if (!isNaN(tInput) && tInput > 0) currentTariffINR = tInput;
  updateMonthlyProjections();
}

// Multi-Window View Controller
function switchViewMode(mode) {
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
  event.currentTarget.classList.add("active");

  const winForecast = document.getElementById("win-forecast");
  const winBudget = document.getElementById("win-budget");
  const winTelemetry = document.getElementById("win-telemetry");
  const winAlerts = document.getElementById("win-alerts");

  // Reset spans
  [winForecast, winBudget, winTelemetry, winAlerts].forEach(w => {
    w.style.display = "flex";
    w.classList.remove("col-12");
  });

  if (mode === "forecast") {
    winBudget.style.display = "none";
    winTelemetry.style.display = "none";
    winAlerts.style.display = "none";
    winForecast.classList.add("col-12");
  } else if (mode === "telemetry") {
    winForecast.style.display = "none";
    winBudget.style.display = "none";
    winAlerts.style.display = "none";
    winTelemetry.classList.add("col-12");
  } else if (mode === "financial") {
    winForecast.style.display = "none";
    winTelemetry.style.display = "none";
    winAlerts.style.display = "none";
    winBudget.classList.add("col-12");
  } else {
    // 'all': restore original grid layout
    winForecast.className = "window-panel col-8";
    winBudget.className = "window-panel col-4";
    winTelemetry.className = "window-panel col-6";
    winAlerts.className = "window-panel col-6";
  }
}

// Window Maximize / Restore Toggle
function toggleMaximize(panelId) {
  const panel = document.getElementById(panelId);
  panel.classList.toggle("maximized");
}

// Popout Window Function (for secondary monitors)
function popoutWindow() {
  const win = window.open(
    window.location.href,
    "VoltGuard_SecondaryScreen",
    "width=1100,height=750,menubar=no,toolbar=no,location=no,status=no"
  );
  if (!win) {
    alert("Please allow popups to detach the multi-window panel to your secondary screen.");
  }
}

// Toggle Live Firestore Sync vs Local Simulator
function toggleSimOrLive() {
  isSimulatorMode = !isSimulatorMode;
  const label = document.getElementById("mode-label");
  if (isSimulatorMode) {
    label.innerText = "Simulator (Active)";
    label.style.color = "#f59e0b";
  } else {
    label.innerText = "Firestore Sync";
    label.style.color = "#38bdf8";
  }
}

// Initial Data Load
function loadData() {
  renderTelemetry(currentTelemetry);
  generatePredictions(currentTelemetry.current, currentTelemetry.voltage);
  updateMonthlyProjections();
  document.getElementById("boot-time-str").innerText = currentTelemetry.boot_timestamp;
}

// Cloud Firestore Sync (Project: dcengsys)
async function initFirebaseListener() {
  console.log("VoltGuard AI: Connecting to Cloud Firestore (dcengsys)...");

  async function syncFirestore() {
    if (isSimulatorMode) return;

    try {
      // 1. Live Telemetry
      const resLive = await fetch("https://firestore.googleapis.com/v1/projects/dcengsys/databases/(default)/documents/devices/esp32_meter_01");
      if (resLive.ok) {
        const liveJson = await resLive.json();
        if (liveJson.fields) {
          const f = liveJson.fields;
          if (f.voltage) currentTelemetry.voltage = parseFloat(f.voltage.doubleValue || f.voltage.integerValue);
          if (f.current) currentTelemetry.current = parseFloat(f.current.doubleValue || f.current.integerValue);
          if (f.power) currentTelemetry.power = parseFloat(f.power.doubleValue || f.power.integerValue);
          if (f.energy_kwh) currentTelemetry.energy_kwh = parseFloat(f.energy_kwh.doubleValue || f.energy_kwh.integerValue);
          if (f.boot_time) currentTelemetry.boot_timestamp = f.boot_time.stringValue;
          
          renderTelemetry(currentTelemetry);
          generatePredictions(currentTelemetry.current, currentTelemetry.voltage);
        }
      }

      // 2. Predictions Document
      const resPred = await fetch("https://firestore.googleapis.com/v1/projects/dcengsys/databases/(default)/documents/devices/esp32_meter_01_predictions");
      if (resPred.ok) {
        const predJson = await resPred.json();
        if (predJson.fields) {
          const pf = predJson.fields;
          if (pf.projected_eom_bill) document.getElementById("eom-bill").innerText = formatINR(pf.projected_eom_bill.doubleValue);
          if (pf.projected_eom_kwh) document.getElementById("eom-kwh").innerText = `${pf.projected_eom_kwh.doubleValue.toFixed(1)} Units`;
          if (pf.next_month_bill) document.getElementById("next-month-bill").innerText = formatINR(pf.next_month_bill.doubleValue);
          if (pf.next_month_kwh) document.getElementById("next-month-kwh").innerText = `${pf.next_month_kwh.doubleValue.toFixed(1)} Units`;
          if (pf.safe_daily_cost_limit) document.getElementById("safe-daily-limit").innerText = `${formatINR(pf.safe_daily_cost_limit.doubleValue)}/day`;
        }
      }
    } catch (e) {
      console.warn("Firestore sync warning:", e);
    }
  }

  await syncFirestore();
  setInterval(syncFirestore, 4000);
}


// ==========================================================================
// Google Authentication Engine
// ==========================================================================
let currentUser = null;

function initAuth() {
  if (typeof firebase !== "undefined" && firebase.auth) {
    try {
      if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
      }
      firebase.auth().onAuthStateChanged((user) => {
        currentUser = user;
        updateAuthUI(user);
      });
    } catch (e) {
      console.warn("Firebase Auth init note:", e.message);
    }
  }
}

function updateAuthUI(user) {
  const btnLogin = document.getElementById("btn-google-login");
  const widgetProfile = document.getElementById("user-profile");
  
  if (user) {
    if (btnLogin) btnLogin.style.display = "none";
    if (widgetProfile) {
      widgetProfile.style.display = "flex";
      document.getElementById("user-name").innerText = user.displayName || "Google User";
      document.getElementById("user-email").innerText = user.email || "";
      if (user.photoURL) {
        document.getElementById("user-avatar").src = user.photoURL;
      }
    }
    showToastNotification("Authenticated", `Welcome back, ${user.displayName || 'User'}!`, "info");
  } else {
    if (btnLogin) btnLogin.style.display = "inline-flex";
    if (widgetProfile) widgetProfile.style.display = "none";
  }
}

async function signInWithGoogle() {
  if (typeof firebase !== "undefined" && firebase.auth) {
    try {
      const provider = new firebase.auth.GoogleAuthProvider();
      await firebase.auth().signInWithPopup(provider);
    } catch (err) {
      console.error("Google Auth error:", err);
      // Demo fallback if API key is not yet set in firebase-config.js
      if (err.code === "auth/invalid-api-key" || err.message.includes("API key")) {
        const dummyName = prompt("Firebase Web API Key not set yet in public/firebase-config.js. Enter your name to test logged-in profile:", "Dr. Vijaya");
        if (dummyName) {
          updateAuthUI({
            displayName: dummyName,
            email: "vijaya@dcengsys.com",
            photoURL: "https://lh3.googleusercontent.com/a/default-user"
          });
        }
      } else {
        alert("Sign-in note: " + err.message);
      }
    }
  }
}

function signOutUser() {
  if (typeof firebase !== "undefined" && firebase.auth) {
    firebase.auth().signOut().then(() => updateAuthUI(null)).catch(() => updateAuthUI(null));
  } else {
    updateAuthUI(null);
  }
}

// ==========================================================================
// Web Audio Synthesizer & Desktop Push Notifications Engine
// ==========================================================================
let lastNotificationTime = 0;

// Synthesize professional alert tones without external audio files
function playAudioChime(type) {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (type === "critical") {
      // Urgent two-tone alarm (880Hz -> 440Hz)
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(440, audioCtx.currentTime + 0.3);
      gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
    } else {
      // Pleasant info chime (520Hz -> 660Hz)
      osc.type = "sine";
      osc.frequency.setValueAtTime(520, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(660, audioCtx.currentTime + 0.25);
      gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.3);
    }
  } catch (e) {
    // AudioContext blocked until user interacts with page
  }
}

function requestNotificationPermission() {
  if (!("Notification" in window)) {
    alert("This browser does not support desktop notifications.");
    return;
  }

  Notification.requestPermission().then((permission) => {
    const label = document.getElementById("notify-perm-label");
    if (permission === "granted") {
      if (label) label.innerText = "Alerts Active";
      showToastNotification("Notifications Enabled", "You will now receive desktop alerts for load spikes & budget limits.", "info");
      playAudioChime("info");
    } else {
      if (label) label.innerText = "Alerts Blocked";
    }
  });
}

function triggerSystemNotification(title, message, severity = "info") {
  const now = Date.now();
  // Throttle duplicate notifications to once every 45 seconds
  if (now - lastNotificationTime < 45000 && severity !== "critical") return;
  lastNotificationTime = now;

  // 1. Play Audio Alert
  playAudioChime(severity);

  // 2. Show in-app Toast Notification
  showToastNotification(title, message, severity);

  // 3. Dispatch Native OS Desktop Notification (works when browser tab is in background)
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(`VoltGuard AI: ${title}`, {
        body: message,
        icon: "https://cdn-icons-png.flaticon.com/512/2983/2983802.png",
        tag: title
      });
    } catch (e) {}
  }
}

function showToastNotification(title, message, severity) {
  let toast = document.getElementById("active-toast-alert");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "active-toast-alert";
    document.body.appendChild(toast);
  }

  toast.className = `toast-notification ${severity === 'critical' ? 'toast-danger' : ''}`;
  toast.innerHTML = `
    <span style="font-size: 1.3rem;">${severity === 'critical' ? '🚨' : '⚡'}</span>
    <div>
      <strong style="color: #fff; font-size: 0.88rem; display: block;">${title}</strong>
      <span style="color: #cbd5e1; font-size: 0.8rem;">${message}</span>
    </div>
  `;

  // Auto-dismiss after 6 seconds
  setTimeout(() => {
    if (toast) toast.remove();
  }, 6000);
}

// Attach auth initialization
window.addEventListener("load", () => {
  initAuth();
  if ("Notification" in window && Notification.permission === "granted") {
    const label = document.getElementById("notify-perm-label");
    if (label) label.innerText = "Alerts Active";
  }
});
