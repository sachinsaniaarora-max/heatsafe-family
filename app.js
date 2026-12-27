/* ==========================================================
   HeatSafe Family — Interactive Application Logic
   All state persisted cleanly in localStorage.
   Weather: Open-Meteo API (free, no key) with fallback.
   Map: Leaflet + OpenStreetMap tiles.
   ========================================================== */

const STORAGE_KEY = "heatsafe_family_state_v1";

/* ==================== Supabase Cloud Sync Config ==================== */
const SUPABASE_URL = "https://sxrngzntjqntpryhbzww.supabase.co";
const SUPABASE_KEY = "sb_publishable_jyt8SAmq5FQf9H9-cK-niQ__wu5bh55";
let sb = null;
let supabaseReady = false;

function setSyncStatus(mode, label) {
  const pill = document.getElementById("sync-status-pill");
  if (!pill) return;
  pill.className = `sync-pill sync-${mode}`;
  pill.textContent = label;
}

function initSupabaseClient() {
  if (typeof window.supabase === "undefined" || !SUPABASE_URL || !SUPABASE_KEY) {
    setSyncStatus("local", "Local");
    return null;
  }
  try {
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  } catch (e) {
    console.warn("Supabase init failed:", e);
    setSyncStatus("local", "Local");
    return null;
  }
}

async function syncFromSupabase() {
  if (!sb) return;
  setSyncStatus("syncing", "Syncing…");
  try {
    const [famRes, clRes, ctRes] = await Promise.all([
      sb.from("family_members").select("*").order("updated_at", { ascending: false }),
      sb.from("checklist_items").select("*").order("category", { ascending: true }),
      sb.from("emergency_contacts").select("*").order("created_at", { ascending: false })
    ]);

    if (famRes.error || clRes.error || ctRes.error) {
      throw famRes.error || clRes.error || ctRes.error;
    }

    supabaseReady = true;

    // Family members: seed once if DB empty, otherwise load from cloud
    if (famRes.data.length === 0 && state.family.length > 0) {
      await sb.from("family_members").upsert(
        state.family.map(m => ({
          id: m.id,
          name: m.name,
          role: m.role,
          phone: m.phone || "",
          status: m.status,
          updated_label: m.updatedAt || "Today",
          updated_at: new Date().toISOString()
        }))
      );
    } else if (famRes.data.length > 0) {
      state.family = famRes.data.map(r => ({
        id: r.id,
        name: r.name,
        role: r.role,
        phone: r.phone || "",
        status: r.status,
        updatedAt: r.updated_label || "Today"
      }));
    }

    // Checklist items
    if (clRes.data.length === 0 && state.checklist.length > 0) {
      await sb.from("checklist_items").upsert(
        state.checklist.map(i => ({
          id: i.id,
          category: i.category,
          text: i.text,
          done: Boolean(i.done),
          updated_at: new Date().toISOString()
        }))
      );
    } else if (clRes.data.length > 0) {
      state.checklist = clRes.data.map(r => ({
        id: r.id,
        category: r.category,
        text: r.text,
        done: Boolean(r.done)
      }));
    }

    // Emergency contacts
    if (ctRes.data.length === 0 && state.contacts.length > 0) {
      await sb.from("emergency_contacts").upsert(
        state.contacts.map(c => ({
          id: c.id,
          name: c.name,
          role: c.role || "",
          phone: c.phone
        }))
      );
    } else if (ctRes.data.length > 0) {
      state.contacts = ctRes.data.map(r => ({
        id: r.id,
        name: r.name,
        role: r.role || "",
        phone: r.phone
      }));
    }

    saveState();
    renderChecklist();
    renderFamily();
    renderContacts();
    setSyncStatus("online", "Synced");
    subscribeRealtime();
  } catch (err) {
    console.warn("Supabase sync unavailable (using localStorage):", err?.message || err);
    supabaseReady = false;
    setSyncStatus("local", "Local");
  }
}

function subscribeRealtime() {
  if (!sb || !supabaseReady) return;
  sb.channel("heatsafe-live")
    .on("postgres_changes", { event: "*", schema: "public", table: "family_members" }, () => refreshTable("family_members"))
    .on("postgres_changes", { event: "*", schema: "public", table: "checklist_items" }, () => refreshTable("checklist_items"))
    .on("postgres_changes", { event: "*", schema: "public", table: "emergency_contacts" }, () => refreshTable("emergency_contacts"))
    .subscribe();
}

async function refreshTable(table) {
  if (!sb || !supabaseReady) return;
  try {
    if (table === "family_members") {
      const { data } = await sb.from("family_members").select("*").order("updated_at", { ascending: false });
      if (data) {
        state.family = data.map(r => ({ id: r.id, name: r.name, role: r.role, phone: r.phone || "", status: r.status, updatedAt: r.updated_label || "Today" }));
        saveState();
        renderFamily();
      }
    } else if (table === "checklist_items") {
      const { data } = await sb.from("checklist_items").select("*").order("category", { ascending: true });
      if (data) {
        state.checklist = data.map(r => ({ id: r.id, category: r.category, text: r.text, done: Boolean(r.done) }));
        saveState();
        renderChecklist();
      }
    } else if (table === "emergency_contacts") {
      const { data } = await sb.from("emergency_contacts").select("*").order("created_at", { ascending: false });
      if (data) {
        state.contacts = data.map(r => ({ id: r.id, name: r.name, role: r.role || "", phone: r.phone }));
        saveState();
        renderContacts();
      }
    }
  } catch (e) {
    console.warn("Realtime refresh failed:", e);
  }
}

async function sbUpsert(table, row) {
  if (!sb || !supabaseReady) return;
  try {
    const { error } = await sb.from(table).upsert(row);
    if (error) console.warn(`Supabase upsert ${table}:`, error.message);
  } catch (e) {
    console.warn(`Supabase upsert ${table} failed:`, e);
  }
}

async function sbDelete(table, id) {
  if (!sb || !supabaseReady) return;
  try {
    const { error } = await sb.from(table).delete().eq("id", id);
    if (error) console.warn(`Supabase delete ${table}:`, error.message);
  } catch (e) {
    console.warn(`Supabase delete ${table} failed:`, e);
  }
}

function buildDistrictPlaces(key, name, lat, lon) {
  return [
    { id: `${key}_c1`, name: `${name} District Cooling Centre`, type: "cooling", lat: lat + 0.008, lon: lon + 0.006, note: "AC hall, drinking water & ORS • 9 AM – 8 PM" },
    { id: `${key}_h1`, name: `${name} Civil Hospital Emergency`, type: "hospital", lat: lat - 0.006, lon: lon + 0.010, note: "24/7 Heat Stroke Ward & Emergency" },
    { id: `${key}_w1`, name: `${name} Public Chilled Water Kiosk`, type: "water", lat: lat + 0.004, lon: lon - 0.007, note: "Filtered drinking water point" },
    { id: `${key}_s1`, name: `${name} Community Relief Shelter`, type: "shelter", lat: lat - 0.008, lon: lon - 0.006, note: "Shaded hall, coolers & ORS packets" }
  ];
}

const CITIES = {
  amritsar: { name: "Amritsar, Punjab", short: "Amritsar", lat: 31.6340, lon: 74.8723, fallbackTemp: 41 },
  barnala: { name: "Barnala, Punjab", short: "Barnala", lat: 30.3782, lon: 75.5468, fallbackTemp: 42 },
  bathinda: { name: "Bathinda, Punjab", short: "Bathinda", lat: 30.2110, lon: 74.9455, fallbackTemp: 43 },
  faridkot: { name: "Faridkot, Punjab", short: "Faridkot", lat: 30.6769, lon: 74.7583, fallbackTemp: 42 },
  fatehgarh_sahib: { name: "Fatehgarh Sahib, Punjab", short: "Fatehgarh Sahib", lat: 30.6435, lon: 76.3970, fallbackTemp: 40 },
  fazilka: { name: "Fazilka, Punjab", short: "Fazilka", lat: 30.4036, lon: 74.0280, fallbackTemp: 43 },
  ferozepur: { name: "Ferozepur, Punjab", short: "Ferozepur", lat: 30.9257, lon: 74.6131, fallbackTemp: 42 },
  gurdaspur: { name: "Gurdaspur, Punjab", short: "Gurdaspur", lat: 32.0419, lon: 75.4053, fallbackTemp: 39 },
  hoshiarpur: { name: "Hoshiarpur, Punjab", short: "Hoshiarpur", lat: 31.5143, lon: 75.9115, fallbackTemp: 39 },
  jalandhar: { name: "Jalandhar, Punjab", short: "Jalandhar", lat: 31.3260, lon: 75.5762, fallbackTemp: 41 },
  kapurthala: { name: "Kapurthala, Punjab", short: "Kapurthala", lat: 31.3801, lon: 75.3800, fallbackTemp: 41 },
  ludhiana: { name: "Ludhiana, Punjab", short: "Ludhiana", lat: 30.9010, lon: 75.8573, fallbackTemp: 42 },
  malerkotla: { name: "Malerkotla, Punjab", short: "Malerkotla", lat: 30.5256, lon: 75.8902, fallbackTemp: 42 },
  mansa: { name: "Mansa, Punjab", short: "Mansa", lat: 29.9985, lon: 75.4017, fallbackTemp: 43 },
  moga: { name: "Moga, Punjab", short: "Moga", lat: 30.8165, lon: 75.1717, fallbackTemp: 42 },
  pathankot: { name: "Pathankot, Punjab", short: "Pathankot", lat: 32.2643, lon: 75.6421, fallbackTemp: 38 },
  patiala: { name: "Patiala, Punjab", short: "Patiala", lat: 30.3398, lon: 76.3869, fallbackTemp: 41 },
  rupnagar: { name: "Rupnagar, Punjab", short: "Rupnagar", lat: 30.9661, lon: 76.5331, fallbackTemp: 39 },
  mohali: { name: "SAS Nagar (Mohali), Punjab", short: "Mohali", lat: 30.7046, lon: 76.7179, fallbackTemp: 40 },
  sangrur: { name: "Sangrur, Punjab", short: "Sangrur", lat: 30.2458, lon: 75.8421, fallbackTemp: 42 },
  sbs_nagar: { name: "SBS Nagar (Nawanshahr), Punjab", short: "SBS Nagar", lat: 31.1256, lon: 76.1180, fallbackTemp: 40 },
  muktsar: { name: "Sri Muktsar Sahib, Punjab", short: "Muktsar Sahib", lat: 30.4762, lon: 74.5122, fallbackTemp: 43 },
  tarn_taran: { name: "Tarn Taran, Punjab", short: "Tarn Taran", lat: 31.4519, lon: 74.9278, fallbackTemp: 41 }
};

Object.entries(CITIES).forEach(([key, d]) => {
  d.places = buildDistrictPlaces(key, d.short, d.lat, d.lon);
});

const DEFAULT_DISTRICT = "ludhiana";

const DEFAULT_CHECKLIST = [
  { id: "cl1", category: "Hydration & Kit", text: "Store at least 3 litres of clean drinking water per person daily", done: false },
  { id: "cl2", category: "Hydration & Kit", text: "Keep 6+ WHO ORS packets and lemon/salt ready at home", done: false },
  { id: "cl3", category: "Hydration & Kit", text: "Freeze reusable ice packs & clean cotton towels for rapid cooling", done: false },
  { id: "cl4", category: "Hydration & Kit", text: "Pack a heat kit: thermometer, wide-brim hat, sunscreen, sunglasses", done: false },
  { id: "cl5", category: "Safer Indoor", text: "Cover sunny windows with curtains, blinds, or reflective shades by 11 AM", done: false },
  { id: "cl6", category: "Safer Indoor", text: "Open opposite windows at night for cool cross-ventilation", done: false },
  { id: "cl7", category: "Safer Indoor", text: "Plan cooking for early morning or evening to keep rooms cooler", done: false },
  { id: "cl8", category: "Safer Indoor", text: "Keep backup battery fan, power bank, and torch charged for outages", done: false },
  { id: "cl9", category: "Vulnerable Members", text: "Check medications for elders & store heat-sensitive medicines properly", done: false },
  { id: "cl10", category: "Vulnerable Members", text: "Schedule midday phone check-ins for elders living alone", done: false },
  { id: "cl11", category: "Vulnerable Members", text: "Ensure kids and pets have constant shade and fresh cool water bowls", done: false }
];

const DEFAULT_FAMILY = [
  { id: "fm1", name: "Mom", role: "Adult", phone: "", status: "safe", updatedAt: "Today" },
  { id: "fm2", name: "Dad", role: "Adult", phone: "", status: "safe", updatedAt: "Today" },
  { id: "fm3", name: "Grandparent", role: "Elder (High Risk)", phone: "", status: "check", updatedAt: "Needs check-in" }
];

const DEFAULT_CONTACTS = [
  { id: "ct1", name: "Family Doctor", role: "Medical", phone: "102" },
  { id: "ct2", name: "Trusted Neighbor", role: "Check-in Buddy", phone: "1077" }
];

function getTodayKey() {
  return new Date().toISOString().slice(0, 10);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.hydrationDate !== getTodayKey()) {
        parsed.hydrationDate = getTodayKey();
        parsed.hydrationLogs = [];
      }
      if (!CITIES[parsed.city]) {
        parsed.city = DEFAULT_DISTRICT;
      }
      return parsed;
    }
  } catch (e) {
    console.warn("Could not read state:", e);
  }
  return {
    city: DEFAULT_DISTRICT,
    highContrast: false,
    largeText: false,
    checklist: structuredClone(DEFAULT_CHECKLIST),
    checklistFilter: "all",
    hydrationGoal: 8,
    hydrationInterval: 45,
    hydrationDate: getTodayKey(),
    hydrationLogs: [],
    family: structuredClone(DEFAULT_FAMILY),
    contacts: structuredClone(DEFAULT_CONTACTS)
  };
}

let state = loadState();

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn("Could not save state:", e);
  }
}

/* ==================== UI Helpers ==================== */
let toastTimeout = null;
function showToast(msg, duration = 3500) {
  const el = document.getElementById("toast");
  const announcer = document.getElementById("live-announcer");
  el.textContent = msg;
  el.hidden = false;
  announcer.textContent = msg;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { el.hidden = true; }, duration);
}

function uid(prefix = "id") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

/* ==================== Navigation ==================== */
function navigateTo(viewName) {
  document.querySelectorAll(".view-section").forEach(sec => {
    const active = sec.id === `view-${viewName}`;
    sec.hidden = !active;
    sec.classList.toggle("active", active);
  });

  document.querySelectorAll("[data-nav]").forEach(btn => {
    const target = btn.getAttribute("data-nav");
    if (btn.classList.contains("nav-tab")) {
      btn.classList.toggle("active", target === viewName);
      btn.setAttribute("aria-selected", String(target === viewName));
    } else if (btn.classList.contains("mob-tab")) {
      btn.classList.toggle("active", target === viewName);
    }
  });

  window.scrollTo({ top: 0, behavior: "smooth" });

  if (viewName === "map") {
    initOrRefreshMap();
  }
}

document.addEventListener("click", (e) => {
  const navBtn = e.target.closest("[data-nav]");
  if (navBtn) {
    navigateTo(navBtn.getAttribute("data-nav"));
  }
});

document.querySelector(".brand").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    navigateTo("dashboard");
  }
});

/* ==================== Accessibility Toggles ==================== */
function applyA11y() {
  document.body.dataset.contrast = state.highContrast ? "high" : "normal";
  document.body.dataset.text = state.largeText ? "large" : "normal";
  document.getElementById("toggle-contrast").setAttribute("aria-pressed", String(state.highContrast));
  document.getElementById("toggle-text-size").setAttribute("aria-pressed", String(state.largeText));
}

document.getElementById("toggle-contrast").addEventListener("click", () => {
  state.highContrast = !state.highContrast;
  saveState();
  applyA11y();
  showToast(state.highContrast ? "High contrast mode enabled." : "Standard contrast restored.");
});

document.getElementById("toggle-text-size").addEventListener("click", () => {
  state.largeText = !state.largeText;
  saveState();
  applyA11y();
  showToast(state.largeText ? "Larger text size enabled." : "Default text size restored.");
});

/* ==================== Live Weather (Open-Meteo) ==================== */
let currentCoords = { lat: CITIES[state.city].lat, lon: CITIES[state.city].lon, label: CITIES[state.city].name };

function getHeatAlert(temp, feelsLike) {
  const val = Math.max(temp, feelsLike);
  if (val >= 43) {
    return {
      level: "red",
      badge: "RED ALERT — Severe Heat Wave",
      advice: "Stay indoors from 11 AM to 5 PM. Drink water & ORS frequently. Check on elders and outdoor workers every 2 hours. Call 112 for any heat stroke signs."
    };
  }
  if (val >= 38) {
    return {
      level: "orange",
      badge: "ORANGE ALERT — Heat Wave Warning",
      advice: "Avoid outdoor exertion between 12 PM and 4 PM. Keep curtains drawn, wear loose cotton clothes, and carry water whenever stepping outside."
    };
  }
  if (val >= 34) {
    return {
      level: "yellow",
      badge: "YELLOW WATCH — High Heat",
      advice: "Temperatures are rising. Take shaded breaks, sip water regularly even before feeling thirsty, and never leave anyone inside a parked car."
    };
  }
  return {
    level: "normal",
    badge: "NORMAL — Stay Prepared",
    advice: "Conditions are currently moderate. Good time to stock ORS packets, check cooling fans, and review your family communication plan."
  };
}

function renderWeatherData(label, temp, feelsLike, humidity, wind, uv, sourceNote) {
  const alert = getHeatAlert(temp, feelsLike);
  const card = document.getElementById("weather-card");
  card.classList.remove("alert-red", "alert-orange", "alert-normal");
  if (alert.level === "red") card.classList.add("alert-red");
  else if (alert.level === "orange") card.classList.add("alert-orange");
  else if (alert.level === "normal") card.classList.add("alert-normal");

  document.getElementById("alert-badge").textContent = alert.badge;
  document.getElementById("weather-city").textContent = label;
  document.getElementById("weather-updated").textContent = sourceNote;
  document.getElementById("weather-temp").textContent = `${Math.round(temp)}°C`;
  document.getElementById("weather-feels").textContent = `Feels like ${Math.round(feelsLike)}°C`;
  document.getElementById("weather-humidity").textContent = `${Math.round(humidity)}%`;
  document.getElementById("weather-uv").textContent = uv !== null ? uv.toFixed(1) : "—";
  document.getElementById("weather-wind").textContent = `${Math.round(wind)} km/h`;
  document.getElementById("weather-advice").textContent = alert.advice;
}

async function fetchWeather(lat, lon, label) {
  currentCoords = { lat, lon, label };
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&daily=uv_index_max&timezone=auto`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Weather fetch failed");
    const data = await res.json();
    const c = data.current;
    const uv = data.daily?.uv_index_max?.[0] ?? null;
    const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    renderWeatherData(label, c.temperature_2m, c.apparent_temperature, c.relative_humidity_2m, c.wind_speed_10m, uv, `Live via Open-Meteo • Updated ${timeStr}`);
  } catch (err) {
    const fallbackTemp = CITIES[state.city]?.fallbackTemp ?? 39;
    renderWeatherData(label, fallbackTemp, fallbackTemp + 2, 42, 11, 8.5, "Offline estimate shown (no connection)");
  }
}

document.getElementById("city-select").addEventListener("change", (e) => {
  selectPunjabDistrict(e.target.value);
});

function selectPunjabDistrict(key) {
  if (!CITIES[key]) return;
  state.city = key;
  saveState();
  document.getElementById("city-select").value = key;
  const city = CITIES[key];
  userCustomPlaces = null;
  mapCenterCoords = { lat: city.lat, lon: city.lon, label: city.name };
  fetchWeather(city.lat, city.lon, city.name);
  if (mapInstance) {
    renderMapMarkers();
  }
  highlightSelectedDistrictTile();
}

function highlightSelectedDistrictTile() {
  document.querySelectorAll(".district-tile").forEach(tile => {
    tile.classList.toggle("selected", tile.getAttribute("data-district-key") === state.city);
  });
}

async function fetchAllPunjabDistrictAlerts() {
  const keys = Object.keys(CITIES);
  const lats = keys.map(k => CITIES[k].lat).join(",");
  const lons = keys.map(k => CITIES[k].lon).join(",");
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,apparent_temperature,relative_humidity_2m&timezone=auto`;
  const grid = document.getElementById("punjab-district-grid");
  const updatedEl = document.getElementById("punjab-board-updated");

  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Batch weather failed");
    const results = await res.json();
    const list = Array.isArray(results) ? results : [results];

    const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    updatedEl.textContent = `Live Open-Meteo alerts for all 23 Punjab districts • Updated ${timeStr} • Tap any district to view details & map`;

    grid.innerHTML = keys.map((key, idx) => {
      const d = CITIES[key];
      const cur = list[idx]?.current;
      const temp = cur ? Math.round(cur.temperature_2m) : d.fallbackTemp;
      const feels = cur ? Math.round(cur.apparent_temperature) : d.fallbackTemp + 2;
      const alert = getHeatAlert(temp, feels);
      const shortBadge = alert.level === "red" ? "Red" : alert.level === "orange" ? "Orange" : alert.level === "yellow" ? "Yellow" : "Normal";
      return `
        <button type="button" role="listitem" class="district-tile lvl-${alert.level} ${key === state.city ? "selected" : ""}" data-district-key="${key}">
          <span class="district-name">${escapeHtml(d.short)}</span>
          <div class="district-meta">
            <span class="district-temp">${temp}°C</span>
            <span>${shortBadge}</span>
          </div>
        </button>
      `;
    }).join("");
  } catch (err) {
    updatedEl.textContent = "Showing offline district estimates (tap any district to view details & map)";
    grid.innerHTML = keys.map(key => {
      const d = CITIES[key];
      const temp = d.fallbackTemp;
      const alert = getHeatAlert(temp, temp + 2);
      const shortBadge = alert.level === "red" ? "Red" : alert.level === "orange" ? "Orange" : alert.level === "yellow" ? "Yellow" : "Normal";
      return `
        <button type="button" role="listitem" class="district-tile lvl-${alert.level} ${key === state.city ? "selected" : ""}" data-district-key="${key}">
          <span class="district-name">${escapeHtml(d.short)}</span>
          <div class="district-meta">
            <span class="district-temp">${temp}°C</span>
            <span>${shortBadge}</span>
          </div>
        </button>
      `;
    }).join("");
  }

  grid.querySelectorAll(".district-tile").forEach(btn => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-district-key");
      selectPunjabDistrict(key);
      showToast(`Showing live heat alert for ${CITIES[key].name}.`);
    });
  });
}

document.getElementById("btn-locate-weather").addEventListener("click", () => {
  if (!navigator.geolocation) {
    showToast("Geolocation is not supported in this browser.");
    return;
  }
  showToast("Getting your location…");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      fetchWeather(latitude, longitude, "Your Current Location");
      mapCenterCoords = { lat: latitude, lon: longitude, label: "Your Current Location" };
      userCustomPlaces = generateNearbyPlaces(latitude, longitude);
      if (mapInstance) renderMapMarkers();
      showToast("Updated heat alert and map to your location.");
    },
    () => showToast("Location permission denied. Using selected city instead.")
  );
});

/* ==================== Preparedness Score ==================== */
function updateReadinessScore() {
  const clTotal = state.checklist.length || 1;
  const clDone = state.checklist.filter(i => i.done).length;
  const clPct = clDone / clTotal;

  const hyGoal = Math.max(1, state.hydrationGoal);
  const hyDone = state.hydrationLogs.length;
  const hyPct = Math.min(1, hyDone / hyGoal);

  const famTotal = state.family.length || 1;
  const famSafe = state.family.filter(m => m.status === "safe").length;
  const famPct = famSafe / famTotal;

  // Weighted readiness score: 50% checklist, 25% hydration, 25% family safe
  const totalPct = Math.round((clPct * 50) + (hyPct * 25) + (famPct * 25));
  const circumference = 314.16;
  const offset = circumference - (totalPct / 100) * circumference;

  document.getElementById("score-percent").textContent = `${totalPct}%`;
  document.getElementById("score-ring-circle").style.strokeDashoffset = String(offset);

  let msg = "Keep going! Tick off checklist items and sip water regularly.";
  if (totalPct >= 85) msg = "Great job — your family is strongly prepared for extreme heat!";
  else if (totalPct >= 50) msg = "Good progress. Mark family members safe and keep hydrating.";
  document.getElementById("score-summary").textContent = msg;

  document.getElementById("tile-checklist-status").textContent = `${clDone} of ${clTotal} items completed`;
  document.getElementById("tile-family-status").textContent = `${famSafe} of ${famTotal} marked safe`;
}

/* ==================== Checklist Module ==================== */
function renderChecklist() {
  const container = document.getElementById("checklist-groups");
  const total = state.checklist.length;
  const done = state.checklist.filter(i => i.done).length;
  const pct = total ? Math.round((done / total) * 100) : 0;

  document.getElementById("checklist-count-label").textContent = `${done} of ${total} completed (${pct}%)`;
  document.getElementById("checklist-bar").style.width = `${pct}%`;
  document.getElementById("checklist-bar-wrap").setAttribute("aria-valuenow", String(pct));

  const filter = state.checklistFilter;
  const visible = state.checklist.filter(item => {
    if (filter === "todo") return !item.done;
    if (filter === "done") return item.done;
    return true;
  });

  const groups = {};
  visible.forEach(item => {
    if (!groups[item.category]) groups[item.category] = [];
    groups[item.category].push(item);
  });

  container.innerHTML = "";
  const categories = Object.keys(groups);
  if (!categories.length) {
    container.innerHTML = `<div class="card"><p class="muted-text">No items in this filter.</p></div>`;
    updateReadinessScore();
    return;
  }

  categories.forEach(cat => {
    const card = document.createElement("article");
    card.className = "card";
    const itemsHtml = groups[cat].map(item => `
      <div class="cl-item ${item.done ? "done" : ""}">
        <input type="checkbox" id="chk_${item.id}" data-cl-id="${item.id}" ${item.done ? "checked" : ""} />
        <label for="chk_${item.id}">${escapeHtml(item.text)}</label>
        <button type="button" class="icon-delete" data-cl-del="${item.id}" aria-label="Remove ${escapeHtml(item.text)}">✕</button>
      </div>
    `).join("");

    card.innerHTML = `<h2 class="card-title">${escapeHtml(cat)}</h2>${itemsHtml}`;
    container.appendChild(card);
  });

  updateReadinessScore();
}

document.getElementById("checklist-groups").addEventListener("change", (e) => {
  const id = e.target.getAttribute("data-cl-id");
  if (!id) return;
  const item = state.checklist.find(i => i.id === id);
  if (item) {
    item.done = e.target.checked;
    saveState();
    renderChecklist();
    sbUpsert("checklist_items", { id: item.id, category: item.category, text: item.text, done: item.done, updated_at: new Date().toISOString() });
  }
});

document.getElementById("checklist-groups").addEventListener("click", (e) => {
  const delId = e.target.getAttribute("data-cl-del");
  if (!delId) return;
  state.checklist = state.checklist.filter(i => i.id !== delId);
  saveState();
  renderChecklist();
  sbDelete("checklist_items", delId);
  showToast("Item removed from checklist.");
});

document.querySelectorAll("[data-cl-filter]").forEach(btn => {
  btn.addEventListener("click", () => {
    state.checklistFilter = btn.getAttribute("data-cl-filter");
    document.querySelectorAll("[data-cl-filter]").forEach(b => b.classList.toggle("active", b === btn));
    saveState();
    renderChecklist();
  });
});

document.getElementById("form-add-checklist").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("new-checklist-text");
  const cat = document.getElementById("new-checklist-cat").value;
  const text = input.value.trim();
  if (!text) return;
  const newItem = { id: uid("cl"), category: cat, text, done: false };
  state.checklist.push(newItem);
  input.value = "";
  saveState();
  renderChecklist();
  sbUpsert("checklist_items", { ...newItem, updated_at: new Date().toISOString() });
  showToast("Added to your family checklist.");
});

document.getElementById("btn-reset-checklist").addEventListener("click", () => {
  state.checklist = structuredClone(DEFAULT_CHECKLIST);
  saveState();
  renderChecklist();
  showToast("Checklist reset to defaults.");
});

/* ==================== Hydration Module & Timer ==================== */
let timerSeconds = state.hydrationInterval * 60;
let timerHandle = null;

function formatTimer(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function updateTimerUI() {
  document.getElementById("hydration-timer-display").textContent = formatTimer(timerSeconds);
  const dashText = timerHandle
    ? `Next sip reminder in ${formatTimer(timerSeconds)}.`
    : "Reminder timer paused. Tap below to log a drink.";
  document.getElementById("dash-next-reminder").textContent = dashText;
}

function triggerHydrationReminder() {
  const msg = "💧 Time for a sip of water or ORS! Stay cool and hydrated.";
  showToast(msg, 6000);
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("HeatSafe Family — Hydration Reminder", {
      body: "Drink a glass of water, buttermilk, or ORS to stay ahead of the heat."
    });
  }
}

document.getElementById("btn-timer-start").addEventListener("click", () => {
  if (timerHandle) return;
  document.getElementById("hydration-timer-status").textContent = "Timer running — you'll be reminded when it hits 00:00.";
  timerHandle = setInterval(() => {
    timerSeconds -= 1;
    if (timerSeconds <= 0) {
      triggerHydrationReminder();
      timerSeconds = state.hydrationInterval * 60;
    }
    updateTimerUI();
  }, 1000);
  updateTimerUI();
});

document.getElementById("btn-timer-pause").addEventListener("click", () => {
  clearInterval(timerHandle);
  timerHandle = null;
  document.getElementById("hydration-timer-status").textContent = "Timer paused.";
  updateTimerUI();
});

document.getElementById("btn-timer-reset").addEventListener("click", () => {
  clearInterval(timerHandle);
  timerHandle = null;
  timerSeconds = state.hydrationInterval * 60;
  document.getElementById("hydration-timer-status").textContent = `Ready for a ${state.hydrationInterval}-minute reminder.`;
  updateTimerUI();
});

document.getElementById("hydration-interval").addEventListener("change", (e) => {
  state.hydrationInterval = Number(e.target.value);
  if (!timerHandle) timerSeconds = state.hydrationInterval * 60;
  saveState();
  updateTimerUI();
});

document.getElementById("btn-enable-notif").addEventListener("click", async () => {
  if (!("Notification" in window)) {
    document.getElementById("notif-status").textContent = "Browser notifications not supported.";
    return;
  }
  const perm = await Notification.requestPermission();
  document.getElementById("notif-status").textContent = perm === "granted"
    ? "Browser alerts enabled!"
    : "Notifications blocked — in-app banner alerts remain active.";
});

function logDrink(name, ml = 250) {
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  state.hydrationLogs.unshift({ id: uid("hy"), name, ml, time });
  saveState();
  renderHydration();
  showToast(`Logged ${name} (+${ml} ml). Great job staying hydrated!`);
}

function renderHydration() {
  const count = state.hydrationLogs.length;
  const goal = Math.max(1, state.hydrationGoal);
  const litres = ((state.hydrationLogs.reduce((sum, l) => sum + (l.ml || 250), 0)) / 1000).toFixed(2);
  const pct = Math.min(100, Math.round((count / goal) * 100));

  document.getElementById("hydration-goal").value = String(goal);
  document.getElementById("hydration-interval").value = String(state.hydrationInterval);
  document.getElementById("hydration-count-badge").textContent = `${count} / ${goal} glasses (${litres} L)`;
  document.getElementById("hydration-bar").style.width = `${pct}%`;
  document.getElementById("hydration-bar-wrap").setAttribute("aria-valuenow", String(pct));

  document.getElementById("dash-hydration-badge").textContent = `${count} / ${goal} glasses`;
  document.getElementById("dash-hydration-bar").style.width = `${pct}%`;
  document.getElementById("dash-hydration-bar-wrap").setAttribute("aria-valuenow", String(pct));

  const list = document.getElementById("hydration-log-list");
  if (!count) {
    list.innerHTML = `<li class="muted-text">No drinks logged yet today.</li>`;
  } else {
    list.innerHTML = state.hydrationLogs.slice(0, 12).map(l =>
      `<li><span>${escapeHtml(l.name)} (+${l.ml} ml)</span><strong>${escapeHtml(l.time)}</strong></li>`
    ).join("");
  }

  updateReadinessScore();
}

document.querySelectorAll(".drink-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    logDrink(btn.getAttribute("data-drink"), Number(btn.getAttribute("data-ml")));
  });
});

document.getElementById("dash-add-water").addEventListener("click", () => logDrink("Water", 250));

document.getElementById("hydration-goal").addEventListener("change", (e) => {
  const val = Math.min(20, Math.max(4, Number(e.target.value) || 8));
  state.hydrationGoal = val;
  saveState();
  renderHydration();
});

document.getElementById("btn-reset-hydration").addEventListener("click", () => {
  state.hydrationLogs = [];
  saveState();
  renderHydration();
  showToast("Today's drink log cleared.");
});

/* ==================== Symptom Checker ==================== */
document.querySelectorAll(".symptom-chip input").forEach(chk => {
  chk.addEventListener("change", evaluateSymptoms);
});

function evaluateSymptoms() {
  const checked = Array.from(document.querySelectorAll(".symptom-chip input:checked"));
  const box = document.getElementById("symptom-result");
  box.className = "symptom-result";

  if (!checked.length) {
    box.classList.add("result-neutral");
    box.textContent = "Select symptoms above for immediate guidance.";
    return;
  }

  const hasHigh = checked.some(c => c.dataset.severity === "high");
  if (hasHigh) {
    box.classList.add("result-danger");
    box.innerHTML = "🚨 POSSIBLE HEAT STROKE — CALL 112 IMMEDIATELY! Move to shade/AC, soak clothes with cool water, fan continuously, and apply ice/wet cloths to neck, armpits, and groin. Do NOT force fluids if drowsy or vomiting.";
  } else {
    box.classList.add("result-warn");
    box.innerHTML = "⚠️ POSSIBLE HEAT EXHAUSTION — Act right now. Move to a cool room, loosen tight clothes, apply cool wet towels, and sip ORS or water slowly. Call medical help (112 / 108) if vomiting starts or symptoms last over 1 hour.";
  }
}

document.getElementById("btn-all-safe-toast").addEventListener("click", () => {
  showToast("✅ Glad everyone is okay! Keep hydrating and check alerts regularly.");
});

/* ==================== Family Check-in & Communication Plan ==================== */
function renderFamily() {
  const list = document.getElementById("family-list");
  const safeCount = state.family.filter(m => m.status === "safe").length;
  document.getElementById("family-safe-summary").textContent = `${safeCount} / ${state.family.length} marked Safe`;

  if (!state.family.length) {
    list.innerHTML = `<p class="muted-text">Add family members above to track check-ins.</p>`;
  } else {
    list.innerHTML = state.family.map(m => `
      <div class="member-card status-${m.status}">
        <div class="member-top">
          <div>
            <strong>${escapeHtml(m.name)}</strong>
            <div class="member-meta">${escapeHtml(m.role)} • Updated: ${escapeHtml(m.updatedAt)}</div>
            ${m.phone ? `<a class="map-loc-link" href="tel:${escapeAttr(m.phone)}">📞 ${escapeHtml(m.phone)}</a>` : ""}
          </div>
          <button type="button" class="icon-delete" data-fam-del="${m.id}" aria-label="Remove ${escapeHtml(m.name)}">✕</button>
        </div>
        <div class="status-btn-row" role="group" aria-label="Status for ${escapeHtml(m.name)}">
          <button type="button" class="status-pill-btn ${m.status === "safe" ? "active-safe" : ""}" data-fam-id="${m.id}" data-status="safe">Safe</button>
          <button type="button" class="status-pill-btn ${m.status === "check" ? "active-check" : ""}" data-fam-id="${m.id}" data-status="check">Unconfirmed</button>
          <button type="button" class="status-pill-btn ${m.status === "help" ? "active-help" : ""}" data-fam-id="${m.id}" data-status="help">Need Help</button>
        </div>
      </div>
    `).join("");
  }

  updateReadinessScore();
}

document.getElementById("form-add-family").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = document.getElementById("family-name").value.trim();
  const role = document.getElementById("family-role").value;
  const phone = document.getElementById("family-phone").value.trim();
  if (!name) return;
  const member = { id: uid("fm"), name, role, phone, status: "check", updatedAt: "Just added" };
  state.family.push(member);
  e.target.reset();
  saveState();
  renderFamily();
  sbUpsert("family_members", { id: member.id, name: member.name, role: member.role, phone: member.phone, status: member.status, updated_label: member.updatedAt, updated_at: new Date().toISOString() });
  showToast(`Added ${name} to family check-ins.`);
});

document.getElementById("family-list").addEventListener("click", (e) => {
  const delId = e.target.getAttribute("data-fam-del");
  if (delId) {
    state.family = state.family.filter(m => m.id !== delId);
    saveState();
    renderFamily();
    sbDelete("family_members", delId);
    return;
  }
  const famId = e.target.getAttribute("data-fam-id");
  const status = e.target.getAttribute("data-status");
  if (famId && status) {
    const member = state.family.find(m => m.id === famId);
    if (member) {
      member.status = status;
      member.updatedAt = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      saveState();
      renderFamily();
      sbUpsert("family_members", { id: member.id, name: member.name, role: member.role, phone: member.phone || "", status: member.status, updated_label: member.updatedAt, updated_at: new Date().toISOString() });
      if (status === "help") {
        showToast(`🚨 ${member.name} marked NEED HELP. Call 112 or reach out right away!`, 5000);
      }
    }
  }
});

document.getElementById("btn-copy-status").addEventListener("click", async () => {
  const statusLines = state.family.map(m => `• ${m.name} (${m.role}): ${m.status.toUpperCase()}`).join("\n");
  const text = `HeatSafe Family Check-in (${currentCoords.label}):\n${statusLines}\n\nEmergency: Call 112`;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Family status copied! Paste it into WhatsApp or SMS.");
  } catch {
    showToast("Unable to copy automatically — please copy manually.");
  }
});

/* ==================== Emergency Contacts ==================== */
function renderContacts() {
  const list = document.getElementById("contacts-list");
  if (!state.contacts.length) {
    list.innerHTML = `<p class="muted-text">No saved personal contacts yet.</p>`;
    return;
  }
  list.innerHTML = state.contacts.map(c => `
    <div class="contact-card">
      <div>
        <strong>${escapeHtml(c.name)}</strong>
        <div class="member-meta">${escapeHtml(c.role || "Contact")} • ${escapeHtml(c.phone)}</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <a href="tel:${escapeAttr(c.phone)}" class="contact-call">Call</a>
        <button type="button" class="icon-delete" data-ct-del="${c.id}" aria-label="Remove ${escapeHtml(c.name)}">✕</button>
      </div>
    </div>
  `).join("");
}

document.getElementById("form-add-contact").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = document.getElementById("contact-name").value.trim();
  const role = document.getElementById("contact-role").value.trim();
  const phone = document.getElementById("contact-phone").value.trim();
  if (!name || !phone) return;
  const contact = { id: uid("ct"), name, role, phone };
  state.contacts.push(contact);
  e.target.reset();
  saveState();
  renderContacts();
  sbUpsert("emergency_contacts", contact);
  showToast(`Saved ${name} to emergency contacts.`);
});

document.getElementById("contacts-list").addEventListener("click", (e) => {
  const id = e.target.getAttribute("data-ct-del");
  if (!id) return;
  state.contacts = state.contacts.filter(c => c.id !== id);
  saveState();
  renderContacts();
  sbDelete("emergency_contacts", id);
});

/* ==================== Interactive Cooling Map (Leaflet + OSM) ==================== */
let mapInstance = null;
let markerLayer = null;
let mapFilter = "all";
let mapCenterCoords = { lat: CITIES[state.city].lat, lon: CITIES[state.city].lon, label: CITIES[state.city].name };
let userCustomPlaces = null;

const TYPE_META = {
  cooling: { label: "Cooling Centre", emoji: "❄️", color: "#0369a1" },
  hospital: { label: "Hospital / Clinic", emoji: "🏥", color: "#b91c1c" },
  water: { label: "Water Point", emoji: "💧", color: "#0f766e" },
  shelter: { label: "Relief Shelter", emoji: "🏫", color: "#b45309" }
};

function generateNearbyPlaces(lat, lon) {
  return [
    { id: "u1", name: "Nearby Cooling Centre (Sample)", type: "cooling", lat: lat + 0.008, lon: lon + 0.007, note: "AC seating & water • Check local timing" },
    { id: "u2", name: "Nearest Emergency Hospital (Sample)", type: "hospital", lat: lat - 0.009, lon: lon + 0.011, note: "24/7 emergency & heat care" },
    { id: "u3", name: "Public Drinking Water Station (Sample)", type: "water", lat: lat + 0.005, lon: lon - 0.008, note: "Filtered water point" },
    { id: "u4", name: "Shaded Community Shelter (Sample)", type: "shelter", lat: lat - 0.006, lon: lon - 0.009, note: "Fans, shade & ORS" }
  ];
}

function createPinIcon(type) {
  const meta = TYPE_META[type] || TYPE_META.cooling;
  return L.divIcon({
    className: "custom-heat-pin",
    html: `<div style="background:${meta.color};color:#fff;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.3);font-size:17px;">${meta.emoji}</div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -18]
  });
}

function initOrRefreshMap() {
  if (typeof L === "undefined") {
    document.getElementById("cooling-map").innerHTML = `<div style="padding:20px;text-align:center;">Map tiles unavailable offline. Use the <strong>Open Live Search in Google Maps</strong> button above.</div>`;
    return;
  }

  if (!mapInstance) {
    mapInstance = L.map("cooling-map").setView([mapCenterCoords.lat, mapCenterCoords.lon], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(mapInstance);
    markerLayer = L.layerGroup().addTo(mapInstance);
  }

  setTimeout(() => {
    mapInstance.invalidateSize();
    renderMapMarkers();
  }, 120);
}

function renderMapMarkers() {
  if (!mapInstance || !markerLayer) return;
  markerLayer.clearLayers();

  const cityObj = CITIES[state.city];
  const places = userCustomPlaces || cityObj.places;
  const filtered = mapFilter === "all" ? places : places.filter(p => p.type === mapFilter);

  document.getElementById("map-city-name").textContent = mapCenterCoords.label;
  document.getElementById("gmaps-search-link").href =
    `https://www.google.com/maps/search/cooling+center+hospital+drinking+water/@${mapCenterCoords.lat},${mapCenterCoords.lon},14z`;

  const bounds = [];
  const markerMap = {};

  filtered.forEach(p => {
    const meta = TYPE_META[p.type] || TYPE_META.cooling;
    const gmapsDir = `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}`;
    const marker = L.marker([p.lat, p.lon], { icon: createPinIcon(p.type) })
      .bindPopup(`
        <div style="font-family:system-ui,sans-serif;min-width:190px;">
          <strong style="font-size:0.95rem;">${meta.emoji} ${escapeHtml(p.name)}</strong><br/>
          <span style="color:#4b5563;font-size:0.82rem;">${escapeHtml(meta.label)}</span><br/>
          <p style="margin:6px 0;font-size:0.84rem;">${escapeHtml(p.note)}</p>
          <a href="${gmapsDir}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;font-weight:700;font-size:0.84rem;">Get Directions ↗</a>
        </div>
      `)
      .addTo(markerLayer);
    markerMap[p.id] = marker;
    bounds.push([p.lat, p.lon]);
  });

  if (bounds.length) {
    mapInstance.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
  } else {
    mapInstance.setView([mapCenterCoords.lat, mapCenterCoords.lon], 13);
  }

  // Render Side List
  const listEl = document.getElementById("map-location-list");
  if (!filtered.length) {
    listEl.innerHTML = `<li class="muted-text">No locations match this filter.</li>`;
    return;
  }
  listEl.innerHTML = filtered.map(p => {
    const meta = TYPE_META[p.type];
    const dist = calcDistanceKm(mapCenterCoords.lat, mapCenterCoords.lon, p.lat, p.lon).toFixed(1);
    const dirUrl = `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}`;
    return `
      <li class="map-loc-item" data-place-id="${p.id}">
        <div class="map-loc-top">
          <strong>${meta.emoji} ${escapeHtml(p.name)}</strong>
          <span class="badge-cool">${dist} km</span>
        </div>
        <small>${escapeHtml(meta.label)} • ${escapeHtml(p.note)}</small>
        <a href="${dirUrl}" target="_blank" rel="noopener noreferrer" class="map-loc-link">Directions ↗</a>
      </li>
    `;
  }).join("");

  listEl.querySelectorAll(".map-loc-item").forEach(item => {
    item.addEventListener("click", (e) => {
      if (e.target.closest("a")) return;
      const pid = item.getAttribute("data-place-id");
      const m = markerMap[pid];
      if (m) {
        mapInstance.setView(m.getLatLng(), 15, { animate: true });
        m.openPopup();
      }
    });
  });
}

function calcDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

document.querySelectorAll("[data-map-filter]").forEach(btn => {
  btn.addEventListener("click", () => {
    mapFilter = btn.getAttribute("data-map-filter");
    document.querySelectorAll("[data-map-filter]").forEach(b => b.classList.toggle("active", b === btn));
    renderMapMarkers();
  });
});

document.getElementById("btn-map-locate").addEventListener("click", () => {
  if (!navigator.geolocation) {
    showToast("Geolocation is not supported in this browser.");
    return;
  }
  showToast("Finding your location on the map…");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      mapCenterCoords = { lat: latitude, lon: longitude, label: "Your Current Location" };
      userCustomPlaces = generateNearbyPlaces(latitude, longitude);
      fetchWeather(latitude, longitude, "Your Current Location");
      initOrRefreshMap();
      showToast("Map centered on your location!");
    },
    () => showToast("Could not access location. Showing selected city.")
  );
});

/* ==================== Security / Escaping Helpers ==================== */
function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttr(str) {
  return escapeHtml(str).replaceAll("`", "");
}

/* ==================== Boot App ==================== */
function boot() {
  applyA11y();
  if (!CITIES[state.city]) state.city = DEFAULT_DISTRICT;
  document.getElementById("city-select").value = state.city;
  renderChecklist();
  renderHydration();
  updateTimerUI();
  renderFamily();
  renderContacts();
  const city = CITIES[state.city] || CITIES[DEFAULT_DISTRICT];
  mapCenterCoords = { lat: city.lat, lon: city.lon, label: city.name };
  fetchWeather(city.lat, city.lon, city.name);
  fetchAllPunjabDistrictAlerts();
  sb = initSupabaseClient();
  syncFromSupabase();
}

boot();
