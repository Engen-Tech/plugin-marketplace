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
 * pi-subagents' background runner sets PI_SUBAGENT_CHILD=1, so this file registers nothing in a
 * child: a child's edits are seen when the main session finishes its turn.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const HOOK_SCRIPT = resolve(PLUGIN_ROOT, "hooks", "pack_gate.py");
/** Kill time for one hook call. */
export const HOOK_TIMEOUT_MS = 30_000;

const PACK_GATE_MESSAGE_TYPE = "steward-pack-gate";
/** pi tool name to the Claude tool name the script expects. */
const TOOL_NAMES: Record<string, string> = { bash: "Bash", edit: "Edit", write: "Write" };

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
	});

	pi.on("tool_call", async (event, ctx) => {
		try {
			const toolName = TOOL_NAMES[event.toolName];
			if (!toolName) return undefined;
			const input = (event.input ?? {}) as Record<string, unknown>;
			const toolInput = toolName === "Bash" ? { command: input.command } : { file_path: input.path };
			const output = await gate("pre-tool", { tool_name: toolName, tool_input: toolInput }, ctx);
			const decision = output?.hookSpecificOutput;
			if (decision?.permissionDecision === "deny") {
				return { block: true, reason: String(decision.permissionDecisionReason ?? "steward pack gate") };
			}
		} catch {
			// fail open: pi blocks a tool when its handler throws
		}
		return undefined;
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
