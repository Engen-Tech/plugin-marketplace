/**
 * steward-pack-gate inside a pi-subagents child session. index.ts registers this file with
 * pi-subagents, which then loads it in every local child of the main session. It is not in the
 * package's extension list, so it never loads in a main session.
 *
 * It handles tool calls only. hooks/pack_gate.py checks each one under the main session's id, which
 * index.ts leaves in the environment (MAIN_SESSION_ENV). So a `before` command is held back by the
 * main session's open files, and a folder the child works in is checked when the main session
 * finishes its turn. The child's own finish is not checked.
 *
 * It fails open: with no main session named, or on any error, the tool call goes through.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { MAIN_SESSION_ENV, runHook, toolCallFields, toolCallResult } from "./index.ts";

export default function packGateChild(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		try {
			const fields = toolCallFields(event);
			const main = process.env[MAIN_SESSION_ENV];
			if (!fields || !main) return undefined;
			const { output } = await runHook("pre-tool", { session_id: main, cwd: ctx.cwd, ...fields });
			return toolCallResult(output);
		} catch {
			return undefined; // fail open: pi blocks a tool when its handler throws
		}
	});
}
