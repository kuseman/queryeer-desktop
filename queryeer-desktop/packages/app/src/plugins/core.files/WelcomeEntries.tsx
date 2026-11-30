import { useEffect, useState, type ComponentType } from "react";
import type { RecentFileEntry } from "@queryeer/api/shell/Api";
import { fileUriToPath } from "@queryeer/api/files/Resolvers";
import { WelcomeLink } from "../core.layout/WelcomePage";

/** The welcome page shows this many recent files. */
export const WELCOME_RECENT_FILES = 8;

/** New for each type File → New offers, then Open File. */
export function NewFileLinks({
  options,
  onNew,
  onOpen
}: {
  options: readonly { mimeType: string; label: string; icon: ComponentType<{ className?: string }> }[];
  onNew: (mimeType: string) => void;
  onOpen: () => void;
}) {
  return (
    <>
      {options.map((option) => (
        <WelcomeLink key={option.mimeType} icon={<option.icon />} label={`New ${option.label}`} onClick={() => onNew(option.mimeType)} />
      ))}
      <WelcomeLink icon="go-to-file" label="Open File..." onClick={onOpen} />
    </>
  );
}

function splitPath(uri: string): { name: string; folder: string } {
  let path = uri;
  try {
    path = uri.startsWith("file:") ? fileUriToPath(uri) : uri;
  } catch {
    // shown as it is
  }
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index === -1 ? { name: path, folder: "" } : { name: path.slice(index + 1), folder: path.slice(0, index) };
}

/**
 * The recent files, read when the welcome page shows and again after one is opened (a missing one may have been removed
 * from the list); nothing when there are none. Each opens by its URI.
 */
export function RecentFileLinks({ load, open }: { load: () => Promise<RecentFileEntry[]>; open: (uri: string) => Promise<void> }) {
  const [entries, setEntries] = useState<RecentFileEntry[] | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    load()
      .then((result) => {
        if (current) {
          setEntries(result.slice(0, WELCOME_RECENT_FILES));
        }
      })
      .catch(() => {
        if (current) {
          setEntries([]);
        }
      });
    return () => {
      current = false;
    };
  }, [load, revision]);
  if (!entries || entries.length === 0) {
    return null;
  }
  return (
    <>
      {entries.map((entry) => {
        const { name, folder } = splitPath(entry.uri);
        return (
          <WelcomeLink
            key={entry.uri}
            icon="file"
            label={name}
            hint={folder}
            title={entry.uri}
            onClick={() => void open(entry.uri).finally(() => setRevision((value) => value + 1))}
          />
        );
      })}
    </>
  );
}
