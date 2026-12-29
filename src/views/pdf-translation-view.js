"use strict";

const VIEW = "pinakes-pdf-translation";

// Preserve the original view ID so existing Obsidian workspaces reuse this tab.
function createAnnotationDock(plugin, ItemView, Notice) {
  const { workspace } = plugin.app;
  let current, dock, pending, disposed = false;
  function render() {
    if (!dock) return;
    const root = dock.contentEl;
    const panel = current?.annotations;
    if (panel && root.firstChild === panel) return;
    const previous = root.firstChild?.querySelector?.(".pnx-pdf-body");
    if (previous) previous.dataset.scroll = String(previous.scrollTop);
    root.empty();
    if (panel) {
      root.append(panel);
      const body = panel.querySelector?.(".pnx-pdf-body");
      if (body?.dataset.scroll) body.scrollTop = Number(body.dataset.scroll);
    }
    else {
      root.createEl("p", { text: current?.title || "请先打开一份 PDF。" });
    }
  }
  plugin.registerView(VIEW, leaf => new class extends ItemView {
    getViewType() { return VIEW; }
    getDisplayText() { return "PDF 批注"; }
    getIcon() { return "notebook-pen"; }
    async onOpen() {
      dock = this;
      this.contentEl.addClass("pnx-translation");
      render();
    }
    async onClose() {
      if (dock === this) {
        dock = null;
        current?.cancel();
      }
    }
  }(leaf));
  plugin.register(() => {
    disposed = true;
    workspace.detachLeavesOfType?.(VIEW);
  });
  return {
    refresh(reader) {
      if (current === reader) render();
    },
    focus(reader) {
      if (current !== reader) { current = reader; render(); }
    },
    forget(reader) {
      if (current === reader) { current = null; render(); }
    },
    async show(reader) {
      current = reader;
      try {
        if (!pending) pending = (async () => {
          let leaf = workspace.getLeavesOfType(VIEW)[0];
          if (!leaf) {
            leaf = workspace.getRightLeaf(false);
            if (!leaf) throw new Error("无法打开批注侧栏。");
            await leaf.setViewState({ type: VIEW });
          }
          if (!disposed) await workspace.revealLeaf(leaf);
        })().finally(() => { pending = null; });
        await pending;
        if (disposed || current !== reader || !dock) return false;
        render();
        return true;
      } catch (error) { new Notice(error.message); return false; }
    },
  };
}

module.exports = { createAnnotationDock };
