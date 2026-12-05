import { describe, expect, it } from "vitest";
import { DASHBOARD_STATE_KEY } from "./dashboard-registry";
import { descriptorOf, learnedDescriptor } from "./plugin";

const descriptor = { pluginId: "p", kind: "overview", params: { connectionId: "c1" } };

describe("dashboard tab state", () => {
  it("keeps the title and the MIME type the tab looks like", () => {
    const learned = learnedDescriptor(descriptor, { title: "MongoDB: Local (Overview)", mimeType: "application/mongodb" });

    expect(learned).toEqual({ ...descriptor, title: "MongoDB: Local (Overview)", mimeType: "application/mongodb" });
    expect(descriptorOf({ persistentViewState: { [DASHBOARD_STATE_KEY]: learned } })).toEqual(learned);
  });

  it("has nothing to learn when the tab already has them, and drops a type the definition no longer gives", () => {
    const known = { ...descriptor, title: "T", mimeType: "application/mongodb" };

    expect(learnedDescriptor(known, { title: "T", mimeType: "application/mongodb" })).toBeUndefined();
    expect(learnedDescriptor(known, { title: "T" })).toEqual({ ...descriptor, title: "T" });
  });

  it("ignores a MIME type that isn't a string", () => {
    const state = { [DASHBOARD_STATE_KEY]: { ...descriptor, mimeType: 42 } };

    expect(descriptorOf({ persistentViewState: state })).toEqual(descriptor);
  });
});
