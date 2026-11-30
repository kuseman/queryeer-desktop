import { useEffect, useState } from "react";
import { WelcomeLink } from "../core.layout/WelcomePage";

export const DOCUMENTATION_URL = "https://github.com/kuseman/queryeer-desktop#readme";

/** The welcome page's Learn entries: What's New for this version, keyboard shortcuts, the documentation and About. */
export function LearnWelcome({
  appVersion,
  whatsNew,
  shortcuts,
  documentation,
  about
}: {
  appVersion: () => Promise<string>;
  whatsNew: () => void;
  shortcuts: () => void;
  documentation: () => void;
  about: () => void;
}) {
  const [version, setVersion] = useState<string | undefined>(undefined);
  useEffect(() => {
    let current = true;
    appVersion()
      .then((value) => {
        if (current) {
          setVersion(value);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [appVersion]);
  return (
    <>
      <WelcomeLink icon="sparkle" label="What's New" {...(version ? { hint: `in ${version}` } : {})} onClick={whatsNew} />
      <WelcomeLink icon="keyboard" label="Keyboard Shortcuts" onClick={shortcuts} />
      <WelcomeLink icon="book" label="Documentation" hint="GitHub" onClick={documentation} />
      <WelcomeLink icon="info" label="About Queryeer" onClick={about} />
    </>
  );
}
