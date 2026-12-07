import { useEffect, useState } from "react";
import type { SettingsRegistry } from "@queryeer/api/settings/SettingsExtension";
import { getConfiguredJdbcConnections } from "./jdbc-settings";

/** The welcome page's Connect entry while there are no database connections: it opens their settings. */
export function JdbcConnectWelcome({ settings, openSettings }: { settings: Pick<SettingsRegistry, "subscribe">; openSettings: () => void }) {
  const [count, setCount] = useState(() => getConfiguredJdbcConnections().length);
  useEffect(() => {
    const subscription = settings.subscribe(() => setCount(getConfiguredJdbcConnections().length));
    return () => subscription.dispose();
  }, [settings]);
  if (count > 0) {
    return null;
  }
  // The welcome page's link style (public since 0.26)
  return (
    <button type="button" className="welcome-link" onClick={openSettings}>
      <span className="codicon codicon-database" aria-hidden="true" />
      <span className="welcome-link-label">Add a Database Connection...</span>
      <span className="welcome-link-hint">JDBC</span>
    </button>
  );
}
