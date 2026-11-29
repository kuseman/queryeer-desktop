import { useEffect, useState } from "react";
import { getJdbcDriverManagementService } from "./jdbc-driver-management-service";

type Props = {
  dialectId: string;
  readonly: boolean;
  /** Shown when core doesn't manage the dialect's driver: where to place it by hand */
  manualHint: JSX.Element;
};

/**
 * What a connection's dialect needs before it can connect: install its driver, restart the backend after an
 * install, or (for a driver core doesn't manage) place the JAR by hand. Nothing when the driver is there.
 */
export function JdbcDriverNotice({ dialectId, readonly, manualHint }: Props): JSX.Element | null {
  const service = getJdbcDriverManagementService();
  const [state, setState] = useState(() => service.driverStateFor(dialectId));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setState(service.driverStateFor(dialectId));
    return service.subscribe(() => setState(service.driverStateFor(dialectId)));
  }, [service, dialectId]);

  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  if (state === "installed") {
    return null;
  }
  if (state === "unmanaged") {
    return <div className="jdbc-settings-cell">{manualHint}</div>;
  }
  const name = service.getStatuses().find((status) => status.contribution.dialectId === dialectId)?.contribution.displayName ?? "The driver";
  return (
    <div className="jdbc-settings-cell jdbc-driver-notice" role="status">
      {state === "missing" ? (
        <>
          <span>{name} isn't installed. Queryeer can't connect until it is.</span>
          <button
            type="button"
            className="jdbc-settings-button"
            disabled={readonly || busy}
            onClick={() => void run(() => service.installWithFeedback(dialectId))}
          >
            {busy ? "Installing..." : "Install driver"}
          </button>
        </>
      ) : state === "incomplete" ? (
        <>
          <span>{name}&apos;s files don&apos;t match, so it may not load. Updating it repairs it.</span>
          <button type="button" className="jdbc-settings-button" onClick={() => void service.openSettings()}>
            Open driver settings
          </button>
        </>
      ) : (
        <>
          <span>{name} is installed and works after the backend restarts.</span>
          <button
            type="button"
            className="jdbc-settings-button"
            disabled={readonly || busy}
            onClick={() => void run(() => service.restartBackend())}
          >
            {busy ? "Restarting..." : "Restart backend"}
          </button>
        </>
      )}
    </div>
  );
}
