import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft, ArrowUpRight, Bell, CalendarDays, Check, ChevronDown, ChevronRight,
  CircleAlert, Droplet, Droplets, Flower2, Home, Leaf, MoreHorizontal, Plus,
  Radio, Search, Settings2, Sprout, Sun, Thermometer, UserRound, X,
} from "lucide-react";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: "include",
    cache: "no-store",
  });
  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new Error(body?.message || `Edge API error (${response.status})`);
  }
  return body;
}

function makeId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `frontend-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const starterPlants = [
  {
    id: 1, name: "Sweet basil", species: "Ocimum basilicum", location: "Kitchen sill",
    moisture: 24, light: "8,420", temperature: "23.4", needsWater: true,
    lastWatered: "Yesterday, 7:00 AM",
    image: "https://images.unsplash.com/photo-1501004318641-b39e6451bec6?auto=format&fit=crop&w=1000&q=85",
  },
  {
    id: 2, name: "Monstera", species: "Monstera deliciosa", location: "Living room",
    moisture: 48, light: "2,180", temperature: "22.1", needsWater: false,
    lastWatered: "Monday, 8:30 AM",
    image: "https://images.unsplash.com/photo-1497250681960-ef046c08a56e?auto=format&fit=crop&w=1000&q=85",
  },
  {
    id: 3, name: "Rosemary", species: "Salvia rosmarinus", location: "Balcony",
    moisture: 36, light: "12,600", temperature: "24.8", needsWater: false,
    lastWatered: "Monday, 6:10 AM",
    image: "https://images.unsplash.com/photo-1483794344563-d27a8d18014e?auto=format&fit=crop&w=1000&q=85",
  },
];

const navigation = [
  { id: "home", label: "Home", icon: Home },
  { id: "garden", label: "Garden", icon: Flower2 },
  { id: "watering", label: "Watering", icon: Droplets },
  { id: "devices", label: "Devices", icon: Radio },
  { id: "alerts", label: "Alerts", icon: Bell },
];

const plantImage = (plant) => plant.image;

function Logo() {
  return <a className="brand" href="#home"><Sprout size={21} strokeWidth={1.8} /><span>sprout</span></a>;
}

function Navigation({ active, onNavigate, mobile = false }) {
  const items = mobile
    ? [...navigation.filter((item) => item.id !== "watering"), { id: "profile", label: "Profile", icon: UserRound }]
    : navigation;
  return (
    <nav className={mobile ? "bottom-nav" : "side-nav"} aria-label="Main navigation">
      {items.map(({ id, label, icon: Icon }) => (
        <button className={`${mobile ? "bottom-nav-item" : "nav-link"} ${active === id ? "active" : ""}`} key={id} onClick={() => onNavigate(id)}>
          <span className={mobile ? "bottom-icon" : undefined}><Icon size={18} strokeWidth={1.8} />{mobile && id === "alerts" && <i />}</span>
          <span>{label}</span>
          {!mobile && id === "alerts" && <small className="nav-count">1</small>}
        </button>
      ))}
    </nav>
  );
}

function Sidebar({ active, onNavigate }) {
  return (
    <aside className="sidebar">
      <Logo />
      <span className="nav-caption">YOUR SPACE</span>
      <Navigation active={active} onNavigate={onNavigate} />
      <div className="sidebar-bottom">
        <div className="sidebar-tip"><span className="tip-icon"><Leaf size={17} /></span><p>Small steps, happier plants.</p><small>Keep growing at your own pace.</small></div>
        <button className="profile-link" onClick={() => onNavigate("profile")}><span className="avatar">JL</span><span><strong>Jamie Lee</strong><small>Plant parent</small></span><MoreHorizontal size={19} /></button>
      </div>
    </aside>
  );
}

function Metric({ icon: Icon, label, value, unit = "" }) {
  return (
    <article className="metric-card">
      <div className="metric-label"><Icon size={15} />{label}</div>
      <div className="metric-value">{value}<small>{unit}</small></div>
      <span className="metric-foot"><ArrowUpRight size={12} /> Updated just now</span>
    </article>
  );
}

function PlantCard({ plant, onSelect }) {
  return (
    <button className="plant-card" onClick={() => onSelect(plant)}>
      <div className="plant-image" style={{ backgroundImage: `url("${plantImage(plant)}")` }}>
        {plant.needsWater && <span className="plant-badge"><Droplet size={12} /> Needs water</span>}
      </div>
      <div className="plant-card-content">
        <span className="plant-name"><strong>{plant.name}</strong><small>{plant.location} · {plant.species}</small></span>
        <ChevronRight size={17} />
        <div className="plant-stats">
          <span><Droplets size={14} />{plant.moisture}%<small>MOISTURE</small></span>
          <span><Sun size={14} />{plant.light}<small>LIGHT · LUX</small></span>
          <span><Thermometer size={14} />{plant.temperature}°<small>TEMP</small></span>
        </div>
      </div>
    </button>
  );
}

function SectionTitle({ title, eyebrow, action, onAction }) {
  return (
    <div className="section-title">
      <div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2>{title}</h2></div>
      {action && <button className="text-button" onClick={onAction}>{action}<ArrowUpRight size={14} /></button>}
    </div>
  );
}

function Chart({ detailed = false, readings = [] }) {
  const points = readings.length
    ? readings.map((reading, index) => {
      const x = readings.length === 1 ? 0 : (index / (readings.length - 1)) * 520;
      const y = 126 - Math.max(0, Math.min(100, reading.soil_pct)) * 1.26;
      return `${x},${y}`;
    }).join(" ")
    : "0,49 66,54 142,59 210,66 286,71 360,78 436,89 500,112";
  return (
    <div className={`chart ${detailed ? "chart-detailed" : ""}`}>
      {detailed && <div className="chart-axis"><span>60</span><span>40</span><span>20</span><span>0</span></div>}
      <svg viewBox="0 0 520 126" preserveAspectRatio="none" role="img" aria-label="Soil moisture trend">
        <defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#718b69" stopOpacity=".17" /><stop offset="100%" stopColor="#718b69" stopOpacity="0" /></linearGradient></defs>
        {readings.length ? <polygon points={`0,126 ${points} 520,126`} fill="url(#chartFill)" /> : <path d="M0 49 C30 46 36 58 66 54 S111 51 142 59 S178 56 210 66 S257 60 286 71 S328 69 360 78 S405 76 436 89 S476 98 500 112 L520 126 L0 126Z" fill="url(#chartFill)" />}
        <polyline points={points} fill="none" stroke="#52684e" strokeWidth="3" vectorEffect="non-scaling-stroke" />
        <circle cx="500" cy="112" r="4" fill="#b8794e" stroke="#fffdf8" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      {detailed && <div className="chart-times"><span>YEST.</span><span>10AM</span><span>6PM</span><span>2AM</span><span>NOW</span></div>}
    </div>
  );
}

function HomePage({ plants, onSelect, onNavigate, onAdd }) {
  const thirsty = plants.some((plant) => plant.needsWater);
  return (
    <>
      <div className="page-intro"><div><span className="eyebrow">MONDAY, 08 JUNE · GOOD MORNING, JAMIE</span><h1>Your little patch of green.</h1><p>A little care goes a long way. Here’s how your plants are doing today.</p></div><button className="primary-button add-plant" onClick={onAdd}><Plus size={16} /> Add plant</button></div>
      <section className="notice-card"><span className="notice-icon"><Droplet size={20} /></span><div><strong>{thirsty ? "Basil is a little thirsty" : "Your plants are looking happy"}</strong><small>{thirsty ? "24% moisture · give it a drink today." : "All your plants are within their happy range."}</small></div><button aria-label="See watering" onClick={() => onNavigate("watering")}><ArrowUpRight size={18} /></button></section>
      <section className="plants-section"><SectionTitle title="Your plants" eyebrow={`${plants.length} PLANTS · 2 WATERING ZONES`} action="Add plant" onAction={onAdd} /><span className="live-status"><i /> LIVE · 9:41</span><div className="plant-grid">{plants.map((plant) => <PlantCard key={plant.id} plant={plant} onSelect={onSelect} />)}<button className="add-plant-card" onClick={onAdd}><span><Plus size={20} /></span><strong>Make room for more</strong><small>Add a new plant to your little patch.</small></button></div></section>
      <div className="home-lower"><section className="panel"><SectionTitle title="Next scheduled drink" action="See watering" onAction={() => onNavigate("watering")} /><div className="next-drink"><span className="schedule-icon"><CalendarDays size={18} /></span><div><strong>Herbs · tomorrow at 7:00 AM</strong><small>Sweet basil · Kitchen sill</small></div><ChevronRight size={16} /></div></section><section className="panel"><SectionTitle title="A good week for growing" /><div className="weekly-stats"><span><strong>12</strong><small>watering sessions</small></span><span><strong>+8%</strong><small>average growth</small></span><Sprout size={25} /></div></section></div>
    </>
  );
}

function GardenPage({ plants, onSelect, onAdd, search, onSearch }) {
  const filtered = plants.filter((plant) => `${plant.name} ${plant.location} ${plant.species}`.toLowerCase().includes(search.toLowerCase()));
  return (
    <>
      <div className="page-intro"><div><span className="eyebrow">YOUR LITTLE PATCH</span><h1>Your plants</h1><p>Get to know what’s growing in your home.</p></div><button className="primary-button add-plant" onClick={onAdd}><Plus size={16} /> Add plant</button></div>
      <div className="garden-toolbar"><label className="search-field"><Search size={16} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Find a plant..." /></label><button className="filter-button"><Settings2 size={15} /> All plants <ChevronDown size={13} /></button></div>
      <div className="section-meta"><span>{plants.length} PLANTS · 2 WATERING ZONES</span><span className="live-status"><i /> LIVE · 9:41</span></div>
      {filtered.length ? <div className="plant-grid garden-grid">{filtered.map((plant) => <PlantCard key={plant.id} plant={plant} onSelect={onSelect} />)}</div> : <div className="empty-state"><Leaf size={24} /><strong>No plants found</strong><span>Try another name or add a new plant.</span></div>}
    </>
  );
}

function PlantDetail({ plant, onBack, onWater, readings }) {
  return (
    <>
      <button className="back-button" onClick={onBack}><ArrowLeft size={16} /> Back to your plants</button>
      <div className="detail-photo" style={{ backgroundImage: `url("${plantImage(plant)}")` }}>{plant.needsWater && <span className="plant-badge"><Droplet size={12} /> Needs water</span>}</div>
      <div className="detail-title"><div><span className="eyebrow">PLANT PROFILE</span><h1>{plant.name}</h1><p>{plant.species} · {plant.location}</p></div><button className="icon-button" aria-label="More options"><MoreHorizontal size={19} /></button></div>
      <section className="detail-metrics"><Metric icon={Droplets} label="Moisture" value={plant.moisture} unit="%" /><Metric icon={Sun} label="Light · lux" value={plant.light} /><Metric icon={Thermometer} label="Temperature" value={plant.temperature} unit="°" /></section>
      <section className="panel soil-panel"><div className="panel-heading"><div><h2>Soil moisture</h2><span className="chart-legend"><i /> MOISTURE · IDEAL 35–60%</span></div><div className="range-picker"><button className="selected">24h</button><button>7d</button><button>30d</button></div></div><Chart detailed readings={readings} /><p className="chart-note">{plant.moisture < 35 ? "Below ideal since 6:20 AM · time for a drink." : "Looking good · soil moisture is in a healthy range."}</p></section>
      <div className="detail-lower"><section className="care-tip"><span className="tip-icon"><Sprout size={18} /></span><div><strong>A little basil wisdom</strong><p>Keep the roots gently moist. Aim for 35–60% moisture and 6 hours of bright light.</p></div></section><section className="water-cta"><div><span className="eyebrow">LAST WATERED · {plant.lastWatered.toUpperCase()}</span><strong>Ready for a little drink?</strong></div><button className="primary-button" onClick={() => onWater(plant.id)}>Water now <Droplets size={16} /></button></section></div>
    </>
  );
}

function WateringPage({ pumpState, onPump }) {
  const [enabled, setEnabled] = useState([true, true, false]);
  const watering = pumpState === "on";
  const toggle = (index) => setEnabled((current) => current.map((value, i) => i === index ? !value : value));
  return (
    <>
      <div className="page-intro"><div><span className="eyebrow">A GENTLE ROUTINE</span><h1>Watering</h1><p>Happy roots, without the guesswork.</p></div><button className="icon-button"><Settings2 size={18} /></button></div>
      <section className="watering-hero"><div className="watering-top"><span className="watering-pill"><i /> {watering ? "WATERING NOW" : "PAUSED"}</span><span className="eyebrow">MANUAL · ZONE A</span></div><div className="watering-focus"><div><span className="eyebrow">HERBS · SWEET BASIL</span><h2>{pumpState === "unknown" ? "—" : watering ? "ON" : "OFF"}</h2><p>{watering ? "Pump is running" : "Pump is stopped"}</p></div><span className="water-ring"><Droplets size={23} />{watering ? "ON" : "OFF"}</span></div><button className="stop-watering" onClick={() => onPump(watering ? "off" : "on")}>{watering ? "Stop watering" : "Resume watering"} <span><Check size={15} /></span></button><span className="watering-status">WATER FLOW · {watering ? "STEADY" : "PAUSED"}</span></section>
      <section className="watering-zones"><SectionTitle title="Your zones" eyebrow="2 ACTIVE ZONES" action="+ Add zone" /><div className="zone-card"><span className="zone-icon"><Droplets size={18} /></span><div><strong>Herbs</strong><small>Sweet basil · Kitchen sill</small><span className="zone-meta">NEXT · TOMORROW, 7:00 AM</span></div><button className={`toggle ${enabled[0] ? "on" : ""}`} onClick={() => toggle(0)} aria-label="Toggle herbs schedule"><i /></button></div><div className="zone-card"><span className="zone-icon"><Leaf size={18} /></span><div><strong>Leafy greens</strong><small>Monstera · Living room</small><span className="zone-meta">NEXT · WEDNESDAY, 8:30 AM</span></div><button className={`toggle ${enabled[1] ? "on" : ""}`} onClick={() => toggle(1)} aria-label="Toggle leafy greens schedule"><i /></button></div><div className="zone-card"><span className="zone-icon amber"><Sprout size={18} /></span><div><strong>Balcony herbs</strong><small>Rosemary · Balcony</small><span className="zone-meta">NO UPCOMING WATERING</span></div><button className={`toggle ${enabled[2] ? "on" : ""}`} onClick={() => toggle(2)} aria-label="Toggle balcony schedule"><i /></button></div></section>
      <section className="calendar-note"><CalendarDays size={18} /><div><strong>On the calendar</strong><span>7:00 AM · Herbs · Tomorrow</span><span>8:30 AM · Leafy greens · Wednesday</span></div><ArrowUpRight size={17} /></section>
    </>
  );
}

function DevicesPage({ onConnect, status }) {
  const nodes = Object.entries(status?.nodes ?? {});
  const devices = nodes.map(([id, node]) => [
    id,
    node.stale ? "Sensor stale" : "Sensor online",
    Droplets,
    node.stale ? "Offline" : "Online",
    `${Math.round(node.age_s)}s ago`,
  ]);
  return (
    <>
      <div className="page-intro"><div><span className="eyebrow">CONNECTED & GROWING</span><h1>Your devices</h1><p>A healthy connection for your garden.</p></div><button className="primary-button add-plant" onClick={onConnect}><Plus size={16} /> Connect a device</button></div>
      <section className="connection-card"><div className="connection-top"><span className="device-hub"><Radio size={20} /></span><span className="connection-live"><i /> Edge database</span></div><span className="eyebrow">EDGE · {status?.db ? "CONNECTED" : "UNAVAILABLE"}</span><h2>Your garden is in good hands.</h2><p>{status ? `Updated ${status.now}` : "Waiting for Edge status"}</p><div className="connection-stats"><span>{devices.length} <small>devices</small></span><span>{status?.daily_runtime_s ?? 0}s <small>daily runtime</small></span><span>{status?.db ? "LIVE" : "DOWN"} <small>database</small></span></div></section>
      <section><SectionTitle title="Your devices" eyebrow={`${devices.length} CONNECTED`} action="Manage" /><div className="device-list">{devices.map(([name, description, Icon, state, signal]) => <button className="device-row" key={name}><span className="device-icon"><Icon size={19} /></span><span className="device-copy"><strong>{name}</strong><small>{description}</small><small className="device-state"><i /> {state} · {signal}</small></span><ChevronRight size={17} /></button>)}</div></section>
      <div className="device-tip"><CircleAlert size={18} /><span><strong>A little tip</strong> Keep sensors close to your plants for the most accurate readings.</span></div>
    </>
  );
}

function AlertsPage({ plants, onNavigate }) {
  const thirsty = plants.find((plant) => plant.needsWater);
  return (
    <>
      <div className="page-intro"><div><span className="eyebrow">HERE WHEN YOU NEED US</span><h1>Little reminders</h1><p>A few helpful notes from your garden.</p></div></div>
      {thirsty ? <section className="alert-card"><span className="notice-icon"><Droplet size={20} /></span><div><span className="eyebrow">JUST NOW · WATERING</span><h2>{thirsty.name} could use a drink</h2><p>Soil moisture is at {thirsty.moisture}%. Your basil is happiest between 35–60%.</p><button className="text-button" onClick={() => onNavigate("garden")}>Take a look <ArrowUpRight size={14} /></button></div></section> : <div className="empty-state"><Check size={24} /><strong>All caught up</strong><span>Your plants are looking lovely.</span></div>}
      <section className="panel reminders"><SectionTitle title="Coming up" /><div className="next-drink"><span className="schedule-icon"><CalendarDays size={18} /></span><div><strong>Tomorrow, 7:00 AM · Herbs</strong><small>Sweet basil · Kitchen sill</small></div><ChevronRight size={16} /></div><div className="next-drink"><span className="schedule-icon"><CalendarDays size={18} /></span><div><strong>Wednesday, 8:30 AM · Leafy greens</strong><small>Monstera · Living room</small></div><ChevronRight size={16} /></div></section>
    </>
  );
}

function ProfilePage({ onNavigate, onSignOut }) {
  return (
    <>
      <div className="page-intro"><div><span className="eyebrow">YOUR LITTLE CORNER</span><h1>Profile</h1><p>Make yourself at home.</p></div></div>
      <section className="profile-card"><span className="avatar profile-avatar">JL</span><div><h2>Jamie Lee</h2><p>Plant parent since June 2024</p></div><button className="icon-button"><MoreHorizontal size={19} /></button></section>
      <section className="panel profile-options"><button onClick={() => onNavigate("devices")}><Radio size={18} /><span><strong>Connected devices</strong><small>Manage your Sprout Hub and sensors</small></span><ChevronRight size={17} /></button><button onClick={() => onNavigate("watering")}><Droplets size={18} /><span><strong>Watering preferences</strong><small>Make a routine that works for you</small></span><ChevronRight size={17} /></button><button><Bell size={18} /><span><strong>Notifications</strong><small>Gentle reminders for your plants</small></span><ChevronRight size={17} /></button></section>
      <button className="sign-out-button" onClick={onSignOut}>Sign out</button>
    </>
  );
}

function AuthPage({ onSubmit, error, busy }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  return (
    <main className="auth-page">
      <div className="auth-shell">
        <div className="auth-visual"><Logo /><div><span className="eyebrow">PLANT DREAMS, GROW HAPPINESS</span><h1>Make a little room for green.</h1><p>Your plants are happy you’re here.</p></div></div>
        <section className="auth-content">
          <div className="auth-heading"><span className="eyebrow">WELCOME BACK</span><h2>Welcome back.</h2><p>Log in to your Edge greenhouse.</p></div>
          <form className="auth-form" onSubmit={(event) => { event.preventDefault(); onSubmit(username, password); }}>
            <label>Username<input autoComplete="username" placeholder="admin" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
            <label>Password<input autoComplete="current-password" minLength={5} placeholder="Enter your password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
            {error && <p className="auth-error">{error}</p>}
            <button className="primary-button auth-submit" disabled={busy}>{busy ? "Connecting…" : "Log in"}<ArrowUpRight size={16} /></button>
          </form>
        </section>
      </div>
    </main>
  );
}

function Modal({ title, onClose, children }) {
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><span className="eyebrow">A LITTLE MORE GREEN</span><h2 id="modal-title">{title}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button></div>{children}</section></div>;
}

export default function App() {
  const [active, setActive] = useState("home");
  const [plants, setPlants] = useState(starterPlants);
  const [selectedPlant, setSelectedPlant] = useState(null);
  const [modal, setModal] = useState("");
  const [authChecked, setAuthChecked] = useState(false);
  const [authMode, setAuthMode] = useState("");
  const [authUser, setAuthUser] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [backend, setBackend] = useState({ status: null, latest: null, readings: [], events: [], settings: null });
  const [backendError, setBackendError] = useState("");
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState("");
  const [newPlant, setNewPlant] = useState({ name: "", location: "" });
  const [deviceId, setDeviceId] = useState("");
  const notify = (message) => { setToast(message); window.setTimeout(() => setToast(""), 2600); };

  const refreshBackend = useCallback(async () => {
    if (!authUser) return;
    const to = new Date().toISOString();
    const from = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    try {
      const [status, latest, readings, events, settings] = await Promise.all([
        apiFetch("/status"),
        apiFetch("/latest"),
        apiFetch(`/readings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=1000`),
        apiFetch("/events?limit=10"),
        apiFetch("/settings"),
      ]);
      setBackend({ status, latest, readings: readings.readings, events: events.events, settings });
      setBackendError("");
    } catch (error) {
      setBackendError(error instanceof Error ? error.message : "Cannot reach the Edge API");
    }
  }, [authUser]);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/auth/session")
      .then(({ user }) => {
        if (!cancelled) setAuthUser(user);
      })
      .catch(() => {
        if (!cancelled) setAuthMode("login");
      })
      .finally(() => {
        if (!cancelled) setAuthChecked(true);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!authUser) return undefined;
    refreshBackend();
    const timer = window.setInterval(refreshBackend, 5000);
    return () => window.clearInterval(timer);
  }, [authUser, refreshBackend]);

  useEffect(() => {
    const reading = backend.latest?.reading;
    if (!reading) return;
    setPlants((current) => current.map((plant, index) => index === 0 ? {
      ...plant,
      moisture: Math.round(reading.soil_pct),
      light: String(Math.round(reading.light_pct)),
      temperature: reading.t.toFixed(1),
      needsWater: reading.soil_pct < 35,
    } : plant));
  }, [backend.latest]);

  const login = async (username, password) => {
    setAuthBusy(true);
    setAuthError("");
    try {
      const { user } = await apiFetch("/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      setAuthUser(user);
      setAuthMode("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Login failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await apiFetch("/auth/logout", { method: "POST", body: "{}" });
    } catch {
      // Clear local UI even if the edge is unavailable.
    }
    setAuthUser(null);
    setAuthMode("login");
  };

  const pump = async (cmd, duration_s = 60) => {
    try {
      const body = cmd === "on" ? { cmd, duration_s, id: makeId() } : { cmd, id: makeId() };
      await apiFetch("/pump?wait_ms=4000", {
        method: "POST",
        body: JSON.stringify(body),
      });
      await refreshBackend();
      notify(cmd === "on" ? "Pump command sent." : "Pump stopped.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Pump command failed.");
    }
  };
  const navigate = (page) => { setActive(page); setSelectedPlant(null); setSearch(""); };
  const openPlant = (plant) => { setSelectedPlant(plant); setActive("garden"); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const waterPlant = async (id) => {
    await pump("on", 60);
    setPlants((current) => current.map((plant) => plant.id === id ? { ...plant, moisture: Math.min(plant.moisture + 22, 62), needsWater: false, lastWatered: "Just now" } : plant));
    setSelectedPlant((current) => current?.id === id ? { ...current, moisture: Math.min(current.moisture + 22, 62), needsWater: false, lastWatered: "Just now" } : current);
    notify("A refreshing drink for your plant.");
  };
  const addPlant = (event) => {
    event.preventDefault();
    const name = newPlant.name.trim();
    if (!name) return;
    setPlants((current) => [...current, {
      id: Date.now(), name, species: "New little friend", location: newPlant.location.trim() || "Choose a spot",
      moisture: 48, light: "2,400", temperature: "22.0", needsWater: false, lastWatered: "Not watered yet",
      image: "https://images.unsplash.com/photo-1485955900006-10f4d324d411?auto=format&fit=crop&w=1000&q=85",
    }]);
    setNewPlant({ name: "", location: "" });
    setModal("");
    setActive("garden");
    notify(`${name} is part of your garden now.`);
  };

  const title = selectedPlant?.name ?? [...navigation, { id: "profile", label: "Profile" }].find((item) => item.id === active)?.label;
  let page;
  if (selectedPlant) page = <PlantDetail plant={selectedPlant} onBack={() => setSelectedPlant(null)} onWater={waterPlant} readings={backend.readings} />;
  else if (active === "home") page = <HomePage plants={plants} onSelect={openPlant} onNavigate={navigate} onAdd={() => setModal("plant")} />;
  else if (active === "garden") page = <GardenPage plants={plants} onSelect={openPlant} onAdd={() => setModal("plant")} search={search} onSearch={setSearch} />;
  else if (active === "watering") page = <WateringPage pumpState={backend.status?.pump?.state ?? "unknown"} onPump={pump} />;
  else if (active === "devices") page = <DevicesPage status={backend.status} onConnect={() => setModal("device")} />;
  else if (active === "alerts") page = <AlertsPage plants={plants} onNavigate={navigate} />;
  else page = <ProfilePage onNavigate={navigate} onSignOut={signOut} />;

  if (!authChecked) {
    return <main className="auth-page"><section className="auth-content"><p>Connecting to the Edge database…</p></section></main>;
  }

  if (authMode) {
    return <AuthPage onSubmit={login} error={authError} busy={authBusy} />;
  }

  return (
    <div className="app-shell">
      <Sidebar active={selectedPlant ? "garden" : active} onNavigate={navigate} />
      <main className="main-area">
        <header className="mobile-header"><Logo /><button className="avatar" onClick={() => navigate("profile")}>{authUser?.username?.slice(0, 2).toUpperCase() ?? "JL"}</button></header>
        <header className="topbar"><div className="breadcrumb"><span>My garden</span><ChevronRight size={14} /><strong>{title}</strong></div><div className="topbar-actions"><span className="weather-chip"><Sun size={15} /> {backend.latest?.reading?.t?.toFixed(1) ?? "—"}° <small>{backend.status?.db ? "DB live" : "DB unavailable"}</small></span><button className="icon-button alert-button" aria-label="Alerts" onClick={() => navigate("alerts")}><Bell size={19} /><i /></button><button className="avatar" onClick={() => navigate("profile")}>{authUser?.username?.slice(0, 2).toUpperCase() ?? "JL"}</button></div></header>
        <div className="content-wrap"><div className="page-content">{page}</div><footer className="page-footer">Made with a little love for your plants <Sprout size={14} /></footer></div>
      </main>
      <Navigation active={selectedPlant ? "garden" : active} onNavigate={navigate} mobile />
      {modal === "plant" && <Modal title="Add a new plant" onClose={() => setModal("")}><form className="modal-form" onSubmit={addPlant}><label>What should we call it?<input autoFocus required value={newPlant.name} onChange={(event) => setNewPlant((current) => ({ ...current, name: event.target.value }))} placeholder="e.g. Little fern" /></label><label>Where does it live?<input value={newPlant.location} onChange={(event) => setNewPlant((current) => ({ ...current, location: event.target.value }))} placeholder="e.g. Bedroom shelf" /></label><button className="primary-button modal-submit"><Plus size={16} /> Add to my garden</button></form></Modal>}
      {modal === "device" && <Modal title="Connect a device" onClose={() => setModal("")}><form className="modal-form" onSubmit={(event) => { event.preventDefault(); setModal(""); notify(`Device ${deviceId} is registered by the Edge sensor firmware.`); setDeviceId(""); }}><p className="modal-description">Sensor devices register automatically when they send CoAP data to Edge.</p><label>Device ID<input autoFocus required value={deviceId} onChange={(event) => setDeviceId(event.target.value)} placeholder="e.g. SPROUT-042" /></label><button className="primary-button modal-submit"><Radio size={16} /> Check device</button></form></Modal>}
      {toast && <div className="toast"><span><Check size={14} /></span>{toast}</div>}
      {backendError && <div className="toast"><span><CircleAlert size={14} /></span>{backendError}</div>}
    </div>
  );
}
