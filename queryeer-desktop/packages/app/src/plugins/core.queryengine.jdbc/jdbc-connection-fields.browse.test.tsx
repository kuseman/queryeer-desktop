import React, { act, forwardRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { JdbcConnectionSetupDefinition } from "@queryeer/jdbc-api";
import { JdbcConnectionFieldsForm } from "./jdbc-connection-fields";
import { setJdbcPluginContext } from "./jdbc-context";

const setup: JdbcConnectionSetupDefinition = {
  fields: [
    { id: "folder", label: "Folder", type: "FOLDER_PATH", required: false },
    { id: "file", label: "File", type: "FILE_PATH", required: false }
  ]
};

const plainButton = forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>((props, ref) => <button ref={ref} {...props} />);
const plainInput = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => <input ref={ref} {...props} />);

describe("JdbcConnectionFieldsForm's path fields", () => {
  let rootElement: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.appendChild(rootElement);
    root = createRoot(rootElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    rootElement.remove();
    setJdbcPluginContext(undefined);
  });

  it("browses with the plugin API's dialogs, not Queryeer's shell", async () => {
    const showOpenFolder = vi.fn(async () => ({ canceled: false, folderPath: "/data" }));
    const showOpenDialog = vi.fn(async () => ({ canceled: false, filePaths: ["/data/db.sqlite"] }));
    setJdbcPluginContext({
      dialog: { showOpenFolder, showOpenDialog },
      components: { Button: plainButton, TextField: plainInput }
    } as unknown as PluginContext);
    const onChange = vi.fn();

    act(() => root.render(<JdbcConnectionFieldsForm connectionId="c1" setup={setup} properties={{}} readonly={false} onChange={onChange} />));
    const [browseFolder, browseFile] = [...rootElement.querySelectorAll("button")];
    await act(async () => browseFolder.click());
    await act(async () => browseFile.click());

    expect(showOpenFolder).toHaveBeenCalledWith({ title: "Folder" });
    expect(showOpenDialog).toHaveBeenCalledWith({ title: "File" });
    expect(onChange).toHaveBeenCalledWith({ properties: { folder: "/data" } });
    expect(onChange).toHaveBeenCalledWith({ properties: { file: "/data/db.sqlite" } });
  });
});
