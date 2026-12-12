// T10 / S1, S3: the host seam — `adopt()` hands the contract box to the one shape a host implements.
//
// The library is inlined into each plugin's bundle and cannot patch the host, so everything the host
// owns (the customize rows, the rail, the card wiring) stays behind one small seam: `ShellHost`.
// `adopt(host)` delivers what the contract box already holds, keyed `(owner, id)`, and REPORTS every
// payload the host cannot take. Nothing here throws: a host that declares another contract version, a
// seam read that throws, a seam that throws for one payload and a malformed registration are values in
// the result, never exceptions in a plugin's or a host's face.
//
// Two boxes meet here, and neither is replaced. The v2 registry is what this package produces. The v1
// contribution box (`gentle-pi.contributions/v1`) is read through its own adoption path — a foreign
// copy may fill it with nothing but the symbol and a plain `Map` — and its payloads are reported,
// because a v2 host seam receives registrations and nothing else.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { SHELL_HOST, adopt, getShellHost } from "../../src/adopt.ts";
import { CONTRACT_VERSION, SHELL_API, createShellApi, entriesOf, setEntry } from "../../src/contract/index.ts";
import { CONTRIBUTIONS, CONTRACT_VERSION as V1_CONTRACT_VERSION, contribute } from "../../src/index.ts";
import type { ShellHost, ShellHostRegistration, ShellHostSurface } from "../../src/contract/host.ts";

type SymbolHolder = { [key: symbol]: unknown };

function holder(): SymbolHolder {
	return globalThis as unknown as SymbolHolder;
}

function reset(): void {
	delete holder()[SHELL_API];
	delete holder()[CONTRIBUTIONS];
	delete holder()[SHELL_HOST];
}

beforeEach(() => {
	reset();
});

/** Every keyed surface a host may receive, as the surface key and the method that receives it. */
const SEAMS: ReadonlyArray<readonly [ShellHostSurface, string]> = [
	["rows", "addRows"],
	["sections", "addSection"],
	["pages", "addPage"],
	["card-styles", "addCardStyle"],
	["transforms", "addTransform"],
	["tool-designs", "addToolDesign"],
	["message-designs", "addMessageDesign"],
];

interface Recorder {
	host: ShellHost;
	/** One `surface:owner/id` per delivery, in delivery order. */
	calls: string[];
	/** One `surface:owner/id` per disposer the host returned, when `dispose()` runs. */
	disposed: string[];
}

/** A host that implements every seam, records what it received and returns a disposer for each. */
function recorder(
	overrides: Partial<Record<string, (registration: ShellHostRegistration) => (() => void) | void>> = {},
	contract: number = CONTRACT_VERSION,
): Recorder {
	const calls: string[] = [];
	const disposed: string[] = [];
	const host: Record<string, unknown> = { contract };
	for (const [, method] of SEAMS) {
		host[method] = (registration: ShellHostRegistration) => {
			const key = `${registration.surface}:${registration.owner}/${registration.id}`;
			calls.push(key);
			return () => {
				disposed.push(key);
			};
		};
	}
	for (const [method, replacement] of Object.entries(overrides)) host[method] = replacement;
	return { host: host as unknown as ShellHost, calls, disposed };
}

/**
 * The id a design surface keys one design by: the claim it makes, encoded by the contract. It is the
 * key inside that surface, so it is what a host receives as `id`.
 */
const TOOL_DESIGN_ID = JSON.stringify(["tool", "bash", "bash-design"]);
const MESSAGE_DESIGN_ID = JSON.stringify(["type", "acme-note", "note-design"]);

/** One registration on each keyed surface, all by one owner. */
function seedAll(owner = "acme"): void {
	const shell = createShellApi({ owner, contract: CONTRACT_VERSION });
	shell.pages.define({ id: "home", title: "Acme Home" });
	shell.rows.register({ id: "greeting", page: { own: { id: "row-page", title: "Acme Rows" } }, rows: () => [] });
	shell.sections.register({ id: "music", title: "Music", lines: () => [] });
	shell.cardStyles.register({ id: "blocks", label: "Blocks", frame: { top: () => "" } });
	shell.transforms.register({ id: "trim", transform: (lines) => lines });
	shell.toolDesigns.register({ tool: "bash", id: "bash-design", label: "Quiet bash", apply: (lines) => lines });
	shell.messageDesigns.register({ customType: "acme-note", id: "note-design", label: "Acme note", apply: (lines) => lines });
}

/** A v1 contribution as the old box holds it: a namespaced id, an owner and contract 1. */
function legacy(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return { id, owner: id.slice(0, id.indexOf(".")), contract: V1_CONTRACT_VERSION, palette: { command: id }, ...overrides };
}

// ---------------------------------------------------------------------------------------------
// Delivery: what the package produces, keyed `(owner, id)`, one payload per registration
// ---------------------------------------------------------------------------------------------

test("adopt() delivers every registered surface to the host, keyed by owner and id", () => {
	seedAll();
	const { host, calls } = recorder();

	const result = adopt(host);

	assert.deepEqual(
		[...calls].sort(),
		[
			"card-styles:acme/blocks",
			`message-designs:acme/${MESSAGE_DESIGN_ID}`,
			"pages:acme/home",
			"pages:acme/row-page",
			"rows:acme/greeting",
			"sections:acme/music",
			`tool-designs:acme/${TOOL_DESIGN_ID}`,
			"transforms:acme/trim",
		],
		"one delivery per registered payload, on the surface it was registered on",
	);
	assert.equal(result.unsupported.length, 0, "a host that implements every seam leaves nothing unsupported");
	assert.equal(result.adopted.length, 8, "every delivered registration is counted once");
});

test("two owners registering the same id reach the host as two payloads, never one", () => {
	const first = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	const second = createShellApi({ owner: "zenith", contract: CONTRACT_VERSION });
	first.sections.register({ id: "music", title: "Music", lines: () => [] });
	second.sections.register({ id: "music", title: "Music", lines: () => [] });
	const { host, calls } = recorder();

	adopt(host);

	assert.deepEqual(
		calls.sort(),
		["sections:acme/music", "sections:zenith/music"],
		"the pair is the identity, so the same id under two owners is two registrations",
	);
});

test("adopt() on a box nobody wrote adopts the host and reports nothing", () => {
	const { host, calls } = recorder();

	const result = adopt(host);

	assert.deepEqual(result.adopted, []);
	assert.deepEqual(result.unsupported, []);
	assert.deepEqual(calls, []);
	assert.equal(getShellHost(), host, "a host with nothing to receive is still the attached host");
});

// ---------------------------------------------------------------------------------------------
// A foreign v1 box: adopted, never replaced, and reported — its payloads are not v2 registrations
// ---------------------------------------------------------------------------------------------

test("a foreign contribution box is adopted, not replaced, and its payloads are reported", () => {
	const foreign = new Map<string, unknown>([["acme.hello", legacy("acme.hello")]]);
	holder()[CONTRIBUTIONS] = foreign;
	const { host, calls } = recorder();

	const result = adopt(host);

	assert.equal(holder()[CONTRIBUTIONS], foreign, "the foreign Map is adopted, never replaced");
	assert.deepEqual(calls, [], "a v1 payload is not a v2 registration, so no seam receives it");
	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.id, refusal.code]),
		[["contributions", "acme.hello", "incompatible-contract"]],
		"the payload is reported under the box it came from, with the rule that stopped it",
	);
	assert.equal(result.unsupported[0]!.owner, "acme", "the owner the v1 id carries is named in the report");

	// The box is still a working v1 box after adoption: first-wins, recorded, readable.
	contribute({ id: "acme.hello", owner: "acme", contract: V1_CONTRACT_VERSION, palette: { command: "acme:later" } });
	assert.equal(
		(foreign.get("acme.hello") as { palette: { command: string } }).palette.command,
		"acme.hello",
		"the adopted value wins",
	);
});

test("a v1 payload the box cannot validate is reported with its code, never thrown", () => {
	const foreign = new Map<string, unknown>([
		["acme.rows-broken", legacy("acme.rows-broken", { rows: "not-an-array" })],
		["acme.other-contract", legacy("acme.other-contract", { contract: 3 })],
	]);
	holder()[CONTRIBUTIONS] = foreign;
	const { host } = recorder();

	const result = adopt(host);

	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.id, refusal.code]),
		[
			["acme.rows-broken", "invalid-payload"],
			["acme.other-contract", "incompatible-contract"],
		],
		"a malformed payload and a foreign contract version are two different, named answers",
	);
	assert.ok(
		result.unsupported[0]!.detail.includes("malformed-rows"),
		"the v1 code the reader recorded is carried in the detail, not rewritten",
	);
});

test("a box that holds something other than a Map is reported and left untouched", () => {
	const junk = { not: "a map" };
	holder()[CONTRIBUTIONS] = junk;
	const { host } = recorder();

	const result = adopt(host);

	assert.equal(holder()[CONTRIBUTIONS], junk, "a value that is not a box is not this package's to replace");
	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.code]),
		[["contributions", "invalid-payload"]],
	);
});

// ---------------------------------------------------------------------------------------------
// Unsupported payloads: every one is a code in the result, never an exception
// ---------------------------------------------------------------------------------------------

test("a host that declares another contract version adopts nothing and says so", () => {
	seedAll();
	const { host, calls } = recorder({}, CONTRACT_VERSION + 1);

	const result = adopt(host);

	assert.deepEqual(calls, [], "an incompatible host receives no payload at all");
	assert.deepEqual(result.adopted, []);
	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.code]),
		[["host", "incompatible-contract"]],
	);
	assert.ok(result.unsupported[0]!.detail.includes(String(CONTRACT_VERSION)), "the detail names the contract this package implements");
	assert.equal(getShellHost(), undefined, "a host that cannot be spoken to is not attached");
});

test("a host that is not an object is reported, never thrown", () => {
	for (const value of [undefined, null, "host", 42]) {
		reset();
		seedAll();
		const result = adopt(value as unknown as ShellHost);
		assert.deepEqual(
			result.unsupported.map((refusal) => [refusal.surface, refusal.code]),
			[["host", "invalid-host"]],
			`${String(value)} is not a host`,
		);
	}
});

test("a seam whose property read throws is a reported absence, and the other seams still deliver", () => {
	seedAll();
	const { host, calls } = recorder();
	const hostile = { contract: CONTRACT_VERSION } as Record<string, unknown>;
	Object.defineProperty(hostile, "addRows", {
		enumerable: true,
		get() {
			throw new Error("no rows for you");
		},
	});
	Object.assign(hostile, { addSection: host.addSection, addToolDesign: host.addToolDesign });

	const result = adopt(hostile as unknown as ShellHost);

	assert.deepEqual(
		calls,
		["sections:acme/music", `tool-designs:acme/${TOOL_DESIGN_ID}`],
		"a hostile getter costs one surface, not the host",
	);
	const rows = result.unsupported.filter((refusal) => refusal.surface === "rows");
	assert.deepEqual(rows.map((refusal) => refusal.code), ["no-seam"], "the payload is reported as unsupported");
	assert.ok(rows[0]!.detail.includes("threw"), "and the detail says why the seam looked absent");
});

test("a host that implements no seam reports every payload as unsupported", () => {
	seedAll();

	const result = adopt({ contract: CONTRACT_VERSION });

	assert.equal(result.adopted.length, 0);
	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.code]),
		SEAMS.flatMap(([surface]) => (surface === "pages" ? [[surface, "no-seam"], [surface, "no-seam"]] : [[surface, "no-seam"]])),
		"one report per payload, on the surface that has no seam",
	);
});

test("a seam that throws for one payload costs that payload only", () => {
	seedAll();
	const { host, calls } = recorder({
		addRows: (registration) => {
			if (registration.id === "greeting") throw new Error("host said no");
			calls.push(`rows:${registration.owner}/${registration.id}`);
			return () => {};
		},
	});

	const result = adopt(host);

	assert.ok(calls.includes("sections:acme/music"), "a throw on one surface does not stop the next");
	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.code]),
		[["rows", "seam-threw"]],
	);
	assert.ok(result.unsupported[0]!.detail.includes("host said no"), "the host's own message is carried, not lost");
});

test("a registration the contract cannot read is reported instead of reaching the host", () => {
	seedAll();
	setEntry("rows", "acme", "junk", 42);
	const { host, calls } = recorder();

	const result = adopt(host);

	assert.ok(!calls.includes("rows:acme/junk"), "a payload that is not an object is never handed over");
	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.id, refusal.code]),
		[["rows", "junk", "invalid-payload"]],
	);
});

test("a throwing getter on a registered payload is reported, never thrown", () => {
	seedAll();
	const hostile = { id: "trapped", owner: "acme", contract: CONTRACT_VERSION, palette: { command: "acme:trapped" } };
	Object.defineProperty(hostile, "contract", {
		enumerable: true,
		get() {
			throw new Error("boom");
		},
	});
	holder()[CONTRIBUTIONS] = new Map<string, unknown>([["acme.trapped", hostile]]);
	const { host } = recorder();

	const result = adopt(host);

	assert.deepEqual(
		result.unsupported.map((refusal) => [refusal.surface, refusal.code]),
		[["contributions", "invalid-payload"]],
	);
	assert.ok(result.unsupported[0]!.detail.includes("invalid-contribution"), "the reader's own code is carried");
});

// ---------------------------------------------------------------------------------------------
// Attachment and disposal
// ---------------------------------------------------------------------------------------------

test("adopt() attaches the host, and dispose() detaches it and undoes what it registered", () => {
	const shell = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	shell.sections.register({ id: "music", title: "Music", lines: () => [] });
	const { host, disposed } = recorder();

	const result = adopt(host);
	assert.equal(getShellHost(), host, "the host is attached to the contract box");

	result.dispose();
	assert.deepEqual(disposed, ["sections:acme/music"], "the disposer the host returned ran");
	assert.equal(getShellHost(), undefined, "the seam is detached with it");
	assert.equal(entriesOf("sections").length, 1, "the plugin's registration belongs to the plugin, not to the host");

	result.dispose();
	assert.deepEqual(disposed, ["sections:acme/music"], "a second dispose() changes nothing");
});

test("a later adopt() replaces the attached host, and the replaced one's dispose keeps the new one", () => {
	const shell = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	shell.sections.register({ id: "music", title: "Music", lines: () => [] });
	const first = recorder();
	const second = recorder();

	const early = adopt(first.host);
	assert.equal(getShellHost(), first.host);
	const late = adopt(second.host);
	assert.equal(getShellHost(), second.host, "one process has one host");

	early.dispose();
	assert.equal(getShellHost(), second.host, "a replaced host's dispose does not detach its replacement");
	late.dispose();
	assert.equal(getShellHost(), undefined);
});
