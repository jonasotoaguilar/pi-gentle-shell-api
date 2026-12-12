// The config home the bridge and its own state read.
//
// The package has ONE config rule, and it lives in `src/contract/store.ts`: the injectable directory,
// then `GENTLE_PI_CONFIG_HOME`, then `<home>/.pi/gentle-ai`, and the bridge's files live under the
// contract's `gentle-shell` directory. This module is therefore a thin, injectable view of that same
// rule — never a second resolver with its own tilde or relative-path semantics, which is exactly how
// two readers drift apart.
//
// Host coupling: `GENTLE_PI_CONFIG_HOME` and the `<home>/.pi/gentle-ai` default are Gentle Shell's own
// rule (`/home/jona/dev/upstream/gentle-shell/lib/gentle-shell-bundled.ts:233-242`,
// `resolveGentlePiConfigHome`), read here through the contract's copy.

import { homedir } from "node:os";

import { resolveConfigHome as resolveContractConfigHome, storeDirectory } from "../contract/store.ts";

/** The environment shape the resolver reads; `process.env` satisfies it structurally. */
export type ConfigEnv = Readonly<Record<string, string | undefined>>;

export interface ResolveConfigHomeInput {
	/** Environment to read `GENTLE_PI_CONFIG_HOME` from. */
	readonly env: ConfigEnv;
	/** Home directory the default value is built from. */
	readonly homeDir: string;
}

/** `GENTLE_PI_CONFIG_HOME` when set and non-empty, else `<homeDir>/.pi/gentle-ai`. */
export function resolveConfigHome(input: ResolveConfigHomeInput): string {
	return resolveContractConfigHome({ env: input.env, homeDir: input.homeDir });
}

/** The directory the bridge's own store file lives in: `<config home>/gentle-shell`. */
export function resolveShellApiConfigHome(configHome: string): string {
	return storeDirectory(configHome);
}

/** Reads the live process environment and home directory. */
export function getConfigHome(): string {
	return resolveConfigHome({ env: process.env, homeDir: homedir() });
}

/** `<config home>/gentle-shell` for the live process. */
export function getShellApiConfigHome(): string {
	return resolveShellApiConfigHome(getConfigHome());
}
