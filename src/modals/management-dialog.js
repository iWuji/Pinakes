"use strict";

function openManagementDialog(app, { Modal, setIcon, styleModal }, title, render) {
  const modal = new Modal(app);
  styleModal(modal);
  modal.setTitle(title);
  let open = true;
  let busy = false;
  const cleanups = [];
  const onClose = (fn) => { if (typeof fn === "function") cleanups.push(fn); };
  const nativeClose = modal.close.bind(modal);
  modal.close = () => { if (!busy) nativeClose(); };
  modal.onClose = () => {
    open = false;
    while (cleanups.length) {
      try { cleanups.pop()(); } catch (_) { /* 清理失败不阻断弹窗关闭 */ }
    }
    modal.contentEl.empty();
  };
  modal.onOpen = async () => {
    const body = modal.contentEl;
    body.addClass("pnx-attach");
    const el = (parent, tag, cls, text) => {
      const node = parent.createEl(tag, cls ? { cls } : {});
      if (text != null) node.setText(text);
      return node;
    };
    const icon = (parent, name, cls) => { const holder = el(parent, "span", cls); setIcon(holder, name); return holder; };
    const content = el(body, "div", "pnx-attach-body");
    const footer = el(body, "div", "pnx-attach-footer");
    const status = el(footer, "div", "pnx-attach-status", "");
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const footerActions = el(footer, "div", "pnx-attach-actions");
    const setStatus = (text, tone = "") => {
      if (!open) return;
      status.removeClass("is-error");
      status.removeClass("is-ok");
      if (tone) status.addClass(tone);
      status.setText(text || "");
    };
    const button = (parent, text, action, { primary = false, title = "", cls = "", enabled = () => true } = {}) => {
      const classes = [primary ? "mod-cta" : "", cls].filter(Boolean).join(" ");
      const node = parent.createEl("button", { cls: classes, attr: { type: "button", ...(title ? { title } : {}) } });
      node.setText(text);
      node.addEventListener("click", async () => {
        if (node.disabled || busy) return;
        busy = true;
        node.disabled = true;
        try { await action(); }
        catch (error) { setStatus(error.message, "is-error"); }
        finally { busy = false; if (open) node.disabled = !enabled(); }
      });
      return node;
    };
    const closeButton = (parent = footerActions, primary = false) => {
      const node = parent.createEl("button", { cls: primary ? "mod-cta" : "", attr: { type: "button" } });
      node.setText("关闭");
      node.addEventListener("click", () => { if (!busy) nativeClose(); });
      return node;
    };
    try {
      await render({ content, footerActions, el, icon, button, closeButton, setStatus, onClose, close: nativeClose, isOpen: () => open, isBusy: () => busy });
    } catch (error) { setStatus(error.message, "is-error"); closeButton(); }
  };
  modal.open();
  return modal;
}

module.exports = { openManagementDialog };
