import type { AnyRecord } from './types';

type LaunchCore = {
  NPC_IMAGE: string;
  CARRIERS: string[];
  SCHEDULERS: string[];
  normalize: (form: unknown, context: AnyRecord) => AnyRecord;
  defaultForm: (context: AnyRecord) => AnyRecord;
  outputs: (form: AnyRecord, context: AnyRecord) => { link: string; access: string[]; one: string; multi: string; jsonc: string; base64: string };
  validate: (form: AnyRecord, context: AnyRecord) => { id: string; at: string }[];
  serverDocker: (image: string) => string;
  newPath: (carrier: string) => AnyRecord;
  newAccess: (context: AnyRecord) => AnyRecord;
  list: (value: unknown) => string[];
  isHTTP: (carrier: string) => boolean;
  usesALPN: (carrier: string) => boolean;
  httpOptions: (carrier: string) => string[];
  kindOptions: (carrier: string) => string[];
  proxyType: (type: string) => boolean;
  accountType: (type: string) => boolean;
  listenIP: (access: AnyRecord) => string;
  effective: (path: AnyRecord, context: AnyRecord) => AnyRecord;
};

let loaded: Promise<LaunchCore> | undefined;
export function getLaunchCore(base: string) {
  loaded ??= import(base + '/static/shared/launch-command.js').then(() => (window as unknown as { NPSLaunch: LaunchCore }).NPSLaunch);
  return loaded;
}
export type { LaunchCore };
