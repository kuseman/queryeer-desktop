import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MimeTypesSettingsEditor } from "./MimeTypesSettingsEditor";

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

const icon = () => <span />;
const options = ["text/a", "text/b"].map((mimeType) => ({ mimeType, label: mimeType, icon, canCreate: true, defaultForNew: true }));

describe("MimeTypesSettingsEditor", () => {
  it("moves a type with the host's small Up and Down buttons", () => {
    const setValue = vi.fn();
    act(() => root.render(<MimeTypesSettingsEditor value={undefined} setValue={setValue} readonly={false} options={options} />));
    const up = [...container.querySelectorAll<HTMLButtonElement>("button[title='Move up']")];
    const down = [...container.querySelectorAll<HTMLButtonElement>("button[title='Move down']")];
    expect(up[0]!.className).toBe("q-button q-button--secondary q-button--small");
    expect([up[0]!.disabled, down[0]!.disabled, up[1]!.disabled, down[1]!.disabled]).toEqual([true, false, false, true]);

    act(() => down[0]!.click());

    expect(setValue.mock.calls[0]![0].map((item: { mimeType: string }) => item.mimeType)).toEqual(["text/b", "text/a"]);
  });
});
