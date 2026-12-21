/**
 * steward-pack-gate for pi: asks for a stack-pack review of changed files before a turn ends or a
 * gated command (`before` in .steward/pack-gate.json) runs.
 *
 * Every decision is made by hooks/pack_gate.py in this plugin, called as
 * `pack_gate.py pi session-start|pre-tool|stop`. This file only translates pi events into that
 * script's Claude-shaped JSON payloads and maps its answers back onto pi's event results. It fails
 * open: if python3 cannot start (one notice) or the script errors, the tool call or reply goes
 * through.
 *
 * The interpreter is $STEWARD_PACK_GATE_PYTHON, else python3.
 *
 * Children of pi-subagents are checked by child.ts. A main session has pi-subagents load that file
 * in every local child. pi-subagents' background runner sets PI_SUBAGENT_CHILD=1, and this file
 * registers nothing there.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const HOOK_SCRIPT = resolve(PLUGIN_ROOT, "hooks", "pack_gate.py");
/** This plugin's extension for pi-subagents child sessions: see child.ts. */
export const CHILD_EXTENSION = resolve(dirname(fileURLToPath(import.meta.url)), "child.ts");
/**
 * Environment variable that names the main session to its children: the id this file sends to the
 * script. A child started in this process reads it here, and a background child's process inherits it.
 * One session of a process owns it, from its start to its shutdown: see requireInChildren.
 */
export const MAIN_SESSION_ENV = "STEWARD_PACK_GATE_PI_MAIN";
/** Kill time for one hook call. */
export const HOOK_TIMEOUT_MS = 30_000;

const PACK_GATE_MESSAGE_TYPE = "steward-pack-gate";
/** pi tool name to the Claude tool name the script expects. */
const TOOL_NAMES: Record<string, string> = { bash: "Bash", edit: "Edit", write: "Write" };
/** The tool pi-subagents registers; its source record gives the package's folder. */
const SUBAGENT_TOOL = "subagent";
/** The name pi-subagents shows for child.ts. */
const CHILD_ID = "steward-pack-gate";
/**
 * pi-subagents takes one registration of child extensions per main session, and a second one
 * throws. Steward plugins share that one through this table, which every copy of a plugin in the
 * process finds by the same key: main session id to each plugin's child file and the registration
 * that holds them all. A plugin adds its file, drops the registration and registers the whole list.
 */
const CHILD_SLOTS = Symbol.for("steward.pi.child-extensions.v1");

interface ChildSlot {
	/** Plugin name to that plugin's child extension file. */
	files: Map<string, string>;
	registration?: { dispose(): void };
}

type HookOutput = Record<string, any> | undefined;

interface HookResult {
	output: HookOutput;
	/** Set when the python interpreter itself could not be started. */
	missingPython?: boolean;
}

export function runHook(
	mode: string,
	payload: Record<string, unknown>,
	timeoutMs: number = HOOK_TIMEOUT_MS,
): Promise<HookResult> {
	return new Promise((done) => {
		let settled = false;
		const finish = (result: HookResult) => {
			if (!settled) {
				settled = true;
				done(result);
			}
		};
		let child;
		try {
			child = spawn(process.env.STEWARD_PACK_GATE_PYTHON || "python3", [HOOK_SCRIPT, "pi", mode], {
				env: { ...process.env },
				stdio: ["pipe", "pipe", "ignore"],
			});
		} catch {
			finish({ output: undefined, missingPython: true });
			return;
		}
		const chunks: Buffer[] = [];
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish({ output: undefined });
		}, timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => {
			chunks.push(chunk);
		});
		child.on("error", (err: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			finish({ output: undefined, missingPython: err.code === "ENOENT" });
		});
		child.on("close", () => {
			clearTimeout(timer);
			const text = Buffer.concat(chunks).toString("utf8").trim();
			if (!text) return finish({ output: undefined });
			try {
				const parsed = JSON.parse(text);
				finish({ output: parsed && typeof parsed === "object" ? parsed : undefined });
			} catch {
				finish({ output: undefined });
			}
		});
		child.stdin.on("error", () => {});
		child.stdin.end(JSON.stringify(payload));
	});
}

/** The script's payload fields for a pi tool call. Undefined for a tool the gate does not watch. */
export function toolCallFields(event: { toolName: string; input?: unknown }): Record<string, unknown> | undefined {
	const toolName = TOOL_NAMES[event.toolName];
	if (!toolName) return undefined;
	const input = (event.input ?? {}) as Record<string, unknown>;
	return { tool_name: toolName, tool_input: toolName === "Bash" ? { command: input.command } : { file_path: input.path } };
}

/** pi's result for the script's answer to `pre-tool`: a blocked call on a deny. */
export function toolCallResult(output: HookOutput): { block: true; reason: string } | undefined {
	const decision = output?.hookSpecificOutput;
	if (decision?.permissionDecision !== "deny") return undefined;
	return { block: true, reason: String(decision.permissionDecisionReason ?? "steward pack gate") };
}

function childSlots(): Map<string, ChildSlot> {
	const host = globalThis as unknown as Record<symbol, Map<string, ChildSlot> | undefined>;
	return (host[CHILD_SLOTS] ??= new Map());
}

/**
 * Makes this session the one that answers for the children of this process: it names itself in the
 * environment (`gateId`, the id this file sends to the script) and has pi-subagents load child.ts in
 * every local child. Does nothing while another session of this process holds a slot: this file then
 * runs in a child that lists the extension, or in a second main session, and the children stay with
 * the first one. Throws when pi-subagents is there and the registration fails.
 */
async function requireInChildren(pi: ExtensionAPI, session: string, gateId: string): Promise<void> {
	const slots = childSlots();
	if ([...slots.keys()].some((id) => id !== session)) return;
	// Also without pi-subagents: a pi started from another pi's shell inherits that one's value.
	process.env[MAIN_SESSION_ENV] = gateId;
	const tool = pi.getAllTools().find((candidate) => candidate.name === SUBAGENT_TOOL);
	if (!tool) return;
	const api = createRequire(join(tool.sourceInfo.baseDir, "package.json")).resolve("pi-subagents/required-child-extensions");
	const { registerRequiredChildExtensions } = await import(pathToFileURL(api).href);
	const slot = slots.get(session) ?? { files: new Map() };
	slots.set(session, slot);
	slot.files.set(CHILD_ID, CHILD_EXTENSION);
	slot.registration?.dispose();
	slot.registration = undefined;
	slot.registration = registerRequiredChildExtensions({
		sessionId: session,
		extensions: [...slot.files].map(([id, path]) => ({ id, path })),
	});
}

/**
 * Drops the session's registration and the name it gave in the environment. Every steward plugin of
 * a session shuts down with it.
 */
function releaseChildren(session: string, gateId: string): void {
	const slots = childSlots();
	slots.get(session)?.registration?.dispose();
	slots.delete(session);
	if (process.env[MAIN_SESSION_ENV] === gateId) delete process.env[MAIN_SESSION_ENV];
}

/**
 * The script's `source` for a pi start reason. The script takes files changed while a known session
 * was closed as its new starting point on "resume"; `startup` can be a continued session (`pi -c`),
 * so it counts too. A reload is the same live session and keeps the agent's unreviewed edits open.
 */
export function sessionSource(reason: unknown): string {
	if (reason === "resume" || reason === "startup") return "resume";
	if (reason === "reload") return "reload";
	return "startup";
}

/**
 * True when the turn answers the gate's own message, like Claude Code's stop_hook_active. Walks back
 * from the end: the gate's message means yes, a user message means no. Other custom messages, such
 * as the prose gate's, are passed over.
 */
export function isGateRetry(messages: readonly unknown[]): boolean {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as { role?: string; customType?: string };
		if (message?.role === "user") return false;
		if (message?.role === "custom" && message.customType === PACK_GATE_MESSAGE_TYPE) return true;
	}
	return false;
}

function sessionId(ctx: ExtensionContext): string {
	try {
		const id = ctx.sessionManager.getSessionId();
		if (id) return `pi-${id}`;
	} catch {
		// fall through
	}
	// Per process, so two sessions without an id never share state.
	return `pi-pid-${process.pid}`;
}

export default function packGate(pi: ExtensionAPI): void {
	if (process.env.PI_SUBAGENT_CHILD === "1") return;

	let warnedMissingPython = false;
	let warnedChildren = false;

	async function gate(mode: string, fields: Record<string, unknown>, ctx: ExtensionContext): Promise<HookOutput> {
		const payload = { session_id: sessionId(ctx), cwd: ctx.cwd, ...fields };
		const { output, missingPython } = await runHook(mode, payload);
		if (missingPython && ctx.hasUI && !warnedMissingPython) {
			warnedMissingPython = true;
			ctx.ui.notify("steward-pack-gate: python3 was not found, so the pack gate is off.", "warning");
		}
		return output;
	}

	pi.on("session_start", async (event, ctx) => {
		try {
			await gate("session-start", { source: sessionSource(event.reason) }, ctx);
		} catch {
			// fail open
		}
		try {
			await requireInChildren(pi, ctx.sessionManager.getSessionId(), sessionId(ctx));
		} catch (error) {
			// fail open: the children run unchecked, as they do without this registration
			if (ctx.hasUI && !warnedChildren) {
				warnedChildren = true;
				const cause = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`steward-pack-gate: pi subagents are not checked (${cause}).`, "warning");
			}
		}
	});

	pi.on("session_shutdown", (_event, ctx) => {
		try {
			releaseChildren(ctx.sessionManager.getSessionId(), sessionId(ctx));
		} catch {
			// nothing to release
		}
	});

	pi.on("tool_call", async (event, ctx) => {
		try {
			const fields = toolCallFields(event);
			return fields && toolCallResult(await gate("pre-tool", fields, ctx));
		} catch {
			return undefined; // fail open: pi blocks a tool when its handler throws
		}
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		try {
			if (event.outcome !== "completed") return undefined;
			const output = await gate("stop", { stop_hook_active: isGateRetry(event.context.contextMessages) }, ctx);
			if (output?.decision === "block" && typeof output.reason === "string") {
				return {
					entries: [
						...event.entries,
						{ type: "custom_message" as const, customType: PACK_GATE_MESSAGE_TYPE, content: output.reason, display: true },
					],
					continue: true,
				};
			}
			if (typeof output?.systemMessage === "string" && ctx.hasUI) ctx.ui.notify(output.systemMessage, "warning");
		} catch {
			// fail open
		}
		return undefined;
	});
}
