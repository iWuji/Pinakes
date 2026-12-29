/** Pinakes Research SDK v1. Use this entry instead of the work declaration. */
interface ResearchExtension {
  apiVersion: 1;
  template: "research";
  id: string;
  name: string;
  app: { html: string; permissions: ["read"] };
}
interface ResearchSummary {
  id: string;
  title: string;
  kind: string;
}
interface ResearchHost {
  readonly apiVersion: 1;
  capabilities(): Promise<{
    template: "research";
    scope: "current";
    permissions: ["read"];
  }>;
  list(offset?: number): Promise<ResearchSummary[]>;
  read(id: string): Promise<ResearchSummary & { body: string }>;
  open(id: string): Promise<true>;
  /** Session-local only. Discarded when the tool closes. */
  getState(): Promise<unknown>;
  setState(state: unknown): Promise<true>;
}
interface Window {
  readonly pinakes: ResearchHost;
}
declare const pinakes: ResearchHost;
