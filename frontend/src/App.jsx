import { Summary, Analytics, Health } from "./Insights";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bell,
  ChevronRight,
  CircleAlert,
  Droplets,
  Flower2,
  Home,
  Plus,
  Radio,
  ChartSpline,
  Search,
  Sprout,
  UserRound,
} from "lucide-react";
import { api, plantViews, time } from "./edge";
import { AccountsPanel, ChangePasswordPanel, NetworkCard, SoilCalibration } from "./EdgeTools";
import { Detail, PlantCard, PlantEditor } from "./Garden";
import { Watering, History } from "./Watering";

const navigation = [
  ["home", "Home", Home],
  ["garden", "Garden", Flower2],
  ["watering", "Watering", Droplets],
  ["devices", "System health", Radio],
  ["alerts", "Alerts", Bell],
  ["analytics", "Analytics", ChartSpline],
  ["profile", "Profile", UserRound],
];
function Logo() {
  return (
    <a className="brand" href="/">
      <Sprout size={21} strokeWidth={1.8} />
      <span>sprout</span>
    </a>
  );
}

function Navigation({ active, navigate, count, mobile = false }) {
  return (
    <nav className={mobile ? "bottom-nav" : "side-nav"} aria-label="Main navigation">
      {navigation.slice(0, -1).map(([id, label, Icon]) => (
        <button
          key={id}
          className={(mobile ? "bottom-nav-item" : "nav-link") + (id === active ? " active" : "")}
          onClick={() => navigate(id)}
        >
          <span className={mobile ? "bottom-icon" : undefined}>
            <Icon size={18} />
            {mobile && id === "alerts" && count > 0 && <i />}
          </span>
          {mobile && id === "devices" ? "Health" : label}
          {!mobile && id === "alerts" && count > 0 && <small className="nav-count">{count}</small>}
        </button>
      ))}
    </nav>
  );
}

function AuthPage({ onSubmit, error, busy }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  return (
    <main className="auth-page">
      <div className="auth-shell">
        <div className="auth-visual">
          <Logo />
          <div>
            <span className="eyebrow">PLANT DREAMS, GROW HAPPINESS</span>
            <h1>Make a little room for green.</h1>
            <p>Your plants are happy you’re here.</p>
          </div>
        </div>
        <section className="auth-content">
          <div className="auth-heading">
            <span className="eyebrow">WELCOME BACK</span>
            <h2>Welcome back.</h2>
            <p>Log in to your Edge greenhouse.</p>
          </div>
          <form
            className="auth-form"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit(username, password);
            }}
          >
            <label>
              Username
              <input
                autoComplete="username"
                placeholder="admin"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                required
              />
            </label>
            <label>
              Password
              <input
                autoComplete="current-password"
                minLength={5}
                placeholder="Enter your password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            {error && <p className="auth-error">{error}</p>}
            <button className="primary-button auth-submit" disabled={busy}>
              {busy ? "Connecting…" : "Log in"}
              <ArrowUpRight size={16} />
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}

function Password({ onChanged }) {
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await api("/auth/password", { method: "POST", body });
      onChanged();
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <main className="auth-page">
      <section className="panel">
        <h2>Change your password</h2>
        <form className="modal-form" onSubmit={submit}>
          <label>
            Current password
            <input type="password" autoComplete="current-password" name="current_password" required />
          </label>
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              minLength={5}
              maxLength={128}
              name="new_password"
              required
            />
          </label>
          <button className="primary-button">Save and sign in again</button>
          {error && <p role="alert">{error}</p>}
        </form>
      </section>
    </main>
  );
}

export default function App() {
  const [user, setUser] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    function reset(event) {
      setUser(event.detail === "password_change_required" ? { must_change_password: true } : null);
    }
    window.addEventListener("session-reset", reset);
    api("/auth/session", { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8500)]) })
      .then(({ user }) => {
        if (!abort.signal.aborted) setUser(user);
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setUser(null);
          if (e.status !== 401) setError("Cannot reach Edge. Try signing in again.");
        }
      });
    return () => {
      abort.abort();
      window.removeEventListener("session-reset", reset);
    };
  }, []);
  async function signIn(username, password) {
    setBusy(true);
    setError("");
    try {
      const result = await api("/auth/login", { method: "POST", body: { username, password } });
      setUser(result.user);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (user === undefined) return <main className="auth-page">Connecting to Edge…</main>;
  if (!user) return <AuthPage onSubmit={signIn} error={error} busy={busy} />;
  if (user.must_change_password) return <Password onChanged={() => setUser(null)} />;
  return <Dashboard key={user.id} user={user} signedOut={() => setUser(null)} />;
}

const sources = ["status", "settings", "garden", "latest", "events"];
function useDashboard() {
  const [data, setData] = useState({});
  const [errors, setErrors] = useState([]);
  const running = useRef(null);
  const refresh = useCallback(async () => {
    running.current?.abort();
    const request = new AbortController();
    running.current = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(4500)]);
    const results = await Promise.allSettled(sources.map((key) => api("/" + key, { signal })));
    if (request.signal.aborted) return;
    const update = {};
    const failed = [];
    results.forEach((r, i) => {
      const key = sources[i];
      if (r.status === "fulfilled") update[key] = r.value;
      else failed.push(key);
    });
    setData((previous) => ({ ...previous, ...update }));
    setErrors(failed);
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      clearInterval(timer);
      running.current?.abort();
    };
  }, [refresh]);
  return { data, errors, refresh };
}

function Dashboard({ user, signedOut }) {
  const [active, setActive] = useState("home");
  const [selected, setSelected] = useState("");
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const [logoutError, setLogoutError] = useState("");
  const { data, errors, refresh } = useDashboard();
  const { garden, status, settings } = data;
  const offline = errors.includes("status");
  const plants = plantViews(data);
  const alarms = status?.alarms ?? [];
  const item = plants.find((p) => p.key === selected);
  const admin = user.role === "admin" && garden && !errors.includes("garden");
  const initials = user.username.slice(0, 2).toUpperCase();
  const title = navigation.find(([id]) => id === active)[1];
  const navigate = (page) => {
    setSelected("");
    setActive(page);
    setSearch("");
    window.scrollTo(0, 0);
  };
  const nav = { active, navigate, count: alarms.length };
  const water = () => navigate("watering");
  const showPlant = (key) => {
    navigate("garden");
    setSelected(key);
  };
  async function logout() {
    try {
      await api("/auth/logout", { method: "POST", body: {} });
      signedOut();
    } catch {
      setLogoutError("Sign out failed. Retry once Edge is reachable.");
    }
  }
  const filtered = plants.filter((p) =>
    [p.name, p.location, p.species, p.device_uid]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const cards = (
    <div className="plant-grid">
      {filtered.map((p) => (
        <PlantCard key={p.key} item={p} select={showPlant} />
      ))}
    </div>
  );
  const empty = !filtered.length && (
    <section className="panel empty">
      <Sprout size={32} />
      <h2>
        {search ? "No matching plants" : !garden ? "Waiting for garden data" : "Your garden is ready"}
      </h2>
      <p>
        {search
          ? "Try another plant name or node ID."
          : "Sensor nodes appear automatically after their first report. An admin can assign them to plants."}
      </p>
    </section>
  );
  const home = active === "home";
  const issue = plants.find((p) => p.label);
  let page;
  if (item)
    page = (
      <Detail
        item={item}
        edit={admin ? setEditing : null}
        back={() => navigate("garden")}
        settings={settings}
        water={water}
      />
    );
  else if (home || active === "garden")
    page = (
      <>
        <div className="page-intro">
          <div>
            <span className="eyebrow">
              {new Date()
                .toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })
                .toUpperCase()}
            </span>
            <h1>{home ? "Your little patch of green." : "Your garden"}</h1>
            <p>
              {garden
                ? garden.plants.length +
                  (garden.plants.length === 1 ? " plant" : " plants") +
                  " · " +
                  garden.devices.length +
                  (garden.devices.length === 1 ? " sensor node" : " sensor nodes")
                : "Connecting to your garden…"}
            </p>
          </div>
          {admin && (
            <button className="primary-button add-plant" onClick={() => setEditing({})}>
              <Plus size={16} />
              Add plant
            </button>
          )}
        </div>
        {home && <Summary status={offline ? null : status} navigate={navigate} />}
        {home ? (
          <section className="notice-card">
            <span className="notice-icon">
              <Droplets size={20} />
            </span>
            <div>
              <strong>Shared pump · {offline ? "unknown" : (status?.pump.state ?? "unknown")}</strong>
              <small>
                {issue
                  ? issue.name + " · " + issue.label
                  : settings
                    ? "Automatic watering " +
                      (settings.auto_enabled ? "enabled" : "disabled") +
                      " · Thresholds " +
                      settings.low_threshold +
                      "–" +
                      settings.high_threshold +
                      "%"
                    : "Waiting for settings"}
              </small>
            </div>
            <button onClick={water} aria-label="Open watering">
              <ArrowUpRight size={18} />
            </button>
          </section>
        ) : (
          <label className="search-field garden-search">
            <Search size={17} />
            <input
              placeholder="Search by plant or sensor"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        )}
        <div className="section-title">
          <h2>Plants & sensors</h2>
          {home && (
            <button className="text-button" onClick={() => navigate("garden")}>
              View garden <ArrowUpRight size={14} />
            </button>
          )}
        </div>
        {cards}
        {empty}
        {home && (
          <div className="home-lower">
            <History events={data.events?.events.slice(0, 3)} />
            <section className="panel">
              <div className="section-title">
                <h2>Edge status</h2>
              </div>
              <p>Database · {offline || !status ? "Unknown" : status.db ? "Online" : "Buffering"}</p>
              <p>Latest report · {time(data.latest?.reading?.ts)}</p>
              <button className="text-button" onClick={() => navigate("alerts")}>
                Active alerts · {status ? alarms.length : "—"} <ChevronRight size={15} />
              </button>
            </section>
          </div>
        )}
      </>
    );
  else if (active === "watering")
    page = (
      <Watering
        data={data}
        user={user}
        refresh={refresh}
        offline={offline || errors.includes("settings")}
      />
    );
  else if (active === "analytics")
    page = <Analytics plants={plants} settings={settings} />;
  else if (active === "devices")
    page = (
      <>
        <section className="panel">
          <Health status={offline ? null : status} />
          <p>Sensor nodes register on their first valid CoAP report. Select a node to see its history.</p>
          {plants
            .filter((p) => p.device_uid)
            .map((p) => (
              <button key={p.key} className="reading-row" onClick={() => showPlant(p.key)}>
                <Radio size={18} />
                <div>
                  <strong>{p.device_uid}</strong>
                  <small>{time(p.reading?.ts)}</small>
                </div>
                <span>{offline ? "Unknown" : p.stale ? "Stale" : "Online"}</span>
                <ChevronRight size={16} />
              </button>
            ))}
          <div className="reading-row">
            <Droplets size={18} /> Main pump · {offline ? "unknown" : (status?.pump.state ?? "unknown")}
          </div>
        </section>
        <SoilCalibration
          latest={data.latest?.reading}
          settings={settings}
          status={status}
          canWrite={user.role === "admin" && !offline}
          onCalibrated={refresh}
        />
        <NetworkCard network={status?.network} />
      </>
    );
  else if (active === "alerts")
    page = (
      <section className="panel">
        {!alarms.length && <p>{status && !offline ? "No active alerts." : "Waiting for alarm status."}</p>}
        {alarms.map((a) => (
          <article className="reading-row" key={a.code}>
            <CircleAlert size={19} />
            <div>
              <strong>{a.message}</strong>
              <small>
                {a.code} · {time(a.since)}
              </small>
            </div>
            {a.severity}
          </article>
        ))}
      </section>
    );
  else
    page = (
      <>
        <section className="panel">
          <div className="reading-row">
            <UserRound size={20} />
            {user.username} · {user.role}
          </div>
          <button className="sign-out-button" onClick={logout}>
            Sign out
          </button>
          {logoutError && <p role="alert">{logoutError}</p>}
        </section>
        <ChangePasswordPanel onChanged={signedOut} />
        {user.role === "admin" && (
          <AccountsPanel
            currentUser={user}
            onCurrentUser={(next) => {
              if (next.disabled) signedOut();
            }}
          />
        )}
      </>
    );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Logo />
        <span className="nav-caption">YOUR SPACE</span>
        <Navigation {...nav} />
        <div className="sidebar-bottom">
          <button className="profile-link" onClick={() => navigate("profile")}>
            <span className="avatar">{initials}</span>
            <span>
              <strong>{user.username}</strong>
              <small>{user.role}</small>
            </span>
            <ChevronRight size={17} />
          </button>
        </div>
      </aside>
      <main className="main-area">
        <header className="mobile-header">
          <Logo />
          <button className="avatar" onClick={() => navigate("profile")}>
            {initials}
          </button>
        </header>
        <header className="topbar">
          <div className="breadcrumb">
            <span>My garden</span>
            <ChevronRight size={14} />
            <strong>{title}</strong>
          </div>
          <button className="text-button" onClick={refresh}>
            {offline ? "Reconnect" : "Refresh"} ↻
          </button>
        </header>
        <div className="content-wrap">
          {errors.length > 0 && (
            <p className="notice-card" role="alert">
              Last known data · unavailable now — {errors.join(", ")}. Retrying automatically.
            </p>
          )}
          {!item && !home && active !== "garden" && (
            <div className="page-intro">
              <h1>{title}</h1>
            </div>
          )}
          {page}
        </div>
      </main>
      <Navigation {...nav} mobile />
      {editing && (
        <PlantEditor
          initial={editing}
          garden={garden}
          close={() => setEditing(null)}
          saved={() => {
            setEditing(null);
            navigate("garden");
            refresh();
          }}
        />
      )}
    </div>
  );
}
