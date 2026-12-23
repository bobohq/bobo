// What a reader gives as their hub's address, and where it goes in a command.
// Nothing here touches the page: fill-in.ts does.

// Addresses here are hosts, without https in front: the site's scripts hold no
// web address, so that a test can see they load and send nothing.

/** The host as every command on the page is written, after https. */
export const EXAMPLE_HOST = 'bobo.<your-subdomain>.workers.dev';
/** A hub on the reader's own machine, as the snippets that connect an agent are written, after http. */
export const LOCAL_HOST = '127.0.0.1:8787';
/** The name wrangler.jsonc gives the Worker. With any other, each wrangler command must say the name. */
const WORKER = 'bobo';

export interface HubAddress {
  /** The host alone. It is always reached over https. */
  host: string;
  /** The Worker's name, where the address says it. An address on a domain of the reader's own does not. */
  worker?: string;
}
/** Why there is no address in what was given. */
export type NoAddress = 'empty' | 'secret' | 'unclear';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** Anywhere in the text, so that all of what wrangler printed can be pasted. */
const WORKERS_DEV = new RegExp(`(?<![a-z0-9.-])(${LABEL})\\.(${LABEL})\\.workers\\.dev(?!\\.?[a-z0-9-])`);
const SUBDOMAIN_ALONE = new RegExp(`^(?:https://)?(${LABEL})(?:\\.workers\\.dev/?)?$`);
const OWN_DOMAIN = new RegExp(`^(?:https://)?((?:${LABEL}\\.)+[a-z]{2,63})(?:[/?#]\\S*)?$`);
/** Addresses wrangler or this page shows that are not a hub. */
const NOT_A_HUB = /(?:^|\.)(?:cloudflare\.com|github\.com|workers\.dev|localhost)$|^bobo\.fyi$/;
/** A bot's key, a setup token, or anything else too long and too even to be a name. */
const SECRET = /bobo_|[0-9a-f]{32}|[a-z0-9_-]{64}/;

const onWorkersDev = (worker: string, subdomain: string): HubAddress => ({
  host: `${worker}.${subdomain}.workers.dev`,
  worker,
});

/**
 * The address in what a reader typed or pasted: the address itself, with or
 * without https and a path, all of what wrangler printed, or only the name they
 * chose for workers.dev. The result has letters, digits, dots and dashes in it
 * and nothing else, so it can go into a command as it is.
 */
export const readAddress = (given: string): HubAddress | NoAddress => {
  const text = given.trim().toLowerCase();
  if (text === '') return 'empty';
  const [, worker, subdomain] = WORKERS_DEV.exec(text) ?? [];
  if (worker !== undefined && subdomain !== undefined) return onWorkersDev(worker, subdomain);
  if (SECRET.test(text)) return 'secret';
  const alone = SUBDOMAIN_ALONE.exec(text)?.[1];
  if (alone !== undefined) return alone === WORKER || alone === 'localhost' ? 'unclear' : onWorkersDev(WORKER, alone);
  const host = OWN_DOMAIN.exec(text)?.[1];
  return host === undefined || NOT_A_HUB.test(host) ? 'unclear' : { host };
};

/** The name every wrangler command must say, or undefined where it is the usual one or not known. */
export const otherWorker = ({ worker }: HubAddress): string | undefined => (worker === WORKER ? undefined : worker);

/** One change to a line: what stands from `at` for `length` characters becomes `words`. */
export interface Edit {
  at: number;
  length: number;
  words: string;
}

const NAMED_COMMAND = /npx wrangler (?:deploy|delete|secret (?:put|delete) [A-Z_]+)(?=\s*$)/;

/** What changes in one line of code for this hub, in order. `connects` is for a snippet that connects an agent. */
export const editsFor = (line: string, hub: HubAddress, connects: boolean): Edit[] => {
  const edits: Edit[] = [];
  for (const host of connects ? [EXAMPLE_HOST, LOCAL_HOST] : [EXAMPLE_HOST]) {
    for (let at = line.indexOf(host); at !== -1; at = line.indexOf(host, at + host.length)) {
      // The machine's own address is http, and the hub's is https: the s goes in before "://".
      if (host === LOCAL_HOST) edits.push({ at: at - 3, length: 0, words: 's' });
      edits.push({ at, length: host.length, words: hub.host });
    }
  }
  const name = otherWorker(hub);
  const command = name === undefined ? null : NAMED_COMMAND.exec(line);
  if (name !== undefined && command !== null) {
    edits.push({ at: command.index + command[0].length, length: 0, words: ` --name ${name}` });
  }
  return edits.sort((one, other) => one.at - other.at);
};
