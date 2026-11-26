// ==========================================================================
// VoltGuard AI™ Enterprise - Auth-Gated Real-Time Firestore Engine
// ==========================================================================

let db = null;
let currentUser = null;
let userDevices = []; // Array of { id: string, name: string }
let activeDeviceId = null;

let userDocUnsub = null;
let deviceDocUnsub = null;

let currentBudgetINR = 2800.0;
let currentTariffINR = 7.85;
const CEA_CO2_FACTOR = 0.82; // 0.82 kg CO2 / kWh (India CEA Grid Factor)

let forecastChart = null;
let liveStreamChart = null;
let chartsInitialized = false;

// Real-time Telemetry State (populated strictly from Firestore)
let currentTelemetry = {
  hasData: false,
  voltage: 0,
  current: 0,
  power: 0,
  energy_kwh: 0,
  is_overload: false,
  timestamp: "--",
  boot_timestamp: "--"
};

// 24-Hour Diurnal Factors (used only when Render backend is cold-starting/unreachable)
const DIURNAL_FACTORS = [
  0.35, 0.28, 0.25, 0.22, 0.26, 0.40,
  0.75, 1.25, 1.40, 1.15, 0.90, 0.85,
  0.95, 0.88, 0.82, 0.80, 0.90, 1.10,
  1.50, 1.65, 1.55, 1.30, 0.95, 0.60
];

// Indian Rupee Currency Formatter
const formatINR = (val) => {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(val || 0);
};

// Indian Electricity Board Tiered Slab Calculation
function calculateIndianSlabBill(units) {
  if (!units || units <= 0) return 0;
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

// ==========================================================================
// Firebase Initialization & Strict Auth Gate
// ==========================================================================
window.addEventListener("load", () => {
  initFirebaseAndAuth();
  if ("Notification" in window && Notification.permission === "granted") {
    const label = document.getElementById("notify-perm-label");
    if (label) label.innerText = "Alerts On";
  }
});

function initFirebaseAndAuth() {
  if (typeof firebase === "undefined" || !firebase.auth || !firebase.firestore) {
    document.getElementById("auth-status-msg").innerText = "Firebase SDK failed to load. Check network connection.";
    return;
  }

  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(firebaseConfig);
    }
    db = firebase.firestore();

    firebase.auth().onAuthStateChanged((user) => {
      currentUser = user;
      handleAuthStateChanged(user);
    });
  } catch (e) {
    console.error("Firebase init error:", e);
    document.getElementById("auth-status-msg").innerText = "Auth initialization error: " + e.message;
  }
}

function handleAuthStateChanged(user) {
  const loginScreen = document.getElementById("login-screen");
  const dashboard = document.getElementById("dashboard-viewport");
  const statusMsg = document.getElementById("auth-status-msg");

  if (!user) {
    // User is signed out: tear down listeners, hide dashboard, show login
    cleanupFirestoreListeners();
    userDevices = [];
    activeDeviceId = null;
    resetTelemetryUI();

    if (dashboard) dashboard.style.display = "none";
    if (loginScreen) loginScreen.style.display = "flex";
    if (statusMsg) statusMsg.innerText = "Sign in with Google to access your private energy meters.";
    return;
  }

  // User is authenticated
  if (loginScreen) loginScreen.style.display = "none";
  if (dashboard) dashboard.style.display = "flex";

  document.getElementById("user-name").innerText = user.displayName || "User";
  document.getElementById("user-email").innerText = user.email || "";
  if (user.photoURL) {
    document.getElementById("user-avatar").src = user.photoURL;
  }

  if (!chartsInitialized) {
    setupCharts();
    chartsInitialized = true;
  }

  subscribeToUserProfile(user);
  showToastNotification("Authenticated", `Welcome, ${user.displayName || user.email}`, "info");
}

async function signInWithGoogle() {
  if (typeof firebase === "undefined" || !firebase.auth) return;
  const statusMsg = document.getElementById("auth-status-msg");
  try {
    if (statusMsg) statusMsg.innerText = "Opening Google Sign-In...";
    const provider = new firebase.auth.GoogleAuthProvider();
    await firebase.auth().signInWithPopup(provider);
  } catch (err) {
    console.error("Google Auth error:", err);
    if (err.code === "auth/popup-blocked") {
      // Fallback to redirect on mobile browsers that block popups
      await firebase.auth().signInWithRedirect(new firebase.auth.GoogleAuthProvider());
    } else if (statusMsg) {
      statusMsg.innerText = "Sign-in failed: " + err.message;
    }
  }
}

function signOutUser() {
  if (typeof firebase !== "undefined" && firebase.auth) {
    firebase.auth().signOut();
  }
}

function cleanupFirestoreListeners() {
  if (userDocUnsub) {
    userDocUnsub();
    userDocUnsub = null;
  }
  if (deviceDocUnsub) {
    deviceDocUnsub();
    deviceDocUnsub = null;
  }
}

// ==========================================================================
// Per-User Profile & Device Registry (users/{uid})
// ==========================================================================
function subscribeToUserProfile(user) {
  if (userDocUnsub) userDocUnsub();

  const userRef = db.collection("users").doc(user.uid);
  userDocUnsub = userRef.onSnapshot(async (snap) => {
    if (!snap.exists) {
      // Create initial user profile on first login (empty devices list)
      await userRef.set({
        name: user.displayName || "User",
        email: user.email || "",
        devices: [],
        monthlyBudget: 2800,
        baseTariff: 7.85,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      return;
    }

    const data = snap.data() || {};
    userDevices = Array.isArray(data.devices) ? data.devices : [];

    if (typeof data.monthlyBudget === "number" && data.monthlyBudget > 0) {
      currentBudgetINR = data.monthlyBudget;
      document.getElementById("inp-budget").value = currentBudgetINR;
    }
    if (typeof data.baseTariff === "number" && data.baseTariff > 0) {
      currentTariffINR = data.baseTariff;
      document.getElementById("inp-tariff").value = currentTariffINR;
    }

    renderDeviceSelector();
  }, (err) => {
    console.error("User profile listener error:", err);
    showToastNotification("Firestore Error", err.message, "critical");
  });
}

function renderDeviceSelector() {
  const selector = document.getElementById("device-selector");
  const noDeviceBanner = document.getElementById("no-device-banner");
  const removeBtn = document.getElementById("btn-remove-device");

  selector.innerHTML = "";

  if (userDevices.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No devices linked";
    selector.appendChild(opt);

    noDeviceBanner.style.display = "block";
    removeBtn.style.display = "none";
    activeDeviceId = null;

    if (deviceDocUnsub) {
      deviceDocUnsub();
      deviceDocUnsub = null;
    }
    resetTelemetryUI();
    renderNoDeviceAlert();
    return;
  }

  noDeviceBanner.style.display = "none";
  removeBtn.style.display = "inline-flex";

  userDevices.forEach((dev) => {
    const opt = document.createElement("option");
    opt.value = dev.id;
    opt.textContent = `${dev.name} (${dev.id})`;
    selector.appendChild(opt);
  });

  // Preserve activeDeviceId if still in user's list, otherwise select first
  const stillExists = userDevices.some((d) => d.id === activeDeviceId);
  if (!stillExists) {
    activeDeviceId = userDevices[0].id;
  }
  selector.value = activeDeviceId;
  subscribeToDevice(activeDeviceId);
}

function switchDevice(deviceId) {
  if (!deviceId || deviceId === activeDeviceId) return;
  activeDeviceId = deviceId;

  // Clear oscilloscope history for the new device
  if (liveStreamChart) {
    liveStreamChart.data.labels = [];
    liveStreamChart.data.datasets[0].data = [];
    liveStreamChart.update();
  }

  subscribeToDevice(deviceId);
}

function openAddDeviceModal() {
  document.getElementById("new-device-id").value = "";
  document.getElementById("new-device-name").value = "";
  document.getElementById("add-device-modal").style.display = "flex";
}

function closeAddDeviceModal() {
  document.getElementById("add-device-modal").style.display = "none";
}

async function handleAddDeviceSubmit(event) {
  event.preventDefault();
  if (!currentUser || !db) return;

  const deviceId = document.getElementById("new-device-id").value.trim();
  const deviceName = document.getElementById("new-device-name").value.trim();

  if (!/^[A-Za-z0-9_-]{3,40}$/.test(deviceId)) {
    alert("Device ID must be 3-40 characters (letters, numbers, underscores, or hyphens).");
    return;
  }

  if (userDevices.some((d) => d.id === deviceId)) {
    showToastNotification("Duplicate Device", `Device '${deviceId}' is already in your account.`, "warning");
    closeAddDeviceModal();
    switchDevice(deviceId);
    document.getElementById("device-selector").value = deviceId;
    return;
  }

  const saveBtn = document.getElementById("btn-save-device");
  saveBtn.disabled = true;
  saveBtn.innerText = "Saving...";

  try {
    const updatedDevices = [
      ...userDevices,
      { id: deviceId, name: deviceName, addedAt: new Date().toISOString() }
    ];

    await db.collection("users").doc(currentUser.uid).set({
      devices: updatedDevices
    }, { merge: true });

    activeDeviceId = deviceId;
    closeAddDeviceModal();
    showToastNotification("Device Added", `Linked '${deviceName}' (${deviceId}) to your account.`, "info");
  } catch (err) {
    console.error("Failed to add device:", err);
    alert("Could not save device: " + err.message);
  } finally {
    saveBtn.disabled = false;
    saveBtn.innerText = "Save & Connect";
  }
}

async function removeCurrentDevice() {
  if (!currentUser || !db || !activeDeviceId) return;
  const dev = userDevices.find((d) => d.id === activeDeviceId);
  const label = dev ? `${dev.name} (${dev.id})` : activeDeviceId;

  if (!confirm(`Remove ${label} from your dashboard?`)) return;

  try {
    const updatedDevices = userDevices.filter((d) => d.id !== activeDeviceId);
    await db.collection("users").doc(currentUser.uid).set({
      devices: updatedDevices
    }, { merge: true });
    showToastNotification("Device Removed", `${label} unlinked from your account.`, "info");
  } catch (err) {
    console.error("Error removing device:", err);
    alert("Failed to remove device: " + err.message);
  }
}

// ==========================================================================
// Real-Time Device Telemetry Listener (devices/{deviceId})
// ==========================================================================
function subscribeToDevice(deviceId) {
  if (deviceDocUnsub) {
    deviceDocUnsub();
    deviceDocUnsub = null;
  }
  if (!deviceId || !db) return;

  const deviceRef = db.collection("devices").doc(deviceId);
  deviceDocUnsub = deviceRef.onSnapshot((doc) => {
    if (!doc.exists) {
      resetTelemetryUI();
      setDeviceStatusBadge("waiting");
      renderWaitingForDeviceAlert(deviceId);
      return;
    }

    const f = doc.data() || {};
    currentTelemetry = {
      hasData: true,
      voltage: parseFloat(f.voltage) || 0,
      current: parseFloat(f.current) || 0,
      power: parseFloat(f.power) || ((parseFloat(f.voltage) || 0) * (parseFloat(f.current) || 0)),
      energy_kwh: parseFloat(f.energy_kwh) || 0,
      is_overload: Boolean(f.is_overload) || (parseFloat(f.current) > 4.0),
      timestamp: f.timestamp || new Date().toLocaleTimeString(),
      boot_timestamp: f.boot_time || f.timestamp || new Date().toLocaleTimeString()
    };

    document.getElementById("boot-time-str").innerText = currentTelemetry.timestamp;
    renderTelemetry(currentTelemetry);
    updateMonthlyProjections();
    generatePredictions(currentTelemetry.current, currentTelemetry.voltage);
  }, (err) => {
    console.error("Device listener error:", err);
    setDeviceStatusBadge("waiting");
    showToastNotification("Telemetry Error", err.message, "critical");
  });
}

function resetTelemetryUI() {
  currentTelemetry = {
    hasData: false,
    voltage: 0,
    current: 0,
    power: 0,
    energy_kwh: 0,
    is_overload: false,
    timestamp: "--",
    boot_timestamp: "--"
  };

  document.getElementById("live-voltage").innerHTML = `-- <span>V</span>`;
  document.getElementById("live-current").innerHTML = `-- <span>A</span>`;
  document.getElementById("live-power").innerHTML = `-- <span>W</span>`;
  document.getElementById("kpi-mtd-cost").innerText = "₹0.00";
  document.getElementById("kpi-mtd-kwh").innerText = "0.000 Units";
  document.getElementById("boot-time-str").innerText = "--";

  document.getElementById("eom-bill").innerText = "₹0.00";
  document.getElementById("eom-kwh").innerText = "0.0 Units";
  document.getElementById("next-month-bill").innerText = "₹0.00";
  document.getElementById("next-month-kwh").innerText = "0.0 Units";
  document.getElementById("curr-daily-burn").innerText = "₹0.00/day";
  document.getElementById("safe-daily-limit").innerText = "₹0.00/day";
  document.getElementById("co2-metric").innerText = "0.0 kg CO₂e";
  document.getElementById("budget-progress-bar").style.width = "0%";
  document.getElementById("budget-pct-text").innerText = `0% of ${formatINR(currentBudgetINR)} used`;
  document.getElementById("peak-amp-fc").innerText = "-- A";
  document.getElementById("peak-watt-fc").innerText = "-- W";

  if (forecastChart) {
    forecastChart.data.labels = [];
    forecastChart.data.datasets[0].data = [];
    forecastChart.data.datasets[1].data = [];
    forecastChart.update();
  }
  if (liveStreamChart) {
    liveStreamChart.data.labels = [];
    liveStreamChart.data.datasets[0].data = [];
    liveStreamChart.update();
  }
}

function setDeviceStatusBadge(state) {
  const badge = document.getElementById("device-status-badge");
  if (!badge) return;

  if (state === "overload") {
    badge.style.background = "rgba(244, 63, 94, 0.2)";
    badge.style.borderColor = "rgba(244, 63, 94, 0.45)";
    badge.style.color = "#f43f5e";
    badge.innerHTML = `<span class="pulse-dot" style="background: #f43f5e; box-shadow: 0 0 10px #f43f5e;"></span> OVERLOAD`;
  } else if (state === "live") {
    badge.style.background = "rgba(16, 185, 129, 0.12)";
    badge.style.borderColor = "rgba(16, 185, 129, 0.3)";
    badge.style.color = "#34d399";
    badge.innerHTML = `<span class="pulse-dot"></span> LIVE`;
  } else {
    badge.style.background = "rgba(245, 158, 11, 0.12)";
    badge.style.borderColor = "rgba(245, 158, 11, 0.35)";
    badge.style.color = "#fbbf24";
    badge.innerHTML = `<span class="pulse-dot" style="background: #f59e0b; box-shadow: 0 0 10px #f59e0b;"></span> WAITING`;
  }
}

// ==========================================================================
// Chart.js Setup & Rendering
// ==========================================================================
function setupCharts() {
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
          pointRadius: 2.5,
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
        x: { grid: { color: "rgba(255,255,255,0.05)" }, ticks: { color: "#94a3b8", maxTicksLimit: 8 } },
        yAmps: {
          type: "linear",
          position: "left",
          title: { display: true, text: "Amps", color: "#38bdf8", font: { weight: "bold" } },
          grid: { color: "rgba(255,255,255,0.06)" },
          ticks: { color: "#94a3b8" }
        },
        yWatts: {
          type: "linear",
          position: "right",
          title: { display: true, text: "Watts", color: "#818cf8", font: { weight: "bold" } },
          grid: { drawOnChartArea: false },
          ticks: { color: "#94a3b8" }
        }
      },
      plugins: {
        legend: { labels: { color: "#f8fafc", font: { size: 11, weight: 600 } } }
      }
    }
  });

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
        x: { grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#94a3b8", maxTicksLimit: 8 } },
        y: { grid: { color: "rgba(255,255,255,0.06)" }, ticks: { color: "#94a3b8" } }
      },
      plugins: {
        legend: { labels: { color: "#f8fafc", font: { size: 11 } } }
      }
    }
  });
}

// 24-Hour AI Prediction Generator (Render Backend with Client Fallback)
async function generatePredictions(currentAmps, currentVoltage) {
  if (!forecastChart) return;

  if (firebaseConfig && firebaseConfig.renderBackendUrl) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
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
          const labels = data.forecast_24h.map((f) => `${f.step} (${f.time})`);
          const ampData = data.forecast_24h.map((f) => f.predicted_amps);
          const wattData = data.forecast_24h.map((f) => f.predicted_watts);

          forecastChart.data.labels = labels;
          forecastChart.data.datasets[0].data = ampData;
          forecastChart.data.datasets[1].data = wattData;
          forecastChart.update();

          const maxAmp = Math.max(...ampData);
          const maxWatt = Math.max(...wattData);
          document.getElementById("peak-amp-fc").innerText = `${maxAmp.toFixed(2)} A`;
          document.getElementById("peak-watt-fc").innerText = `${maxWatt.toFixed(1)} W`;
          return;
        }
      }
    } catch (e) {
      console.warn("Render backend unreachable/timed out; using client-side AI fallback.");
    }
  }

  // Client-Side AI Fallback
  const now = new Date();
  const currentHour = now.getHours();
  const baseScale = Math.max(0.05, currentAmps) / Math.max(0.1, DIURNAL_FACTORS[currentHour]);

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

  const nextMonthUnits = projectedEomUnits * 1.05;
  const nextMonthBillINR = calculateIndianSlabBill(nextMonthUnits);

  const co2Kg = mtdUnits * CEA_CO2_FACTOR;

  let slabBadge = "Slab 1 (0-100 Units)";
  if (mtdUnits > 200) slabBadge = "Slab 3 (> 200 Units)";
  else if (mtdUnits > 100) slabBadge = "Slab 2 (101-200 Units)";
  document.getElementById("active-slab-badge").innerText = slabBadge;

  document.getElementById("kpi-mtd-cost").innerText = formatINR(mtdCostINR);
  document.getElementById("kpi-mtd-kwh").innerText = `${mtdUnits.toFixed(3)} Units`;
  document.getElementById("eom-bill").innerText = formatINR(projectedEomBillINR);
  document.getElementById("eom-kwh").innerText = `${projectedEomUnits.toFixed(1)} Units`;
  document.getElementById("next-month-bill").innerText = formatINR(nextMonthBillINR);
  document.getElementById("next-month-kwh").innerText = `${nextMonthUnits.toFixed(1)} Units`;
  document.getElementById("co2-metric").innerText = `${co2Kg.toFixed(2)} kg CO₂e`;

  const pctUsed = Math.min(100, (mtdCostINR / currentBudgetINR) * 100);
  const progressFill = document.getElementById("budget-progress-bar");
  progressFill.style.width = `${pctUsed}%`;

  const isOverBudget = projectedEomBillINR > currentBudgetINR;
  if (isOverBudget) {
    progressFill.classList.add("over-budget");
  } else {
    progressFill.classList.remove("over-budget");
  }

  document.getElementById("budget-pct-text").innerText = `${pctUsed.toFixed(1)}% of ${formatINR(currentBudgetINR)} used`;
  document.getElementById("days-left-text").innerText = `${daysRemaining} days left`;

  const safeDailyBudgetINR = daysRemaining > 0 ? (currentBudgetINR - mtdCostINR) / daysRemaining : 0.0;
  document.getElementById("safe-daily-limit").innerText = `${formatINR(Math.max(0, safeDailyBudgetINR))}/day`;
  document.getElementById("curr-daily-burn").innerText = `${formatINR(mtdCostINR / Math.max(1, currentDay))}/day`;

  updateAlertsList(isOverBudget, projectedEomBillINR, currentTelemetry.is_overload);
}

// ==========================================================================
// Real Alerts & Audit Stream
// ==========================================================================
function renderNoDeviceAlert() {
  const container = document.getElementById("alerts-container");
  container.innerHTML = `<div class="alert-card info"><span>📡</span><div><strong>NO DEVICE LINKED:</strong> Click <strong>+ Add Device</strong> above and enter your ESP32 <code>DEVICE_ID</code> to stream live telemetry.</div></div>`;
}

function renderWaitingForDeviceAlert(deviceId) {
  const container = document.getElementById("alerts-container");
  container.innerHTML = `<div class="alert-card warning"><span>⏳</span><div><strong>WAITING FOR HARDWARE:</strong> Listening to Firestore <code>devices/${deviceId}</code>. Power on your ESP32 with Wi-Fi to see live readings.</div></div>`;
}

function updateAlertsList(isOverBudget, projectedEomBillINR, isOverload) {
  const container = document.getElementById("alerts-container");
  container.innerHTML = "";

  if (isOverload) {
    const el = document.createElement("div");
    el.className = "alert-card critical";
    el.innerHTML = `<span>🚨</span><div><strong>LOAD SPIKE / OVERLOAD ALERT:</strong> Real-time current exceeded safe threshold (>4.0A) on <strong>${activeDeviceId}</strong>.</div>`;
    container.appendChild(el);
    triggerSystemNotification("OVERLOAD SPIKE ALERT", `Device ${activeDeviceId} exceeded 4.0A!`, "critical");
  }

  if (isOverBudget) {
    const el = document.createElement("div");
    el.className = "alert-card warning";
    el.innerHTML = `<span>⚠️</span><div><strong>TARIFF SLAB BUDGET ALERT:</strong> Projected monthly bill of <strong>${formatINR(projectedEomBillINR)}</strong> exceeds your <strong>${formatINR(currentBudgetINR)}</strong> ceiling.</div>`;
    container.appendChild(el);
    triggerSystemNotification("BUDGET CEILING BREACH", `Projected bill of ${formatINR(projectedEomBillINR)} exceeds your budget.`, "warning");
  }

  const bootEl = document.createElement("div");
  bootEl.className = "alert-card info";
  bootEl.innerHTML = `<span>🟢</span><div><strong>FIRESTORE LIVE STREAM:</strong> Device <strong>${activeDeviceId}</strong> synced at ${currentTelemetry.timestamp} (${currentTelemetry.voltage.toFixed(1)}V, ${currentTelemetry.current.toFixed(2)}A).</div>`;
  container.appendChild(bootEl);
}

// Render Live Telemetry to KPIs and Oscilloscope
function renderTelemetry(data) {
  document.getElementById("live-voltage").innerHTML = `${data.voltage.toFixed(1)} <span>V</span>`;
  document.getElementById("live-current").innerHTML = `${data.current.toFixed(2)} <span>A</span>`;
  document.getElementById("live-power").innerHTML = `${data.power.toFixed(1)} <span>W</span>`;

  setDeviceStatusBadge(data.is_overload ? "overload" : "live");

  if (liveStreamChart) {
    const nowStr = new Date().toLocaleTimeString();
    liveStreamChart.data.labels.push(nowStr);
    liveStreamChart.data.datasets[0].data.push(data.power);

    if (liveStreamChart.data.labels.length > 20) {
      liveStreamChart.data.labels.shift();
      liveStreamChart.data.datasets[0].data.shift();
    }
    liveStreamChart.update();
  }
}

// Budget Input Change Handler (Persists to Firestore users/{uid})
async function updateBudgetConfig() {
  const bInput = parseFloat(document.getElementById("inp-budget").value);
  const tInput = parseFloat(document.getElementById("inp-tariff").value);
  if (!isNaN(bInput) && bInput > 0) currentBudgetINR = bInput;
  if (!isNaN(tInput) && tInput > 0) currentTariffINR = tInput;

  if (currentTelemetry.hasData) {
    updateMonthlyProjections();
  }

  if (currentUser && db) {
    try {
      await db.collection("users").doc(currentUser.uid).set({
        monthlyBudget: currentBudgetINR,
        baseTariff: currentTariffINR
      }, { merge: true });
    } catch (e) {
      console.warn("Could not persist budget config:", e);
    }
  }
}

// ==========================================================================
// Multi-Window View Controller
// ==========================================================================
function switchViewMode(mode, btnEl) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  if (btnEl) btnEl.classList.add("active");

  const winForecast = document.getElementById("win-forecast");
  const winBudget = document.getElementById("win-budget");
  const winTelemetry = document.getElementById("win-telemetry");
  const winAlerts = document.getElementById("win-alerts");

  [winForecast, winBudget, winTelemetry, winAlerts].forEach((w) => {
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
    winForecast.className = "window-panel col-8";
    winBudget.className = "window-panel col-4";
    winTelemetry.className = "window-panel col-6";
    winAlerts.className = "window-panel col-6";
  }
}

function toggleMaximize(panelId) {
  const panel = document.getElementById(panelId);
  panel.classList.toggle("maximized");
}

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

// ==========================================================================
// Web Audio Synthesizer & Desktop Push Notifications Engine
// ==========================================================================
let lastNotificationTime = 0;

function playAudioChime(type) {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (type === "critical") {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(440, audioCtx.currentTime + 0.3);
      gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
    } else {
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
      if (label) label.innerText = "Alerts On";
      showToastNotification("Notifications Enabled", "You will receive alerts for load spikes & budget limits.", "info");
      playAudioChime("info");
    } else {
      if (label) label.innerText = "Alerts Off";
    }
  });
}

function triggerSystemNotification(title, message, severity = "info") {
  const now = Date.now();
  if (now - lastNotificationTime < 45000 && severity !== "critical") return;
  lastNotificationTime = now;

  playAudioChime(severity);
  showToastNotification(title, message, severity);

  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(`VoltGuard AI: ${title}`, {
        body: message,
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

  toast.className = `toast-notification ${severity === "critical" ? "toast-danger" : ""}`;
  toast.innerHTML = `
    <span style="font-size: 1.3rem;">${severity === "critical" ? "🚨" : "⚡"}</span>
    <div>
      <strong style="color: #fff; font-size: 0.88rem; display: block;">${title}</strong>
      <span style="color: #cbd5e1; font-size: 0.8rem;">${message}</span>
    </div>
  `;

  setTimeout(() => {
    const el = document.getElementById("active-toast-alert");
    if (el) el.remove();
  }, 6000);
}
