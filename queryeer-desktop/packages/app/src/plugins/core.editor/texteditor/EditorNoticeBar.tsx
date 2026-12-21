import { useSyncExternalStore } from "react";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { Button } from "../../../renderer/components/Controls";
import { getEditorNotice, getEditorNoticesVersion, subscribeEditorNotices } from "./editor-notices";

/** The notice for the file in a text editor, as a bar above it; nothing when there is none. */
export function EditorNoticeBar({ file }: { file?: FileEntity }): JSX.Element | null {
  useSyncExternalStore(subscribeEditorNotices, getEditorNoticesVersion);
  const notice = getEditorNotice(file);
  if (!notice) {
    return null;
  }
  return (
    <div className={`text-editor-notice text-editor-notice-${notice.severity}`} role="status">
      <span className={`codicon codicon-${notice.severity === "warning" ? "warning" : "info"}`} aria-hidden="true" />
      <div className="text-editor-notice-text">
        <strong>{notice.title}</strong>
        <span>{notice.message}</span>
      </div>
      {notice.action && <Button onClick={notice.action.run}>{notice.action.label}</Button>}
    </div>
  );
}
