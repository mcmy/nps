export type AnyRecord = Record<string, any>;

export interface ActionEntry {
  resource: string;
  action: string;
  method: string;
  path: string;
  permission?: string;
}

export interface Discovery {
  app: { name: string; version: string; year: number; web_base_url: string };
  session: {
    authenticated: boolean;
    is_admin: boolean;
    username?: string;
    client_id?: number | null;
    client_ids?: number[];
    kind?: string;
  };
  actor?: AnyRecord;
  actions: ActionEntry[];
  actionCount: number;
  features: AnyRecord;
  security: AnyRecord;
  pages: Array<{ controller: string; action: string; section?: string; menu?: string; navigation?: boolean; protected?: boolean }>;
  routes: AnyRecord;
  extensions: AnyRecord;
}

export interface ApiEnvelope<T = any> {
  data: T;
  meta?: AnyRecord;
}

export interface ResourceList<T = AnyRecord> {
  items: T[];
  total: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
}

export type PageKey =
  | 'install'
  | 'dashboard'
  | 'clients'
  | 'tunnels'
  | 'hosts'
  | 'settings'
  | 'bans'
  | 'security';
