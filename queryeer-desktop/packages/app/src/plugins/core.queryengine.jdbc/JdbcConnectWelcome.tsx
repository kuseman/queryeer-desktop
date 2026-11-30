import { useEffect, useState } from "react";
import { WelcomeLink } from "../core.layout/WelcomePage";
import { subscribeEffectiveSettings } from "../core.settings/service";
import { getConfiguredJdbcConnections } from "./jdbc-settings";

/** The welcome page's Connect entry while there are no database connections: it opens their settings. */
export function JdbcConnectWelcome({ openSettings }: { openSettings: () => void }) {
  const [count, setCount] = useState(() => getConfiguredJdbcConnections().length);
  useEffect(() => subscribeEffectiveSettings(() => setCount(getConfiguredJdbcConnections().length)), []);
  if (count > 0) {
    return null;
  }
  return <WelcomeLink icon="database" label="Add a Database Connection..." hint="JDBC" onClick={openSettings} />;
}
