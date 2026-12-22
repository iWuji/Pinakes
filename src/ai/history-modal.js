"use strict";

const { contextKey } = require("./context.js");

const titleOf = session => (session.name || session.summary?.title || session.turns[0]?.question || session.draft || session.activeSkill?.name || "新对话").replace(/\s+/g, " ").trim() || "新对话";
const normalized = value => String(value || "").normalize("NFKC").toLowerCase();

function openChatHistory({ app, Modal, styleModal, setIcon, Notice }, sessions, actions) {
  const modal = new Modal(app);
  styleModal(modal);
  modal.setTitle("对话记录");
  modal.onOpen = () => {
    const search = modal.contentEl.createEl("input", { cls: "pnx-ai-history-search",
      attr: { type: "search", placeholder: "搜索问题、回复或引用…", "aria-label": "搜索对话" } });
    const list = modal.contentEl.createDiv({ cls: "pnx-ai-history-list" });
    let archivedOpen = false;
    const date = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });

    function edit(session, remove) {
      const dialog = new Modal(app);
      styleModal(dialog);
      dialog.setTitle(remove ? "删除对话" : "重命名对话");
      dialog.onOpen = () => {
        const root = dialog.contentEl;
        let input;
        if (remove) root.createEl("p", { text: "删除「" + titleOf(session) + "」及其草稿。此操作无法撤销。" });
        else {
          input = root.createEl("input", { attr: { type: "text", "aria-label": "对话名称", maxlength: "160" } });
          input.value = session.name || titleOf(session).slice(0, 160);
          input.focus();
        }
        const buttons = root.createDiv({ cls: "pnx-form-actions" });
        buttons.createEl("button", { text: "取消" }).addEventListener("click", () => dialog.close());
        const save = buttons.createEl("button", { text: remove ? "删除" : "保存", cls: remove ? "mod-warning" : "mod-cta" });
        save.addEventListener("click", () => {
          try {
            if (remove) actions.remove(session);
            else if (input.value.trim()) sessions.renameChat(session, input.value);
            else { input.focus(); return; }
            dialog.close();
            render();
          } catch (_) { new Notice(remove ? "无法删除本地对话，请检查文件权限后重试。" : "无法保存对话名称。"); }
        });
      };
      dialog.open();
    }

    let version = 0;
    async function render() {
      const stamp = ++version;
      const query = normalized(search.value.trim());
      const items = sessions.list();
      let matches = items.map(session => ({ session, turn: -1 }));
      if (query) {
        matches = [];
        for (let offset = 0; offset < items.length; offset += 16) {
          const batch = await Promise.all(items.slice(offset, offset + 16).map(async session => {
            const full = await sessions.searchSession(session);
            const turn = full?.turns.findIndex(item => normalized(
              [item.question, item.reply, ...item.sources.map(source => source.title)].join("\n")).includes(query)) ?? -1;
            return turn >= 0 || normalized([titleOf(session), session.context.title, full?.draft].join("\n")).includes(query) ? { session, turn } : null;
          }));
          if (version !== stamp) return;
          matches.push(...batch.filter(Boolean));
        }
      }
      list.empty();
      const activeScope = actions.current()?.context;
      const currentKey = activeScope && contextKey(activeScope);
      const recent = matches.filter(item => !item.session.archivedAt);
      const current = recent.filter(item => currentKey === contextKey(item.session.context));
      const others = recent.filter(item => currentKey !== contextKey(item.session.context));
      const archived = matches.filter(item => item.session.archivedAt);

      const addRow = (parent, { session, turn }) => {
        const title = titleOf(session);
        const row = parent.createDiv({ cls: "pnx-ai-history-row" });
        row.toggleClass("is-current", actions.current() === session);
        const button = row.createEl("button", { cls: "pnx-ai-history-open", attr: { type: "button", title, "aria-label": "打开对话 " + title } });
        button.createEl("strong", { text: title });
        button.createSpan({ text: [session.context.title,
          Number.isFinite(session.lastUsed) && date.format(session.lastUsed),
          turn >= 0 ? `第 ${turn + 1} 轮命中` : !(session.summary?.turnCount ?? session.turns.length) && "草稿"].filter(Boolean).join(" · ") });
        button.addEventListener("click", () => {
          try { sessions.open(session); modal.close(); actions.open(session, turn); }
          catch (error) { new Notice(error.message); }
        });
        const label = session.archivedAt ? "恢复" : "归档";
        const action = row.createEl("button", { cls: "clickable-icon",
          attr: { type: "button", "aria-label": "管理对话 " + title, title: "管理对话" } });
        setIcon(action, "ellipsis");
        action.addEventListener("click", event => actions.menu(event, [
          ...(sessions.allowsSaving() ? [
            ["重命名", "pencil", () => edit(session, false)],
            [label, session.archivedAt ? "archive-restore" : "archive", () => { actions.archive(session, !session.archivedAt); render(); }],
          ] : []),
          ["删除", "trash-2", () => edit(session, true)],
        ]));
      };
      if (!matches.length) list.createEl("p", { cls: "pnx-ai-history-empty", text: query ? "没有匹配的对话。" : "还没有对话记录。" });
      if (current.length) list.createEl("p", { cls: "pnx-ai-history-group", text: `当前 · ${activeScope.title.replace(/^【\d{4}】\s*/u, "")}` });
      for (const item of current) addRow(list, item);
      if (others.length) list.createEl("p", { cls: "pnx-ai-history-group", text: "其他最近对话" });
      for (const item of others) addRow(list, item);
      if (archived.length) {
        const group = list.createEl("details", { cls: "pnx-ai-history-archive" });
        group.open = archivedOpen || Boolean(query);
        group.createEl("summary", { text: `已归档 · ${archived.length}` });
        group.addEventListener("toggle", () => { if (!query) archivedOpen = group.open; });
        for (const item of archived) addRow(group, item);
      }
    }
    search.addEventListener("input", render);
    render();
  };
  modal.open();
  return modal;
}

module.exports = { openChatHistory };
