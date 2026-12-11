import { useState } from "react";
import { quotaRequest } from "../exile/circles";

const CLUBS = [
  [795535395, "The Agency"],
  [288603646, "Salvation"],
  [702265397, "Exile III"],
  [294758991, "AG SL7"],
];

export default function QuotaAdmin({ onSaved, onLoginChange }) {
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [quotas, setQuotas] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function login(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const auth = await quotaRequest("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const current = await quotaRequest("/api/exile/quotas");
      setQuotas(current);
      setToken(auth.token);
      onLoginChange(true);
      setPassword("");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const current = await quotaRequest("/api/exile/quotas", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(quotas),
      });
      setQuotas(current);
      onSaved();
      setMessage("Weekly quotas saved. Check your username again to see the updated target.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="ExileQuota-admin">
      <summary>Admin</summary>
      <div className="ExileQuota-admin-panel">
      {token ? (
        <form onSubmit={save}>
          {CLUBS.map(([id, name]) => (
            <label key={id}>
              {name} weekly fans
              <input
                type="number"
                min="0"
                max="1000000000"
                step="1"
                required
                disabled={busy}
                value={quotas[id] ?? ""}
                onChange={(event) => setQuotas({ ...quotas, [id]: event.target.value === "" ? "" : Number(event.target.value) })}
              />
            </label>
          ))}
          <button disabled={busy}>Save quotas</button>
          <button type="button" disabled={busy} onClick={() => { setToken(""); setQuotas(null); setMessage(""); onLoginChange(false); }}>Log out</button>
        </form>
      ) : (
        <form onSubmit={login}>
          <label>
            Admin username
            <input autoComplete="username" required value={username} onChange={(event) => setUsername(event.target.value)} />
          </label>
          <label>
            Password
            <input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <button disabled={busy}>Log in</button>
        </form>
      )}
      <p role="status">{busy ? "Please wait…" : message}</p>
      </div>
    </details>
  );
}
