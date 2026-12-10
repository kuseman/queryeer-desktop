import { describe, expect, it, vi } from "vitest";
import { createContextChain } from "./context-chain";
import { ContextPriority } from "./context-priority";
import { createCommandContextScope, getCommandContext, setCommandContextChain, subscribeCommandContext } from "./command-context-accessor";

describe("plugins' command context scopes", () => {
  it("adds a scope's keys to the context, and removes them when disposed", () => {
    const chain = createContextChain();
    chain.register({ id: "editor", priority: ContextPriority.EDITOR_INSTANCE, context: { activeFileId: "file-1" } });
    setCommandContextChain(chain);

    const scope = createCommandContextScope("com.example.tree.a");
    scope.update({ node: { kind: "table" } });
    scope.activate();
    expect(getCommandContext()).toMatchObject({ activeFileId: "file-1", node: { kind: "table" } });

    scope.dispose();
    expect(getCommandContext().node).toBeUndefined();
    // A disposed scope ignores further calls
    scope.update({ node: { kind: "view" } });
    expect(getCommandContext().node).toBeUndefined();
  });

  it("never changes a key core sets, even one core sets to a default", () => {
    const chain = createContextChain();
    chain.register({ id: "defaults", priority: 0, context: { editorFocus: false, activeFileId: null } });
    chain.register({ id: "editor", priority: ContextPriority.EDITOR_INSTANCE, context: { activeFileId: "file-1" } });
    setCommandContextChain(chain);

    const scope = createCommandContextScope("com.example.tree.e");
    scope.update({ activeFileId: "file-2", editorFocus: true, node: "mine" });
    scope.activate();

    expect(getCommandContext()).toMatchObject({ activeFileId: "file-1", editorFocus: false, node: "mine" });
    scope.dispose();
  });

  it("can't take over a core scope by its id", () => {
    const chain = createContextChain();
    chain.register({ id: "activeFile", priority: ContextPriority.ACTIVE_FILE, context: { activeFileId: "file-1" } });
    setCommandContextChain(chain);

    const scope = createCommandContextScope("activeFile");
    scope.update({ node: "mine" });
    scope.dispose();

    chain.update("activeFile", { activeFileId: "file-3" });
    expect(getCommandContext().activeFileId).toBe("file-3");
  });

  it("counts the last activated scope of several; an update doesn't activate", () => {
    setCommandContextChain(createContextChain());
    const first = createCommandContextScope("com.example.tree.b1");
    const second = createCommandContextScope("com.example.tree.b2");
    first.update({ node: "first" });
    second.update({ node: "second" });

    first.activate();
    expect(getCommandContext().node).toBe("first");
    second.activate();
    expect(getCommandContext().node).toBe("second");
    first.update({ node: "first, refreshed" });
    expect(getCommandContext().node).toBe("second");
    first.dispose();
    second.dispose();
  });

  it("joins a chain set after it was created, and keeps the last activated scope when the chain is set again", () => {
    const early = createCommandContextScope("com.example.tree.c1");
    const later = createCommandContextScope("com.example.tree.c2");
    early.update({ node: "early" });
    later.update({ node: "later" });
    later.activate();
    early.activate();

    setCommandContextChain(createContextChain());
    expect(getCommandContext().node).toBe("early");
    setCommandContextChain(createContextChain());
    expect(getCommandContext().node).toBe("early");
    early.dispose();
    later.dispose();
  });

  it("rejects a blank or taken id", () => {
    const scope = createCommandContextScope("com.example.tree.d");
    expect(() => createCommandContextScope("com.example.tree.d")).toThrow("already exists");
    expect(() => createCommandContextScope(" ")).toThrow("id");
    scope.dispose();
    createCommandContextScope("com.example.tree.d").dispose();
  });

  it("tells listeners about changes, also those subscribed before the chain was set", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCommandContext(listener);
    const chain = createContextChain();
    setCommandContextChain(chain);

    chain.register({ id: "zone", priority: ContextPriority.ZONE, context: { editorFocus: true } });
    expect(listener).toHaveBeenCalled();

    unsubscribe();
    listener.mockClear();
    chain.update("zone", { editorFocus: false });
    expect(listener).not.toHaveBeenCalled();
  });
});
