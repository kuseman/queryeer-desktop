import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TrackedFoldersSettingsEditor } from "./TrackedFoldersSettingsEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TrackedFoldersSettingsEditor", () => {
  it("edits a folder with the host's text fields and removes it with the host's button", () => {
    const setValue = vi.fn();
    const folders = [{ uri: "file:///a", name: "a", filterRegex: "" }, { uri: "file:///b", name: "b", filterRegex: "" }];
    act(() => root.render(<TrackedFoldersSettingsEditor value={folders} setValue={setValue} readonly={false} />));

    expect(container.querySelector("input[aria-label='Display name of a']")!.className).toBe("q-textfield");
    expect(container.querySelector("input[aria-label='Regex filter of a']")!.className).toBe("q-textfield");
    const remove = [...container.querySelectorAll("button")].filter((button) => button.textContent === "Remove");
    expect(remove[0]!.className).toBe("q-button q-button--danger");

    act(() => remove[0]!.click());

    expect(setValue).toHaveBeenCalledWith([folders[1]]);
  });
});
