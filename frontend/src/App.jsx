import { Summary } from "./Insights";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight, Sprout, UserRound } from "lucide-react";
import { SymbolIcon } from "./Symbol";
import { Alerts } from "./Alerts";
import { api, plantViews, time } from "./edge";
import { AccountsPanel, ChangePasswordPanel, PlantProfilePanel } from "./EdgeTools";
import { Detail, PlantCard } from "./Garden";
import { Watering } from "./Watering";

const navigation = [
  ["home", "Home", "home"],
  ["garden", "Plant profile", "potted_plant"],
  ["watering", "Watering", "water_drop"],
  ["alerts", "Alerts", "notifications"],
  ["profile", "Profile"],
];

function Logo() {
  return (
    <a className="brand" href="/">
      <span className="icon-box">
        <SymbolIcon name="eco" />
      </span>
      sprout
    </a>
  );
}

function Navigation({ active, navigate, count }) {
  return (
    <nav className="side-nav" aria-label="Primary navigation">
      {navigation.slice(0, -1).map(([id, label, icon]) => (
        <button
          key={id}
          className="nav-link"
          aria-current={id === active ? "page" : undefined}
          onClick={() => navigate(id)}
        >
          <SymbolIcon name={icon} />
          {label}
          {id === "alerts" && count > 0 && <small className="nav-count">{count}</small>}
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
        </div>
        <section className="auth-content">
          <div className="auth-heading">
            <h2>Sign in to Edge</h2>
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
  const [menu, setMenu] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [active, setActive] = useState("home");
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [logoutError, setLogoutError] = useState("");
  const { data, errors, refresh } = useDashboard();
  const { garden, status, settings } = data;
  const offline = errors.includes("status");
  const plants = plantViews({ ...data, status: offline ? null : status });
  const alarms = status?.alarms ?? [];
  const item = plants.find((p) => p.key === selected);
  const initials = user.username.slice(0, 2).toUpperCase();
  const title = navigation.find(([id]) => id === active)[1];
  const navigate = (page) => {
    setMenu(false);
    setSelected("");
    setActive(page);
    setSearch("");
    window.scrollTo(0, 0);
  };
  async function manualRefresh() {
    setUpdating(true);
    try {
      await refresh();
    } finally {
      setUpdating(false);
    }
  }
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
  const filtered = plants.filter((sensor) =>
    sensor.device_uid.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const cards = (
    <div className="plant-grid">
      {filtered.map((p) => (
        <PlantCard
          key={p.key}
          item={p}
          select={showPlant}
          settings={settings}
          refresh={active === "home" ? manualRefresh : undefined}
          updating={updating}
        />
      ))}
    </div>
  );
  const empty = !filtered.length && (
    <section className="panel empty">
      <Sprout size={32} />
      <h2>{search ? "No matching sensors" : !garden ? "Loading sensors…" : "No sensor readings yet"}</h2>
    </section>
  );
  const home = active === "home";
  let page;
  if (item) page = <Detail item={item} back={() => navigate("garden")} settings={settings} water={water} />;
  else if (home || active === "garden")
    page = (
      <>
        <div className="page-intro">
          <h1>{home ? "Overview" : "Plant profile"}</h1>
          <p>
            {home
              ? "Live pump status, irrigation runtime, and sensor node health across your edge network."
              : "Configure the active plant profile for the shared pump and inspect paired sensor nodes."}
          </p>
        </div>
        {home ? (
          <Summary status={offline ? null : status} settings={settings} navigate={navigate} />
        ) : (
          <PlantProfilePanel canWrite={user.role === "admin" && !offline} onSaved={refresh} />
        )}
        <div className={home ? "split" : "paired"}>
          <section aria-label="Sensor nodes">
            <div className="section-title">
              <h2>Sensor nodes {!home && <small className="count">{plants.length}</small>}</h2>
              {home ? (
                <button className="text-button" onClick={() => navigate("garden")}>
                  Plant profile <SymbolIcon name="north_east" size={16} />
                </button>
              ) : (
                <label className="search-field">
                  <SymbolIcon name="search" />
                  <input
                    type="search"
                    aria-label="Search sensor nodes"
                    placeholder="Search sensor nodes"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              )}
            </div>
            {cards}
            {empty}
          </section>
          {home && <Alerts compact alarms={alarms} ready={status && !offline} navigate={navigate} />}
        </div>
      </>
    );
  else if (active === "watering")
    page = (
      <Watering data={data} user={user} refresh={refresh} offline={offline || errors.includes("settings")} />
    );
  else if (active === "alerts") page = <Alerts alarms={alarms} ready={status && !offline} />;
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
      <aside
        className="sidebar"
        onKeyDown={(e) => {
          if (e.key === "Escape") setMenu(false);
        }}
      >
        <div className="brand-bar">
          <Logo />
          <button
            className="menu-toggle"
            aria-label="Toggle navigation"
            aria-controls="navigation"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <SymbolIcon name={menu ? "close" : "menu"} />
          </button>
        </div>
        <div id="navigation" className={menu ? "expanded" : ""}>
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
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <div>
            <span className="edge-pill">
              <span className={"dot " + (offline ? "offline" : status ? "online" : "")} />
              Edge
            </span>
            <span className="gateway">
              Local gateway · {plants.length} {plants.length === 1 ? "node" : "nodes"} paired
            </span>
          </div>
          <div>
            {status && (
              <span className="sync-time">
                {offline ? "Last seen" : "Synced"} {time(status.now)}
              </span>
            )}
            <button className="secondary-button" disabled={updating} onClick={manualRefresh}>
              <SymbolIcon name="refresh" size={18} />
              {updating ? "Refreshing…" : offline ? "Reconnect" : "Refresh"}
            </button>
          </div>
        </header>
        <div className="content-wrap">
          {errors.length > 0 && (
            <p className="notice-card" role="alert">
              Last known data · unavailable now — {errors.join(", ")}. Retrying automatically.
            </p>
          )}
          {!item && !home && active !== "garden" && active !== "alerts" && (
            <div className="page-intro">
              <h1>{title}</h1>
              {active === "watering" && (
                <p>Manual pump override, actuator diagnostics, and automated controller limits.</p>
              )}
            </div>
          )}
          {page}
        </div>
      </main>
    </div>
  );
}
