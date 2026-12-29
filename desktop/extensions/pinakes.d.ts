/** Pinakes Work SDK v1. Include this file in the plugin's tsconfig. */
type WorkKind = "note" | "task" | "project" | "review" | "idea" | "flow";
type WorkLayout = "board" | "table" | "list";
type WorkPermission = "read" | "draft" | "revise";
interface WorkExtension {
  apiVersion: 1;
  id: string;
  name: string;
  type: WorkKind;
  area: string;
  views: WorkLayout[];
  fields?: string[];
  body?: string;
  createLabel?: string;
  steps?: string[];
  app?: { html: string; permissions: WorkPermission[] };
}
interface WorkSummary {
  id: string;
  title: string;
  status: string;
  due: string;
  tags: string;
  mtime: number;
}
interface WorkDiagram {
  nodes: {
    label: string;
    type?: "step" | "decision" | "end";
    x?: number;
    y?: number;
  }[];
  edges: { from: number; to: number; label?: string }[];
}
interface WorkEntry extends WorkSummary {
  body: string;
  steps: { text: string; done: boolean }[];
  diagram?: WorkDiagram;
}
type ToolState =
  null | boolean | number | string | ToolState[] | { [key: string]: ToolState };
interface WorkHost {
  readonly apiVersion: 1;
  capabilities(): Promise<{
    template: "work";
    scope: "group";
    permissions: WorkPermission[];
  }>;
  list(offset?: number): Promise<WorkSummary[]>;
  read(id: string): Promise<WorkEntry>;
  /** These three requests close the plugin window upon acceptance. */
  open(id: string): Promise<true>;
  draft(data: {
    title: string;
    body?: string;
    steps?: string[];
    diagram?: WorkDiagram;
  }): Promise<true>;
  proposeBody(id: string, body: string): Promise<true>;
  getState(): Promise<ToolState>;
  setState(state: ToolState): Promise<true>;
}
interface Window {
  readonly pinakes: WorkHost;
}
declare const pinakes: WorkHost;
