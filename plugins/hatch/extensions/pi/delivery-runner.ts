import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { HatchBuildItemResult, HatchBuildItemRunner } from "./build-runner.ts";
import type { CheckConvergenceResult, HatchCheckPlanEntry } from "./check-convergence.ts";
import {
  environmentPreflight,
  formatCheckDiagnosis,
  type HatchCheckDiagnosis,
  type HatchEnvironmentFinding,
} from "./check-environment.ts";
import {
  describeCompanionOutcome,
  HatchRepositoryAuthorityError,
  validateRecoveredCompanionCommit,
  type HatchCompanionResult,
  type HatchWriterCommitResult,
  type ProcessContext,
} from "./companion-runner.ts";
import { hostGitArgs } from "./worker-attestation.ts";
import { haltDisclosure, haltReason, readHaltView } from "./halt-record.ts";
import {
  checkDiagnosis,
  eventCheck,
  haltOfBuild,
  haltOfIntegration,
  haltOfWorkerFailure,
  noItemHaltSink,
  recordItemHalt,
  withCheck,
  workerFailureReason,
  discoveryBlockedReason,
  type HatchHaltKind,
  type ItemHalt,
  type ItemHaltSink,
} from "./item-halt.ts";
import { haltDeleteLine, noHaltRecordStore, type HaltRecordStore } from "./halt-writer.ts";
import type { DispatchLockLease, DispatchLockManager } from "./dispatch-lock.ts";
import { readEnvironmentConfig } from "./environment.ts";
import { lookupFloorCache } from "./floor-cache.ts";
import {
  clearBinderAttempts,
  GATE_ATTEMPT_CAPS,
  gateFileFor,
  itemSpecDigest,
  readAttempts,
  recordVerification,
  spentConcerns,
  type GateAttemptState,
  type HatchGateAttemptRecord,
  type HatchGatePhase,
  type HatchGateRole,
} from "./gate-attempts.ts";
import { effectiveGateVerdict, hostNextStepWithRerun, type HatchGateFinding } from "./gate-runner.ts";
import { deriveItemGitState, isItemMergeSubject } from "./git-state.ts";
import {
  decide,
  earlierRunOutcome,
  failedPromptOutcome,
  preflightOutcome,
  stopResult,
  unhandledAnswer,
  WAVE_NEXT,
  type NamedStop,
  type PassAction,
} from "./delivery-decision.ts";
import { takeSnapshot, type DeliverySnapshot } from "./delivery-snapshot.ts";
import { diagnoseItem } from "./state-diagnosis.ts";
import type { HatchIntegrationResult, HatchIntegrationRunner } from "./integration-runner.ts";
import { hostBlockedGate, type HatchVerificationResult } from "./verification-runner.ts";
import { validateCandidateHooks, validateMergeHooks } from "./hook-runner.ts";
import { HatchProcessManager, type BinderLifecycleOwner } from "./process-manager.ts";
import {
  emptyPhaseMs,
  gateReviewedEvent,
  hatchProvenance,
  safeProgress,
  type HatchFloorListReused,
  timePhase,
  trackRun,
  untimed,
  type HatchPhase,
  type HatchPhaseMs,
  type HatchProvenance,
  type HatchRunEvent,
  type HatchRunProgress,
  type HatchWaveNext,
} from "./run-events.ts";
import { resolveHatchScript } from "./script-catalog.ts";
import type {
  HatchWaveFinalizationResult,
  HatchWaveRunner,
} from "./wave-runner.ts";
import { HatchBuildWorkerRunner, type HatchWorkerResult } from "./worker-runner.ts";
import type { ChildFailure, ChildOutcome } from "./child-outcome.ts";
import { hatchModelsConfigPath, pinRoleModels, roleModelsOf } from "./role-models.ts";
import { WaveHostLedger } from "./wave-host-ledger.ts";

const exec = promisify(execFile);
const IDENTIFIER = /^[a-z0-9][a-z0-9-]*$/;
/** Oracle types that run against the project's environment (deliver_preflight.py ENV_ORACLE_TYPES). */
const STATEFUL_ENV_ORACLES = new Set(["integration", "e2e", "visual"]);
const MAX_OUTPUT = 8 * 1024 * 1024;

export interface DeliveryItem extends Record<string, unknown> {
  id: string;
  depends_on: string[];
  surfaces: string[];
  serialize?: boolean;
  shared_resources?: string[];
}

/** A successor binder's top-level `supersedes`, shape-checked as validate_binder.py does. */
interface SupersedesSpec {
  slug: string;
  carried: string[];
  dropped: string[];
}

interface DeliveryDocument {
  slug: string;
  sme: string[];
  work_items: DeliveryItem[];
  supersedes?: SupersedesSpec;
}

/**
 * The successor-binder report, with the key names of deliver_preflight.py's `supersedes`
 * packet field, plus the predecessor's retirement commit.
 */
export interface HatchSupersedesReport {
  predecessor: string;
  predecessor_integration: { name: string; tip: string | null };
  carried: Record<string, Record<string, unknown>>;
  dropped: Record<string, string>;
  findings: string[];
  ok: boolean;
  archive?: { status: "already-archived" | "committed"; commit: string };
}

interface PreflightPacket {
  validator?: { exit_status?: number; output?: string };
  default_branch?: string | null;
  default_branch_error?: string | null;
  integration_base?: { ref?: string | null; sha?: string | null };
  supersedes?: HatchSupersedesReport | null;
  done_provenance?: Record<string, { ok?: boolean; checker_output?: string; first_parent_reachable?: boolean }>;
  halt?: boolean;
}

// One finding of check_plan_inputs.py's hatch-plan-inputs-v1 report, as far as Pi reads it.
type InputFinding = { kind: string; halts: boolean; items: string[]; subject: string; detail: string; command?: string | null; output?: string };

export interface HatchDeliveryWave {
  wave: number;
  items: string[];
  builds: HatchBuildItemResult[];
  integrations: HatchIntegrationResult[];
  finalization?: HatchWaveFinalizationResult;
}

/** One item that halted in this run, so a result reader need not dig through `waves`. */
export interface HatchDeliveryHalt {
  item: string;
  phase: "build" | "merge";
  status: string;
  reason: string;
  // What kind of halt this is: a key of halt-record.json `kinds`.
  kind: HatchHaltKind;
  diagnosis?: HatchCheckDiagnosis;
  // Set when a gate child returned no verdict and the host wrote `blocked`: the exact
  // Pi request that resumes the run, then what to do first (wait, or pin a model).
  // Also set when the build worker itself returned `blocked`: the honest routes forward.
  nextStep?: string;
}

export interface HatchDeliveryResult {
  schema: "hatch-delivery-v1";
  binder: string;
  // `cleared`: the operator chose Clear and stop. The binder's hatch state is gone and
  // nothing was built; the run is finished, not halted.
  status: "complete" | "blocked" | "cleared";
  integrationWorktree: string;
  waves: HatchDeliveryWave[];
  message: string;
  companions?: HatchCompanionResult;
  supersedes?: HatchSupersedesReport;
  halts?: HatchDeliveryHalt[];
  // Set when the environment preflight stopped the run before any build.
  environmentFinding?: HatchEnvironmentFinding;
  // The current-spec gate-attempt ledger rows of every item that drew a counted
  // concern, was kicked back, or halted, including rows from earlier runs.
  gateAttempts?: HatchGateAttemptRecord[];
  // Set when a companion writer broke the host's authority and the host could
  // not put the repository config or hooks folder back. The run stopped there.
  authorityHalt?: HatchAuthorityHalt;
  // The hatch version and commit that ran this delivery.
  hatch?: HatchProvenance;
  // Time per phase, summed across items and gates that ran at the same time, each phase
  // less the phases nested inside it: worker children, build checks (finalization less its
  // gates), gate reviews, merges (integration less its gates) and post-wave floors.
  phaseMs?: HatchPhaseMs;
}

// The same runner with the named methods timed as one phase, so every call site counts.
function timedMethods<T extends object>(target: T, phase: HatchPhase, methods: readonly string[]): T {
  return new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key, object);
      if (typeof value !== "function") return value;
      if (typeof key === "string" && methods.includes(key)) {
        return (...args: unknown[]) => timePhase(phase, () => value.apply(object, args));
      }
      return value.bind(object);
    },
  });
}

export interface HatchAuthorityHalt {
  role: HatchWriterCommitResult["role"];
  restoreFailure: string;
  refusal?: string;
  nextStep: string;
  result: HatchWriterCommitResult;
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      maxBuffer: MAX_OUTPUT,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(stderr || `git ${args[0] ?? "command"} failed during delivery`);
  }
}

/** Work Clear would delete that no surviving ref reaches: a hatch branch, or an owned worktree's detached HEAD. */
interface UnlandedBranch {
  /** What the dialog names: the branch path after `hatch/<binder>/`, or `detached HEAD in <dir>`. */
  label: string;
  /** The branch name the restore command creates. */
  restoreName: string;
  tip: string;
  /** How many commits only this tip reaches. */
  count: number;
  /** Up to `UNLANDED_SAMPLE` of those commits, newest first. */
  sample: string[];
  backupRef: string;
}

/** How many unlanded shas the dialog shows per branch. */
const UNLANDED_SAMPLE = 3;
/** How many unlanded branches the dialog names in detail; the report always names all. */
const UNLANDED_SHOWN = 5;

/** A UTC stamp for the backup namespace: `YYYYMMDDTHHMMSSZ`. */
function backupStamp(now: Date = new Date()): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function commitCount(count: number): string {
  return `${count} commit${count === 1 ? "" : "s"}`;
}

/** The sampled shas oldest first; a leading `…` marks older commits left out. */
function shaSpan(branch: UnlandedBranch): string {
  const shown = [...branch.sample].reverse().map((sha) => sha.slice(0, 7)).join(", ");
  return branch.count > branch.sample.length ? `… ${shown}` : shown;
}

function unlandedDisclosure(branch: UnlandedBranch): string {
  return `Clear will delete ${branch.label}: ${branch.count} commit(s) on it exist on no other branch (${shaSpan(branch)}); Clear keeps a copy at ${branch.backupRef}.`;
}

/** The dialog's lines for unlanded work, bounded to the first `UNLANDED_SHOWN` entries. */
function unlandedDisclosures(unlanded: UnlandedBranch[]): string {
  const lines = unlanded.slice(0, UNLANDED_SHOWN).map(unlandedDisclosure);
  const more = unlanded.length - UNLANDED_SHOWN;
  if (more > 0) lines.push(`… and ${more} more branch(es) with unlanded commits; Clear keeps a copy of each.`);
  return lines.join("\n");
}

function keptReport(branch: UnlandedBranch): string {
  return `kept unlanded work at ${branch.backupRef} (${commitCount(branch.count)}); restore with: git branch ${branch.restoreName} ${branch.backupRef}`;
}

/** Detached HEADs in a `worktree list --porcelain` listing, by worktree path. */
function detachedHeads(porcelain: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const block of porcelain.split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    const head = lines.find((line) => line.startsWith("HEAD "))?.slice("HEAD ".length);
    if (path && head && lines.includes("detached")) result.set(path, head);
  }
  return result;
}

// A read-only git call with the hardened options, for the result's report: it
// can run after a companion halted on repository authority the host could not
// put back, so no hook or fsmonitor in that config may run.
async function readGit(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", hostGitArgs(cwd, args), {
      encoding: "utf8",
      maxBuffer: MAX_OUTPUT,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(stderr || `git ${args[0] ?? "command"} failed during delivery`);
  }
}

async function updateRefsTransaction(cwd: string, commands: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn("git", ["-C", cwd, "update-ref", "--stdin"], {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(output.trim() || `git update-ref transaction failed (${code})`));
    });
    child.stdin.end(`start\n${commands.join("\n")}\nprepare\ncommit\n`);
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function parseBinder(raw: string, binder: string): DeliveryDocument {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`Hatch binder '${binder}' is not valid JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Hatch binder '${binder}' is not an object`);
  }
  const document = value as { slug?: unknown; work_items?: unknown };
  if (document.slug !== binder || !Array.isArray(document.work_items)) {
    throw new Error(`Hatch binder '${binder}' has invalid identity or work_items`);
  }
  const ids = new Set<string>();
  // An oracle that needs a stateful environment the binder cannot isolate serializes
  // (skills/hatch-deliver/SKILL.md, deliver:env; deliver_preflight.py's stateful-env gate).
  const envContract = (value as { env_contract?: unknown }).env_contract;
  const supportsIsolation = Boolean(
    envContract && typeof envContract === "object" &&
      (envContract as { supports_isolation?: unknown }).supports_isolation === true,
  );
  const items = document.work_items.map((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error(`Hatch binder '${binder}' contains a malformed work item`);
    }
    const item = candidate as Record<string, unknown>;
    if (typeof item.id !== "string" || !IDENTIFIER.test(item.id) || ids.has(item.id)) {
      throw new Error(`Hatch binder '${binder}' contains a duplicate or invalid item id`);
    }
    ids.add(item.id);
    const dependencies = item.depends_on ?? [];
    if (!Array.isArray(dependencies) || !dependencies.every((id) => typeof id === "string" && IDENTIFIER.test(id))) {
      throw new Error(`Hatch item '${item.id}' has invalid dependencies`);
    }
    const declared = Array.isArray(item.touches)
      ? item.touches
      : Array.isArray(item.files)
        ? item.files
        : [];
    const declaredSurfaces = declared.filter((path): path is string => typeof path === "string");
    const surfaces = declaredSurfaces.length > 0 ? [...new Set(declaredSurfaces)].sort() : ["*"];
    const oracleType = item.oracle && typeof item.oracle === "object"
      ? (item.oracle as { type?: unknown }).type
      : undefined;
    const statefulEnv = typeof oracleType === "string" &&
      STATEFUL_ENV_ORACLES.has(oracleType) && !supportsIsolation;
    const serialize = item.serialize === true || statefulEnv;
    const sharedResources = Array.isArray(item.shared_resources)
      ? [...new Set(
          item.shared_resources.filter(
            (resource): resource is string => typeof resource === "string",
          ),
        )].sort()
      : [];
    return {
      ...item,
      id: item.id,
      depends_on: [...dependencies] as string[],
      surfaces,
      serialize,
      shared_resources: sharedResources,
    };
  });
  for (const item of items) {
    for (const dependency of item.depends_on) {
      if (!ids.has(dependency) || dependency === item.id) {
        throw new Error(`Hatch item '${item.id}' has an unknown or self dependency '${dependency}'`);
      }
    }
  }
  const sme = (value as { sme?: unknown }).sme ?? [];
  if (!Array.isArray(sme) || !sme.every((id) => typeof id === "string" && IDENTIFIER.test(id))) {
    throw new Error(`Hatch binder '${binder}' has invalid sme pins`);
  }
  const supersedes = parseSupersedes((value as { supersedes?: unknown }).supersedes, binder, ids);
  return {
    slug: binder,
    sme: [...new Set(sme)] as string[],
    work_items: items,
    ...(supersedes ? { supersedes } : {}),
  };
}

/** The same cross-reference rules, and wording, as validate_binder.py's supersedes check. */
function parseSupersedes(raw: unknown, binder: string, ids: Set<string>): SupersedesSpec | undefined {
  if (raw === undefined) return undefined;
  const identifiers = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((id) => typeof id === "string" && IDENTIFIER.test(id));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Hatch binder '${binder}' has a malformed supersedes`);
  }
  const value = raw as { slug?: unknown; carried?: unknown; dropped?: unknown };
  const extra = Object.keys(value).filter((key) => !["slug", "carried", "dropped"].includes(key));
  if (
    typeof value.slug !== "string" ||
    !IDENTIFIER.test(value.slug) ||
    !identifiers(value.carried) ||
    value.carried.length === 0 ||
    (value.dropped !== undefined && !identifiers(value.dropped)) ||
    extra.length > 0
  ) {
    throw new Error(`Hatch binder '${binder}' has a malformed supersedes`);
  }
  const dropped = (value.dropped as string[] | undefined) ?? [];
  if (value.slug === binder) {
    throw new Error("supersedes: a binder cannot supersede its own slug");
  }
  for (const id of value.carried) {
    if (!ids.has(id)) throw new Error(`supersedes: carried id '${id}' is not a work item of this binder`);
  }
  for (const id of value.carried) {
    if (dropped.includes(id)) throw new Error(`supersedes: id '${id}' is both carried and dropped`);
  }
  return { slug: value.slug, carried: [...new Set(value.carried)], dropped: [...new Set(dropped)] };
}

/** Why a successor's preflight packet is a stop, or undefined when it may proceed. */
function successorHalt(packet: PreflightPacket, planned: SupersedesSpec): string | undefined {
  const reasons: string[] = [];
  if (packet.validator?.exit_status !== 0) {
    reasons.push(`binder validation failed: ${packet.validator?.output ?? "no validator output"}`);
  }
  if (packet.default_branch_error) reasons.push(packet.default_branch_error);
  const report = packet.supersedes;
  if (!report) {
    if (reasons.length === 0) reasons.push("preflight returned no supersedes report for a successor binder");
  } else {
    reasons.push(...report.findings);
    for (const [id, record] of Object.entries(report.carried)) {
      if (record.ok === true) continue;
      const detail = typeof record.finding === "string"
        ? record.finding
        : record.first_parent_reachable === false
          ? `refs/hatch/${report.predecessor}/item-${id}/done is not first-parent reachable on ${report.predecessor_integration.name}`
          : String(record.checker_output ?? "provenance check failed");
      reasons.push(`carried item '${id}': ${detail}`);
    }
    if (
      report.predecessor !== planned.slug ||
      !sameStrings(Object.keys(report.carried), planned.carried)
    ) {
      reasons.push("the preflight supersedes report disagrees with the binder's supersedes");
    }
    if (reasons.length === 0 && !report.ok) reasons.push("the successor's carried work is unproven");
  }
  for (const [id, record] of Object.entries(packet.done_provenance ?? {})) {
    if (record.ok !== true) {
      reasons.push(`done ref for '${id}' failed provenance: ${record.checker_output ?? "not first-parent reachable"}`);
    }
  }
  if (reasons.length === 0 && packet.halt) reasons.push("preflight set halt");
  return reasons.length > 0 ? reasons.join("; ") : undefined;
}

/**
 * The halt for a wave build that produced no mergeable checkpoint. An empty build is
 * either a whiff (re-dispatch) or a change already on the base (a plan change through a
 * per docs/how-to/binder-repair.md, with the oracle receipt as its evidence); neither writes a completion ref.
 * A blocked or failed build's reason comes from buildHaltReason; this text is its fallback.
 */
function buildHaltMessage(item: string, status: string): string {
  if (status === "already-present") {
    return (
      `Item '${item}' is already present on the base: its diff against the merge base is empty ` +
      "and its oracle passes on HEAD, so there is nothing to build or merge and no done ref was written. " +
      "The way forward is a plan change per docs/how-to/binder-repair.md: a successor binder that drops " +
      "or amends the item when other items are done, or withdrawing the binder when none is. " +
      "The oracle receipt in the build result is the evidence for " +
      "that decision, and it is only as strong as the item's oracle."
    );
  }
  if (status === "no-change") {
    return (
      `Item '${item}' produced no change, and its work is not proven present on the base; ` +
      "no completion ref was written. Re-dispatch the item's worker."
    );
  }
  return `Item '${item}' did not produce a mergeable built checkpoint (${status}).`;
}

/** Build statuses that leave no mergeable checkpoint; every other status is merged serially. */
const BUILD_HALT_STATUSES = ["failed", "blocked", "no-change", "already-present"];

interface DeferredItem {
  status: string;
  message: string;
}

/**
 * The reason recorded for an item whose build halted. A blocked build carries the
 * worker's own words; a failed build carries the host's message plus the gate findings
 * that capped it, in the same shape as a merge-time failure; an empty build keeps its
 * specific text.
 */
function buildHaltReason(build: HatchBuildItemResult): string {
  const detail = build.message?.trim();
  const checkFailure = build.finalization?.checkFailure;
  if (build.status === "failed") {
    const reason = haltReasonWithFindings(build.message ?? "", checkFailure, [build.finalization?.verification]);
    if (reason.trim()) return reason;
  }
  // A blocked build is how a failing floor, oracle, or setup check halts, so its
  // diagnosis follows the message here too.
  if (build.status === "blocked" && detail) return haltReasonWithFindings(detail, checkFailure, []);
  return buildHaltMessage(build.item, build.status);
}

/**
 * The halt for a kickback whose worker changed nothing: the review of the unchanged tip
 * stands, no automatic retry follows, and the worker's own reason is quoted as its words.
 * It names no attempt count, because no cap was spent.
 */
function noChangeHaltReason(
  item: string,
  phase: HatchGatePhase,
  role: HatchGateRole | undefined,
  tip: string,
  words: string,
  what: "kickback" | "send-back" = "kickback",
): string {
  const gate = role ? ` ${GATE_NAMES[role]}` : "";
  return (
    `Item '${item}' ${phase}-time${gate} ${what} changed nothing, so the review of ` +
    `${shortSha(tip)} stands and no automatic retry follows. The worker said: "${clipText(words.replace(/\s+/g, " ").trim(), 500)}"`
  );
}

function phaseMsOf(build: HatchBuildItemResult): { phaseMs?: HatchPhaseMs } {
  return build.phaseMs ? { phaseMs: build.phaseMs } : {};
}

/** The event a settled build reports: halted with its reason, or built. */
function buildEvent(wave: number | undefined, build: HatchBuildItemResult): HatchRunEvent {
  const at = wave !== undefined ? { wave } : {};
  return BUILD_HALT_STATUSES.includes(build.status)
    ? {
        kind: "item-halted",
        ...at,
        item: build.item,
        status: build.status,
        reason: buildHaltReason(build),
        ...withCheck(eventCheck(checkDiagnosis(build.finalization?.checkFailure))),
        ...phaseMsOf(build),
      }
    : { kind: "item-built", ...at, item: build.item, status: build.status, attempts: build.attempts, ...phaseMsOf(build) };
}

/** A failed build's halt reason and the gate whose cap it spent; a no-change halt spent none. */
function failedBuildHalt(build: HatchBuildItemResult): { reason: string; gate?: HaltGate } {
  const verification = build.finalization?.verification;
  // The gate whose cap the build spent, set where its cap test fired; else the first concern.
  const role = build.capGate ?? verificationConcern(verification);
  if (build.noChange) {
    const words = build.worker?.summary ?? build.message;
    return { reason: noChangeHaltReason(build.item, "build", role, build.commit ?? "", words) };
  }
  return { reason: buildHaltReason(build), ...(role ? { gate: { role, phase: build.capPhase ?? "build", verification } } : {}) };
}

/**
 * The delivery's mapping of a halted build: the halt its `halts` entry and event report.
 * The build wrote its record from its own mapping of the same result (build-runner.ts);
 * build-runner.test.ts pins the two byte-equal for every build halt kind.
 */
export function buildHaltOf(build: HatchBuildItemResult, integrationTip: string | null): Omit<ItemHalt, "reason" | "wave"> {
  // The gate failedBuildHalt names is the one the record names.
  const gate = build.status === "failed" ? failedBuildHalt(build).gate : undefined;
  return haltOfBuild(build, { integrationTip, ...(gate ? { capGate: gate.role } : {}) });
}

/**
 * The halt's gate as the ledger shows it. Acceptance and safety review in parallel, so the
 * halting review can carry a concern from both while only one gate's cap is spent; the
 * failed build names the first concern, and the ledger, read where the prompt opens,
 * names the gate whose cap ran out.
 */
function spentHaltGate(halt: HaltGate | undefined, attempts: ItemAttemptsRead): HaltGate | undefined {
  if (!halt || !("records" in attempts) || attempts[gateFileFor(halt.role)].exhausted) return halt;
  const role = (["acceptance-gate", "visual-gate", "safety-gate"] as const).find((each) => {
    const gate = halt.verification?.gates[GATE_KEYS[each]];
    return gate !== undefined && effectiveGateVerdict(each, gate.verdict, gate.findings) === "concerns" &&
      attempts[gateFileFor(each)].exhausted;
  });
  return role ? { ...halt, role } : halt;
}

/**
 * At most one acceptance and two safety kickbacks per item, across build and merge:
 * (2 - 1) + (3 - 1) rounds. Each round needs a new counted concern, so a further round
 * means the accounting itself is wrong.
 */
const MAX_KICKBACK_ROUNDS = 3;

const GATE_NAMES: Record<HatchGateRole, string> = {
  "acceptance-gate": "acceptance",
  "safety-gate": "safety",
  "visual-gate": "visual",
};

const GATE_KEYS = {
  "acceptance-gate": "acceptance",
  "safety-gate": "safety",
  "visual-gate": "visual",
} as const;

type HatchItemAttempts = Awaited<ReturnType<typeof readAttempts>>;

/** An item's ledger as read for a prompt or a result: the attempts, or why they could not be read. */
type ItemAttemptsRead = HatchItemAttempts | { error: string };

/** The gate whose spent cap halted an item, named where the halt happened, and the review that spent it. */
interface HaltGate {
  role: HatchGateRole;
  phase: HatchGatePhase;
  verification?: HatchVerificationResult;
  // The integration tip and merge tree a merge-time review judged.
  merge?: { integrationTip: string; mergeTree: string };
}

/** The prompt's label for sending a cap-halted item back to its own worker once more. */
const SEND_BACK_CHOICE = "Send back to the worker once";

type BriefFinding = Pick<HatchGateFinding, "severity" | "code" | "path" | "line"> & Partial<Pick<HatchGateFinding, "message" | "nextStep">>;

/** The review whose findings go back to a worker. */
interface FindingsReview {
  findings: readonly BriefFinding[];
  evidenceHash?: string;
  citationDefects?: HatchVerificationResult["citationDefects"];
  merge?: { integrationTip: string; mergeTree: string };
}

/**
 * What a worker gets with a review's findings, the same for a merge kickback and a
 * send-back: the reviewed tip; for a merge-time review the integration tip, merge base and
 * merge tree; the evidence hash; the findings' structured fields only; and the host-proven
 * citation defects, so the worker sees the exact lines when a finding is vague. No gate
 * summary, no earlier attempt, no worker narrative.
 */
async function findingsBrief(
  repoRoot: string,
  head: Record<string, unknown>,
  itemTip: string,
  review: FindingsReview,
): Promise<Record<string, unknown>> {
  const merge = review.merge;
  return {
    ...head,
    itemTip,
    ...(merge
      ? {
          integrationTip: merge.integrationTip,
          mergeBase: await git(repoRoot, ["merge-base", merge.integrationTip, itemTip]),
          mergeTree: merge.mergeTree,
        }
      : {}),
    ...(review.evidenceHash ? { evidenceHash: review.evidenceHash } : {}),
    findings: review.findings.map((finding) => ({
      severity: finding.severity,
      code: finding.code,
      ...(finding.path !== undefined ? { path: finding.path } : {}),
      ...(finding.line !== undefined ? { line: finding.line } : {}),
      ...(finding.message !== undefined ? { message: finding.message } : {}),
      ...(finding.nextStep !== undefined ? { nextStep: finding.nextStep } : {}),
    })),
    ...(review.citationDefects && review.citationDefects.length > 0 ? { citationDefects: review.citationDefects } : {}),
  };
}

/** What "Send back to the worker once" sends: the gate whose spent cap halted the item, and that review. */
interface SendBackOffer extends FindingsReview {
  role: HatchGateRole;
  phase: HatchGatePhase;
  attempt: number; // the gate's counted concerns so far
  cap: number;
  // Set when the review comes from the attempt ledger, which keeps no finding text.
  fromLedger?: true;
}

/**
 * The send-back choice for a failed item, or undefined when no spent gate cap halted it.
 * The ledger's own count decides that the cap is spent; an unreadable ledger file leaves
 * the count unknown and caps every gate on its first concern, so the choice's text would
 * not hold. A halt this run saw names its gate and review (`seen`); a no-change halt, a
 * check failure and a host verdict name none. A halt from an earlier run, or one that names
 * a gate but no review (a recovery that was not reviewed again), has no cause to read, so the newest review that counted a concern of a spent gate on the failed tip's own
 * bytes decides (`spentConcerns`, the key the Fix and rerun refusal reads): a later review
 * that counted nothing, such as an Accept that did not land, does not hide it.
 */
export function sendBackOffer(
  attempts: ItemAttemptsRead,
  seen: boolean,
  halt: HaltGate | undefined,
  failedTip: { commit: string; tree: string },
): SendBackOffer | undefined {
  if (!("records" in attempts) || attempts.acceptance.error || attempts.safety.error) return undefined;
  if (seen && (!halt || halt.verification)) {
    const gate = halt?.verification?.gates[GATE_KEYS[halt.role]];
    if (!halt || !gate || !attempts[gateFileFor(halt.role)].exhausted) return undefined;
    const state = attempts[gateFileFor(halt.role)];
    return {
      role: halt.role,
      phase: halt.phase,
      attempt: state.counted,
      cap: state.cap,
      findings: gate.findings,
      evidenceHash: halt.verification?.evidenceHash,
      citationDefects: halt.verification?.citationDefects,
      merge: halt.merge,
    };
  }
  const row = attemptGroups(spentConcerns(attempts, { tree: failedTip.tree, commits: [failedTip.commit] })).at(-1)?.[0];
  if (!row) return undefined;
  const state = attempts[gateFileFor(row.role)];
  return {
    role: row.role,
    phase: row.phase,
    attempt: state.counted,
    cap: state.cap,
    findings: row.findings,
    evidenceHash: row.evidenceHash,
    ...(row.integrationTip ? { merge: { integrationTip: row.integrationTip, mergeTree: row.reviewedTree } } : {}),
    fromLedger: true,
  };
}

/**
 * The gate a verification's effective `concerns` came from, classified as the build loop
 * does (acceptance, then visual, then safety), read from the verdicts themselves for when
 * no ledger row could be written.
 */
function verificationConcern(verification: HatchIntegrationResult["verification"]): HatchGateRole | undefined {
  if (!verification) return undefined;
  return (["acceptance-gate", "visual-gate", "safety-gate"] as const).find((role) => {
    const gate = verification.gates[GATE_KEYS[role]];
    return gate ? effectiveGateVerdict(role, gate.verdict, gate.findings) === "concerns" : false;
  });
}

/**
 * The gate a merge-time retry kicks back on: the one whose ledger row just written is a
 * counted concern, acceptance before visual before safety as the build loop classifies
 * it. The rows carry the effective verdict, so a minor-only acceptance concern spends
 * nothing and is not a kickback.
 */
function countedConcern(rows: readonly HatchGateAttemptRecord[]): HatchGateRole | undefined {
  return (["acceptance-gate", "visual-gate", "safety-gate"] as const).find((role) =>
    rows.some((row) => row.role === role && row.counted),
  );
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function findingLabel(finding: HatchGateAttemptRecord["findings"][number]): string {
  const where = finding.path ? ` ${finding.path}${finding.line !== undefined ? `:${finding.line}` : ""}` : "";
  return `[${finding.severity}] ${finding.code}${where}`;
}

/**
 * One attempt per gate review of the same bytes: rows of one phase, item tip, reviewed
 * tree and integration tip, one row per role. Two reviews of the same bytes stay two
 * attempts, because a role already present starts the next one.
 */
function attemptGroups(records: readonly HatchGateAttemptRecord[]): HatchGateAttemptRecord[][] {
  const groups: { key: string; rows: HatchGateAttemptRecord[] }[] = [];
  for (const record of records) {
    const key = [record.phase, record.itemTip, record.reviewedTree, record.integrationTip ?? ""].join(" ");
    const group = groups.find((entry) => entry.key === key && !entry.rows.some((row) => row.role === record.role));
    if (group) group.rows.push(record);
    else groups.push({ key, rows: [record] });
  }
  return groups.map((group) => group.rows);
}

const ATTEMPT_LINE_LIMIT = 300;

function attemptLine(index: number, rows: readonly HatchGateAttemptRecord[]): string {
  const [first] = rows;
  const where = first.integrationTip
    ? `${shortSha(first.itemTip)} onto ${shortSha(first.integrationTip)}`
    : shortSha(first.itemTip);
  const verdicts = rows.map((row) => {
    const findings = row.verdict === "concerns" && row.findings.length > 0
      ? `: ${row.findings.map(findingLabel).join(", ")}`
      : "";
    const label = row.source === "host-citation-check"
      ? `${GATE_NAMES[row.role]} (host citation check)`
      : row.source === "host-worker-check"
        ? `${GATE_NAMES[row.role]} (host worker check)`
        : row.source === "host-reused-review"
          ? `${GATE_NAMES[row.role]} (reused build review)`
          : GATE_NAMES[row.role];
    return `${label} ${row.verdict}${findings}`;
  }).join(" · ");
  return clipText(`  ${index}. ${first.phase.padEnd(5)}  ${where.padEnd(22)}  ${verdicts}`, ATTEMPT_LINE_LIMIT);
}

/**
 * Every recorded attempt, newest last, within `budget` characters: the oldest give way
 * first and the heading says how many were dropped. Empty when nothing is recorded or
 * not even the newest attempt fits.
 */
function attemptsBlock(records: readonly HatchGateAttemptRecord[], budget: number): string {
  const lines = attemptGroups(records).map((rows, index) => attemptLine(index + 1, rows));
  for (let dropped = 0; dropped < lines.length; dropped += 1) {
    const heading = dropped > 0
      ? `Attempts (newest last; ${dropped} earlier attempt${dropped === 1 ? "" : "s"} not shown):`
      : "Attempts (newest last):";
    const text = [heading, ...lines.slice(dropped)].join("\n");
    if (text.length <= budget) return text;
  }
  return "";
}

/** A computed fact, offered without interpretation: every concern of the gate named a code no other one did. */
function distinctCodesLine(records: readonly HatchGateAttemptRecord[], role: HatchGateRole): string {
  const file = gateFileFor(role);
  const concerns = records.filter((record) => record.counted && gateFileFor(record.role) === file);
  if (concerns.length < 2) return "";
  const seen = new Set<string>();
  for (const concern of concerns) {
    const codes = new Set(concern.findings.map((finding) => finding.code));
    if (codes.size === 0 || [...codes].some((code) => seen.has(code))) return "";
    for (const code of codes) seen.add(code);
  }
  return `Each ${file} concern above names a different finding code.`;
}

/**
 * The fix/accept/defer prompt: why the item halted, every recorded attempt, and what each
 * choice does. The labels stay fixed, because the run compares them by string.
 * `halt` is the gate whose cap halted the item, passed from where the halt happened; a halt
 * with no gate (a failed check, a worker that changed nothing, an earlier run) gets the
 * plain heading. `sendBack`, when set, adds the send-back choice after Fix and rerun;
 * `sendBackWithheld` says instead why it is not offered. `fixRefused` says why the last
 * Fix and rerun did not run. The reason and the attempt list share the halt-reason budget.
 */
export function failedPrompt(
  binder: string,
  item: string,
  reason: string,
  attempts: ItemAttemptsRead | undefined,
  halt?: HaltGate,
  sendBack?: SendBackOffer,
  sendBackWithheld?: string,
  fixRefused?: string,
): string {
  const branch = `hatch/${binder}/item-${item}`;
  const ledger = attempts && "records" in attempts ? attempts : undefined;
  const gate = halt ? GATE_NAMES[halt.role] : undefined;
  const state = halt && ledger ? ledger[gateFileFor(halt.role)] : undefined;
  // A send-back or a Fix and rerun can add a counted concern past the cap.
  const counts = halt && state && !state.error
    ? state.counted > state.cap
      ? ` after ${state.counted} ${gateFileFor(halt.role)} attempts, past its cap of ${state.cap}`
      : ` after ${state.counted} of ${state.cap} ${gateFileFor(halt.role)} attempts`
    : "";
  const head = halt
    ? `Hatch item '${item}' halted at the ${halt.phase}-time ${gate} gate${counts}.\n${reason}`
    : `Hatch item '${item}' halted: ${reason}`;
  // integrate() waives only acceptance-gate concerns; a safety or visual concern blocks an accept.
  const accept = !halt
    ? "  Accept exact current findings: re-runs the gates once. An acceptance finding is waived exactly as the fresh review returns it, with the reason you type; a safety or visual finding cannot be waived, so the item lands only if that review raises none."
    : halt.role === "safety-gate"
      ? "  Accept exact current findings: a safety finding cannot be waived. Accept re-runs both gates once and lands the item only if that fresh review raises no safety finding."
      : halt.role === "visual-gate"
        ? "  Accept exact current findings: a visual finding cannot be waived. Accept re-runs the gates once and lands the item only if that fresh review raises no visual or safety finding."
        : "  Accept exact current findings: re-runs the gates once and shows you the findings that fresh review returns, which can differ from those above. Those shown findings are what the waiver covers, with the reason you type; then it merges and runs the floor again. A safety finding cannot be waived: if the fresh review raises one, or gives no verdict, the accept stops before asking.";
  let history = "";
  if (attempts && !ledger) {
    history = `The attempt list could not be read: ${(attempts as { error: string }).error}`;
  } else if (ledger) {
    const codes = halt ? distinctCodesLine(ledger.records, halt.role) : "";
    // The reason and the history are joined by a blank line, inside one budget.
    const room = HALT_REASON_LIMIT - reason.length - 2 - (codes ? codes.length + 1 : 0);
    const block = attemptsBlock(ledger.records, room);
    history = block ? [block, codes].filter(Boolean).join("\n") : "";
  }
  return [
    head,
    fixRefused,
    history,
    [
      "What each choice does:",
      `  Fix and rerun: re-validates the branch tip (checks, then both gates) after you commit a fix on ${branch}. It edits nothing itself${
        gate ? `, and no automatic retry remains for the ${gate} gate` : ""
      }.`,
      ...(sendBack ? [sendBackLine(sendBack)] : []),
      ...(sendBackWithheld ? [`  ${SEND_BACK_CHOICE} is not offered: ${sendBackWithheld}`] : []),
      accept,
      `  Defer and stop delivery: stops the run and keeps the failed ref. To fix it by hand, commit the fix on ${branch} with [hatch:item-${item}] in the subject, then run the delivery again; hatch treats the moved tip as your fix and re-validates it without asking, unless a gate whose attempts are used up judged its committed files with concerns: then the item halts here again.`,
    ].join("\n"),
  ].filter(Boolean).join("\n\n");
}

/** What the send-back choice does and does not do, for the gate whose cap halted the item. */
function sendBackLine(offer: SendBackOffer): string {
  const gate = GATE_NAMES[offer.role];
  const findings = offer.fromLedger
    ? `the ${gate} findings from the attempt list above as feedback (their code, path and line; the finding text is not stored)`
    : `the ${gate} findings above as feedback`;
  return (
    `  ${SEND_BACK_CHOICE}: runs the item's worker once more with ${findings}, although its ${offer.cap} ${gateFileFor(offer.role)} attempts are used up. ` +
    "Its change then goes through the checks and both gates like any attempt, and lands only if they pass; nothing is waived. " +
    `If the worker changes nothing, or the ${gate} gate still has concerns, the item halts here again, as it does when any gate runs out of attempts. ` +
    "If the build is blocked instead, for example by a failed check, it waits for the next run like any blocked build. " +
    "A gate with attempts left can still send the item back on its own."
  );
}

/** The paths an item worktree changed and has not committed: tracked edits and untracked files. */
async function uncommittedPaths(worktree: string): Promise<string[]> {
  const tracked = await git(worktree, ["diff", "HEAD", "--name-only", "-z"]);
  const untracked = await git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set(`${tracked}\0${untracked}`.split("\0").filter(Boolean))];
}

/** Why the send-back waits for a clean worktree, naming the worktree, its changes and the way on. */
function uncommittedReason(worktree: string, paths: readonly string[], binder: string, item: string): string {
  const shown = paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` and ${paths.length - 5} more` : "");
  return (
    `the item worktree ${worktree} has uncommitted changes (${shown}). Discard them, or commit them on ` +
    `hatch/${binder}/item-${item} with [hatch:item-${item}] in the subject as your fix; then choose Defer and run the ` +
    "delivery again, and hatch offers this choice again or re-validates your commit."
  );
}

/** A halt reason followed by the attempt list, the whole bounded by the halt-reason limit. */
function withAttempts(reason: string, records: readonly HatchGateAttemptRecord[]): string {
  const block = attemptsBlock(records, HALT_REASON_LIMIT - reason.length - 1);
  return block ? `${reason}\n${block}` : reason;
}

/** A seeded kickback that came back, routed by the delivery loop. */
type KickbackOutcome =
  | { status: "integrated"; integration: HatchIntegrationResult; checks: HatchCheckPlanEntry[] }
  // A failed ref is at the item tip and the next pass asks the human. `gate` names the
  // gate whose cap halted it, when a cap did. `build` is the rebuild, when the rebuild is
  // what halted it: the halt is mapped from it, not from the first integration.
  // `haltUnrecorded` says why the halt record could not ride the `failed` write.
  | { status: "failed"; integration: HatchIntegrationResult; reason: string; checkFailure?: CheckConvergenceResult; gate?: HaltGate; build?: HatchBuildItemResult; haltUnrecorded?: string }
  // No ref was written: the item sits out the rest of this run, as a blocked build does.
  // `verification` is the rebuild's own, the one whose gate halted it.
  // `nextStep` is set when the rebuild's own worker returned `blocked`.
  | { status: "deferred"; integration: HatchIntegrationResult; buildStatus: string; reason: string; checkFailure?: CheckConvergenceResult; verification?: HatchVerificationResult; nextStep?: string; build: HatchBuildItemResult };

/**
 * The halt record's update-ref lines for a kickback that ends `failed`, prepared from the
 * outcome #kickBack is about to return, for the transaction that writes `failed`. Never
 * throws: `error` says why no lines could be prepared, and `failed` is then written alone.
 */
type KickbackHaltLines = (
  fail: Omit<Extract<KickbackOutcome, { status: "failed" }>, "status" | "haltUnrecorded">,
) => Promise<{ lines: readonly string[]; error?: string }>;

/** The outcome field that carries a record the kickback's `failed` write could not keep. */
function unrecorded(kept: { error?: string }): { haltUnrecorded?: string } {
  return kept.error !== undefined ? { haltUnrecorded: kept.error } : {};
}

/**
 * Every item a wave set aside, for its `wave-finished` event: the halts recorded since the
 * wave began, then any item the wave finalization names as failed that no halt covers.
 * One entry per item; a later halt of the same item replaces the earlier one.
 */
function waveHalted(
  halts: readonly HatchDeliveryHalt[],
  failedItems: readonly string[] = [],
): { item: string; status: string }[] {
  const byItem = new Map<string, string>();
  for (const halt of halts) byItem.set(halt.item, halt.status);
  for (const item of failedItems) if (!byItem.has(item)) byItem.set(item, "failed");
  return [...byItem].map(([item, status]) => ({ item, status }));
}

/**
 * How the item stands after a halt, which decides what the rerun does. `kept`: no ref
 * was written (a blocked build, a deferred kickback, a blocked recovery), so the rerun
 * resumes from Git. `failed`: a failed ref was written at merge or accept time, so the
 * rerun stops at the fix, accept or defer prompt and only "Fix and rerun" re-validates it.
 */
type HaltRerun = "kept" | "failed";

/**
 * The next step for a halt whose gate child returned no verdict. Pi has no `hatch
 * deliver` command: an operator asks in plain language and the skill calls
 * `hatch_dispatch deliverBinder`, so the step names both. The gate's own remedy (wait,
 * or pin another model) keeps its place before or after the rerun.
 */
function rerunSentence(binder: string, rerun: HaltRerun): string {
  const request = `ask Pi to \`Deliver binder ${binder}.\` again (\`hatch_dispatch\` action \`deliverBinder\`)`;
  return rerun === "failed"
    ? `${request} in a session that can show its prompt, and choose "Fix and rerun". The item is marked failed, and that choice re-validates it.`
    : `${request}. The candidate is kept and the rerun resumes from Git.`;
}

function hostVerdictNextStep(
  binder: string,
  rerun: HaltRerun,
  ...verifications: Array<HatchVerificationResult | undefined>
): string | undefined {
  const sentence = rerunSentence(binder, rerun);
  for (const verification of verifications) {
    const step = hostBlockedGate(verification)?.findings[0]?.nextStep;
    if (step) return hostNextStepWithRerun(step, sentence);
  }
  return undefined;
}

/**
 * The next step for a build whose worker returned `blocked` itself, with no check or
 * gate behind it. A check that can pass only after the item lands or deploys is a plan
 * gap, so the step names the replan routes and why a hand landing is not one; it also
 * names them for a worker that reports a conflict between the contract and the check. The
 * runner does not settle here whether any item has landed, so both routes are named.
 */
function workerBlockedNextStep(binder: string, build: HatchBuildItemResult): string | undefined {
  if (build.status !== "blocked" || build.worker?.outcome !== "blocked") return undefined;
  return workerBlockedStep(binder);
}

function workerBlockedStep(binder: string): string {
  return (
    `Fix what stopped the worker, then ask Pi to \`Deliver binder ${binder}.\` again (\`hatch_dispatch\` action \`deliverBinder\`); ` +
    "if the item's check can pass only after the item lands or deploys, replan it with a later drill stage (hatch-plan `plan:prelanding`): " +
    "withdraw the binder if none of its items has landed, otherwise plan a successor binder (docs/how-to/binder-repair.md). " +
    "If the worker reports that the item's contract and its check conflict, a rerun of the same plan cannot pass: plan a successor binder, or withdraw the binder if none of its items has landed. " +
    "Landing the work by hand bypasses the gates and leaves the item with no done ref, so a later run cannot see it."
  );
}

/**
 * The next step for an item whose build worker child failed. A provider error is waited
 * out or routed to another model; a change to what the host owns is undone first; a reply
 * with no usable envelope is rerun, and a second one points at another model.
 */
function workerFailureNextStep(binder: string, failure: ChildFailure, rerun: HaltRerun): string {
  const pin = `pin the build-worker role to another model in ${hatchModelsConfigPath()} as {"roles":{"build-worker":{"model":"<provider>/<model>"}}}`;
  const sentence = rerunSentence(binder, rerun);
  // The change is the worker's, made in the item worktree, and a rerun leaves it there:
  // undo it first, or the item halts again (protected-path) when finalization stages it.
  if (failure.kind === "authority-violation") {
    return `Restore the item worktree's index (\`git reset\`) or remove what the worker wrote under \`.hatch\`, then ${sentence}`;
  }
  if (failure.kind === "provider-quota" || failure.kind === "provider-error") {
    const wait = failure.kind === "provider-quota"
      ? `Wait for the quota on ${failure.model} to reset`
      : `Check the provider's status for ${failure.model} and wait`;
    return `${wait}, or ${pin}. Then ${sentence}`;
  }
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)} If the worker returns no usable result again, ${pin}.`;
}

function floorPlan(worker: HatchWorkerResult): HatchCheckPlanEntry[] {
  return worker.checks.map((check): HatchCheckPlanEntry => ({ ...check, purpose: "floor" }));
}

// What stopped a floor discovery: its worker child failed, or the worker returned
// `blocked` itself. Either way the item halts where it stands (design row 31, table 6.2).
type DiscoveryStop = { failure: ChildFailure } | { blocked: string };
type FloorDiscovery = { ok: true; value: HatchCheckPlanEntry[] } | { ok: false; stop: DiscoveryStop };

function floorFromDiscovery(discovery: ChildOutcome<HatchWorkerResult>): FloorDiscovery {
  if (!discovery.ok) return { ok: false, stop: { failure: discovery.failure } };
  if (discovery.value.outcome === "blocked") return { ok: false, stop: { blocked: discovery.value.summary } };
  return { ok: true, value: floorPlan(discovery.value) };
}

function withNextStep(nextStep: string | undefined): { nextStep?: string } {
  return nextStep ? { nextStep } : {};
}

/** The finding text of a failed merge-time integration, bounded for a prompt. */
function integrationHaltReason(result: HatchIntegrationResult): string {
  return haltReasonWithFindings(result.message, result.checkFailure, [
    result.verification,
    result.safetyVerification,
  ]);
}

const HALT_REASON_LIMIT = 1_500;
// The environment preflight's prompt title keeps this much of the finding.
const PREFLIGHT_TITLE_LIMIT = 700;

function clipText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
const DIAGNOSIS_BUDGET = 700;

/**
 * A halt message, then the failing check's diagnosis and any project remediation, then
 * every gate finding of the given verifications, bounded for a prompt. The diagnosis
 * keeps its own budget and comes before the findings, so findings give way first.
 */
function haltReasonWithFindings(
  message: string,
  checkFailure: CheckConvergenceResult | undefined,
  verifications: (HatchIntegrationResult["verification"] | undefined)[],
): string {
  const halted = checkFailure && checkFailure.status !== "stable" ? checkFailure : undefined;
  const diagnosis = halted?.diagnosis ? formatCheckDiagnosis(halted.diagnosis, DIAGNOSIS_BUDGET) : "";
  // The project's own on_unavailable text, set only on precondition-unmet; the
  // diagnosis's remediation (install guidance) is already inside its block.
  const projectRemediation = halted?.remediation?.trim()
    ? `Project remediation: ${halted.remediation.trim()}`.slice(0, 300)
    : "";
  const findings = verifications
    .flatMap((verification) => Object.values(verification?.gates ?? {}))
    .flatMap(
      (gate) =>
        (gate as { findings?: { severity?: string; code?: string; message?: string }[] } | undefined)
          ?.findings ?? [],
    )
    // The severity leads each finding: advisory and blocking must not read the same at
    // the halt, where the human decides whether to fix, accept, or defer.
    // A finding the message already states (a host verdict's cause leads the message)
    // is not repeated.
    .filter((finding) => !finding.message?.trim() || !message.includes(finding.message.trim()))
    .map((finding) =>
      `[${finding.severity ?? "unknown"}] ${finding.code ?? "finding"}: ${finding.message ?? ""}`.trim(),
    );
  // With a diagnosis present the message gets what the diagnosis and remediation leave,
  // so a long verbatim command in the message cannot push the diagnosis out.
  const room = HALT_REASON_LIMIT - diagnosis.length - projectRemediation.length - 2;
  const text = message.trim();
  const lead = diagnosis && text.length > room ? `${text.slice(0, Math.max(0, room - 3))}...` : text;
  const head = [lead, diagnosis, projectRemediation].filter(Boolean).join("\n");
  const reason = [head, findings.join(" ")].filter(Boolean).join("\n").trim();
  return reason.length > HALT_REASON_LIMIT ? `${reason.slice(0, HALT_REASON_LIMIT - 3)}...` : reason;
}

function supersedesReport(packet: PreflightPacket): HatchSupersedesReport | undefined {
  const report = packet.supersedes;
  if (!report) return undefined;
  return {
    predecessor: report.predecessor,
    predecessor_integration: report.predecessor_integration,
    carried: report.carried,
    dropped: report.dropped,
    findings: report.findings,
    ok: report.ok,
  };
}

function splitNul(output: string): string[] {
  return output.split("\0").filter(Boolean).map((path) => path.replaceAll("\\", "/"));
}

function sameStrings(left: string[], right: string[]): boolean {
  return JSON.stringify([...new Set(left)].sort()) === JSON.stringify([...new Set(right)].sort());
}

function worktreeMap(porcelain: string): Map<string, string> {
  const result = new Map<string, string>();
  let path: string | undefined;
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    if (line.startsWith("branch ") && path) result.set(line.slice("branch ".length), path);
    if (!line) path = undefined;
  }
  return result;
}

/** Every worktree path in the listing, including ones sitting on a detached HEAD. */
function worktreePaths(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

/**
 * How many items of one wave may build at the same time.
 *
 * A collision batch is every dependency-ready item whose `touches` do not overlap, which
 * for a wide or thinly-declared binder can be most of the binder. Starting them all at once
 * is a burst against the model provider and against the machine — the same hazard the
 * project's own fan-out discipline works in waves to avoid — so the batch is still admitted
 * in dependency order but built with a bounded number of workers.
 */
export const MAX_PARALLEL_BUILDS = 4;

/**
 * Run `fn` over `items` with at most `limit` calls in flight, preserving result order.
 *
 * A barrier on the first error: no new item starts, `halt` is aborted so the calls still in
 * flight can stop, and the first error is thrown only once every call has settled. A later
 * error from an aborted call is dropped.
 */
export async function mapWithConcurrencyLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  halt: AbortController = new AbortController(),
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let failure: { error: unknown } | undefined;
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (failure === undefined) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        if (failure === undefined) {
          failure = { error };
          halt.abort(error);
        }
      }
    }
  });
  await Promise.all(workers);
  if (failure !== undefined) throw failure.error;
  return results;
}

/**
 * `ctx` with a signal that also aborts when `extra` does, leaving `ctx.signal` untouched.
 * The run's role-model pin is keyed by the context object, so the copy carries it too.
 */
function withAddedSignal(ctx: ExtensionContext, extra: AbortSignal): ExtensionContext {
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, extra]) : extra;
  const copy = Object.create(Object.getPrototypeOf(ctx), {
    ...Object.getOwnPropertyDescriptors(ctx),
    signal: { get: () => signal, enumerable: true, configurable: true },
  }) as ExtensionContext;
  const plan = roleModelsOf(ctx);
  if (plan) pinRoleModels(copy, plan);
  return copy;
}

export function collisionBatch(items: DeliveryItem[]): DeliveryItem[] {
  const selected: DeliveryItem[] = [];
  const occupied = new Set<string>();
  for (const item of items) {
    const resources = Array.isArray(item.shared_resources)
      ? item.shared_resources.filter((resource): resource is string => typeof resource === "string")
      : [];
    // A serialize item (and a wildcard item) runs alone: when it is not first in
    // this batch it waits for a later wave rather than sharing a batch.
    if (item.serialize === true || item.surfaces.includes("*")) {
      if (selected.length === 0) return [item];
      continue;
    }
    if (
      occupied.has("*") ||
      item.surfaces.some((surface) => occupied.has(surface)) ||
      resources.some((resource) => occupied.has(`\0resource\0${resource}`))
    ) continue;
    selected.push(item);
    item.surfaces.forEach((surface) => occupied.add(surface));
    resources.forEach((resource) => occupied.add(`\0resource\0${resource}`));
  }
  return selected;
}

interface CompanionRunner {
  finishDelivery(
    ctx: ExtensionContext,
    binder: string,
    integrationWorktree: string,
    lease: DispatchLockLease,
    processContext: { manager: HatchProcessManager; owner: { id: string; binder: string; cwd: string } },
    options: { diffBase: string; sme: string[] },
  ): Promise<HatchCompanionResult>;
}

export class HatchDeliveryRunner {
  readonly #locks: DispatchLockManager;
  readonly #processes: HatchProcessManager;
  readonly #builds: HatchBuildItemRunner;
  readonly #integrations: HatchIntegrationRunner;
  readonly #workers: HatchBuildWorkerRunner;
  readonly #waves: HatchWaveRunner;
  readonly #companions: CompanionRunner;
  readonly #probeGates: (ctx: ExtensionContext) => Promise<string | undefined>;
  readonly #haltStore: HaltRecordStore;

  constructor(
    locks: DispatchLockManager,
    processes: HatchProcessManager,
    builds: HatchBuildItemRunner,
    integrations: HatchIntegrationRunner,
    workers: HatchBuildWorkerRunner,
    waves: HatchWaveRunner,
    companions: CompanionRunner,
    probeGates: (ctx: ExtensionContext) => Promise<string | undefined> = async () => undefined,
    haltStore: HaltRecordStore = noHaltRecordStore,
  ) {
    this.#haltStore = haltStore;
    this.#probeGates = probeGates;
    this.#locks = locks;
    this.#processes = processes;
    this.#builds = builds;
    this.#integrations = timedMethods(integrations, "merge", ["integrate", "recoverAccepted"]);
    this.#workers = workers;
    this.#waves = timedMethods(waves, "postWave", ["finish"]);
    this.#companions = companions;
  }

  async #recoverableCompanionCommit(
    worktree: string,
    binder: string,
    commit: string,
    parent: string,
    subject: string,
    processContext: ProcessContext,
  ): Promise<boolean> {
    const changed = splitNul(await git(worktree, [
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      "-z",
      parent,
      commit,
    ]));
    if (subject === `docs: gardner ${binder}`) {
      return validateRecoveredCompanionCommit({
        worktree,
        binder,
        writer: "doc-gardner",
        parent,
        commit,
        processContext,
      });
    }
    if (subject.startsWith("kaizen: ")) {
      return validateRecoveredCompanionCommit({
        worktree,
        binder,
        writer: "kaizen",
        parent,
        commit,
        processContext,
      });
    }
    const retired = subject.match(
      new RegExp(`^chore\\(hatch\\): archive binder ([a-z0-9][a-z0-9-]*) — superseded by ${binder}$`),
    )?.[1];
    if (!retired && subject !== `chore(hatch): archive binder ${binder} — delivered`) return false;
    const live = `.hatch/binders/${retired ?? binder}.json`;
    const archived = `.hatch/binders/archive/${retired ?? binder}.json`;
    if (!sameStrings(changed, [live, archived])) return false;
    const [oldBlob, newBlob] = await Promise.all([
      git(worktree, ["rev-parse", `${parent}:${live}`]),
      git(worktree, ["rev-parse", `${commit}:${archived}`]),
    ]);
    return oldBlob === newBlob;
  }

  /**
   * Run deliver_preflight.py, the script the other runtimes deliver from, rather than
   * re-deriving its successor rules here. A spawn failure, a nonzero exit, or output that
   * is not a packet is a stop: a delivery that cannot prove inheritance must not guess.
   */
  async #preflight(repoRoot: string, binderPath: string): Promise<PreflightPacket> {
    const environment = { ...process.env };
    delete environment.PYTHONHOME;
    delete environment.PYTHONPATH;
    environment.PYTHONNOUSERSITE = "1";
    environment.PYTHONSAFEPATH = "1";
    let stdout: string;
    try {
      ({ stdout } = await exec(
        "uv",
        ["run", "--script", resolveHatchScript("deliverPreflight"), "--binder", binderPath, "--repo", repoRoot],
        { cwd: repoRoot, encoding: "utf8", env: environment, maxBuffer: MAX_OUTPUT, timeout: 600_000 },
      ));
    } catch (error) {
      const failure = error as { stderr?: string; stdout?: string; message?: string };
      throw new Error(
        `Hatch successor preflight failed to run: ${(failure.stderr || failure.stdout || failure.message || "").trim()}`,
      );
    }
    try {
      const packet = JSON.parse(stdout) as unknown;
      if (!packet || typeof packet !== "object" || Array.isArray(packet)) throw new Error("not an object");
      return packet as PreflightPacket;
    } catch {
      throw new Error("Hatch successor preflight did not print a JSON packet");
    }
  }

  /**
   * check_plan_inputs.py on the committed binder at `base`, spawned as #preflight is. A run
   * that fails or prints no report throws: its `halt` cannot be read, so none is assumed.
   */
  async #inputCheck(repoRoot: string, binder: string, base: string): Promise<{ halt?: unknown; findings: InputFinding[] }> {
    const environment: NodeJS.ProcessEnv = { ...process.env, PYTHONNOUSERSITE: "1", PYTHONSAFEPATH: "1" };
    delete environment.PYTHONHOME;
    delete environment.PYTHONPATH;
    const script = resolveHatchScript("checkPlanInputs");
    const args = ["--slug", binder, "--base", base, "--repo", repoRoot, "--shell", "login", "--environment-config", "--format", "json"];
    let stdout: string;
    try {
      ({ stdout } = await exec("uv", ["run", "--script", script, ...args], {
        cwd: repoRoot, encoding: "utf8", env: environment, maxBuffer: MAX_OUTPUT, timeout: 600_000,
      }));
    } catch (error) {
      const failure = error as { stderr?: string; stdout?: string; message?: string };
      throw new Error(`Hatch input check failed to run: ${(failure.stderr || failure.stdout || failure.message || "").trim()}`);
    }
    try {
      const report = JSON.parse(stdout) as { halt?: unknown; findings?: unknown };
      if (!Array.isArray(report?.findings)) throw new Error("no findings");
      return report as { halt?: unknown; findings: InputFinding[] };
    } catch {
      throw new Error("Hatch input check did not print a JSON report");
    }
  }

  /**
   * The committed binder a run is about to deliver, read before any worktree exists: from
   * the integration branch when it exists, else from the checkout's HEAD, which is where a
   * first run branches from. A binder that is missing or unreadable here is left for the
   * existing integration-worktree read to report.
   */
  async #plannedBinder(repoRoot: string, binder: string, integrationExists: boolean): Promise<DeliveryDocument | undefined> {
    const source = integrationExists ? `refs/heads/hatch/${binder}/integration` : "HEAD";
    for (const path of [`.hatch/binders/${binder}.json`, `.hatch/binders/archive/${binder}.json`]) {
      const raw = await git(repoRoot, ["show", `${source}:${path}`]).catch(() => undefined);
      if (raw !== undefined) return parseBinder(raw, binder);
    }
    return undefined;
  }

  /**
   * A successor's first run: start the integration branch at the predecessor's tip, then
   * merge the default branch in with --no-ff so the successor binder's own commit is
   * present, exactly as the deliver skill does. The merge is validated through the
   * repository's merge hooks and the branch ref is created once, at the finished commit.
   */
  async #createSuccessorBranch(
    ctx: ExtensionContext,
    repoRoot: string,
    binder: string,
    predecessor: string,
    packet: PreflightPacket,
    processContext: ProcessContext,
  ): Promise<NamedStop | undefined> {
    const predecessorTip = packet.integration_base?.sha;
    const defaultBranch = packet.default_branch;
    if (packet.integration_base?.ref !== `hatch/${predecessor}/integration` || !predecessorTip || !defaultBranch) {
      return { stop: "successor-no-predecessor-tip" };
    }
    const defaultTip = await git(repoRoot, ["rev-parse", `refs/heads/${defaultBranch}^{commit}`]);
    // The successor binder reaches its integration branch only through the merge of the
    // default branch, as the deliver skill's first-run step says. A binder committed
    // anywhere else would leave a branch with no binder, which no later run can read.
    const binderPath = `.hatch/binders/${binder}.json`;
    const [committed, onDefault] = await Promise.all([
      git(repoRoot, ["rev-parse", `HEAD:${binderPath}`]).catch(() => undefined),
      git(repoRoot, ["rev-parse", `${defaultTip}:${binderPath}`]).catch(() => undefined),
    ]);
    if (!committed || committed !== onDefault) {
      return { stop: "successor-binder-not-on-default", predecessor, defaultBranch };
    }
    let start = predecessorTip;
    const upToDate = await git(repoRoot, ["merge-base", "--is-ancestor", defaultTip, predecessorTip])
      .then(() => true, () => false);
    if (!upToDate) {
      let tree: string;
      try {
        tree = (await git(repoRoot, ["merge-tree", "--write-tree", predecessorTip, defaultTip])).split("\n", 1)[0];
      } catch {
        return { stop: "successor-merge-conflicts", predecessor, defaultBranch };
      }
      const message = `Merge branch '${defaultBranch}' into hatch/${binder}/integration`;
      const hooks = await validateMergeHooks({
        worktree: repoRoot,
        integrationTip: predecessorTip,
        itemTip: defaultTip,
        candidateTree: tree,
        message,
        signal: ctx.signal,
        onProcessStart: (pid) => processContext.manager.registerProcess(pid, {
          cwd: repoRoot,
          parentId: processContext.owner.id,
          label: "successor default-branch merge hooks",
        }),
        onProcessExit: (pid) => processContext.manager.forgetProcess(pid),
      });
      if (hooks.status !== "passed") {
        return { stop: "successor-merge-hooks-failed", defaultBranch };
      }
      start = await git(repoRoot, [
        "commit-tree",
        tree,
        "-p",
        predecessorTip,
        "-p",
        defaultTip,
        "-m",
        hooks.message ?? message,
      ]);
    }
    if (await git(repoRoot, ["rev-parse", `${start}:${binderPath}`]).catch(() => undefined) !== committed) {
      return { stop: "successor-merge-lacks-binder", defaultBranch };
    }
    const format = await git(repoRoot, ["rev-parse", "--show-object-format"]);
    await git(repoRoot, [
      "update-ref",
      `refs/heads/hatch/${binder}/integration`,
      start,
      "0".repeat(format === "sha256" ? 64 : 40),
    ]);
    return undefined;
  }

  /**
   * Retire the predecessor exactly once with the sanctioned archive move, committed on the
   * successor's integration branch. Idempotent: a branch that already carries the archive
   * path and not the live one is reported, never moved again.
   */
  async #retirePredecessor(
    ctx: ExtensionContext,
    binder: string,
    predecessor: string,
    integrationWorktree: string,
    processContext: ProcessContext,
  ): Promise<{ status: "already-archived" | "committed"; commit: string }> {
    const integrationRef = `refs/heads/hatch/${binder}/integration`;
    const base = await git(integrationWorktree, ["rev-parse", `${integrationRef}^{commit}`]);
    const live = `.hatch/binders/${predecessor}.json`;
    const archived = `.hatch/binders/archive/${predecessor}.json`;
    const present = (path: string) =>
      git(integrationWorktree, ["cat-file", "-e", `${base}:${path}`]).then(() => true, () => false);
    const [liveAt, archivedAt] = await Promise.all([present(live), present(archived)]);
    if (!liveAt) {
      if (!archivedAt) throw new Error(`Hatch predecessor binder '${predecessor}' is missing from live and archive paths`);
      const commit = await git(integrationWorktree, [
        "log", "-1", "--format=%H", "--diff-filter=A", integrationRef, "--", archived,
      ]);
      return { status: "already-archived", commit: commit || base };
    }
    if (archivedAt) throw new Error(`Hatch predecessor binder '${predecessor}' is at both live and archive paths`);
    const root = await mkdtemp(join(tmpdir(), "hatch-retire-"));
    const worktree = join(root, "worktree");
    let registered = false;
    try {
      await git(integrationWorktree, ["worktree", "add", "--detach", worktree, base]);
      registered = true;
      await mkdir(join(worktree, ".hatch", "binders", "archive"), { recursive: true });
      await git(worktree, ["mv", live, archived]);
      const tree = await git(worktree, ["write-tree"]);
      const message = `chore(hatch): archive binder ${predecessor} — superseded by ${binder}`;
      const hooks = await validateCandidateHooks({
        worktree,
        parent: base,
        candidateTree: tree,
        message,
        signal: ctx.signal,
        onProcessStart: (pid) => processContext.manager.registerProcess(pid, {
          cwd: worktree,
          parentId: processContext.owner.id,
          label: "predecessor archive hooks",
        }),
        onProcessExit: (pid) => processContext.manager.forgetProcess(pid),
      });
      if (hooks.status !== "passed" || hooks.hookTree !== tree) {
        throw new Error("Hatch predecessor archive hooks failed or changed the exact move tree");
      }
      const refined = hooks.message ?? message;
      if (refined.split("\n", 1)[0] !== message) throw new Error("Hatch predecessor archive hook changed the required subject");
      const commit = await git(worktree, ["commit-tree", tree, "-p", base, "-m", refined]);
      const changed = splitNul(await git(worktree, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", base, commit]));
      const [oldBlob, newBlob] = await Promise.all([
        git(worktree, ["rev-parse", `${base}:${live}`]),
        git(worktree, ["rev-parse", `${commit}:${archived}`]),
      ]);
      if (!sameStrings(changed, [live, archived]) || oldBlob !== newBlob) {
        throw new Error("Hatch predecessor archive is not an exact move");
      }
      await git(integrationWorktree, ["update-ref", integrationRef, commit, base]);
      await git(integrationWorktree, ["read-tree", "--reset", "-u", commit]);
      return { status: "committed", commit };
    } finally {
      if (registered) await git(integrationWorktree, ["worktree", "remove", "--force", worktree]).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  }

  async #ensureIntegrationWorktree(
    repoRoot: string,
    binder: string,
    processContext: ProcessContext,
  ): Promise<string> {
    const branchRef = `refs/heads/hatch/${binder}/integration`;
    const root = join(dirname(repoRoot), `${basename(repoRoot)}-worktrees`);
    const expected = resolve(root, `hatch-${binder}-integration`);
    await mkdir(root, { recursive: true });
    const registered = worktreeMap(await git(repoRoot, ["worktree", "list", "--porcelain"])).get(branchRef);
    if (registered && resolve(registered) !== expected) {
      throw new Error(`Hatch integration branch is checked out in a foreign worktree: ${registered}`);
    }
    if (!registered) {
      if (await exists(expected)) throw new Error(`Hatch refuses to clobber integration path: ${expected}`);
      const branchExists = await git(repoRoot, ["show-ref", "--verify", "--quiet", branchRef])
        .then(() => true)
        .catch(() => false);
      await git(
        repoRoot,
        branchExists
          ? ["worktree", "add", expected, `hatch/${binder}/integration`]
          : ["worktree", "add", "-b", `hatch/${binder}/integration`, expected, "HEAD"],
      );
    }
    const [branch, unstaged, untracked, indexTree, headTree] = await Promise.all([
      git(expected, ["branch", "--show-current"]),
      git(expected, ["diff", "--quiet", "--no-ext-diff", "--"]).then(() => true).catch(() => false),
      git(expected, ["ls-files", "--others", "--exclude-standard", "-z"]),
      git(expected, ["write-tree"]),
      git(expected, ["rev-parse", "HEAD^{tree}"]),
    ]);
    if (branch !== `hatch/${binder}/integration` || !unstaged || untracked) {
      throw new Error(
        `Hatch refuses to alter a dirty or foreign integration worktree (branch=${branch}, unstagedClean=${unstaged}, untracked=${Boolean(untracked)})`,
      );
    }
    if (indexTree !== headTree) {
      const parents = (await git(expected, ["rev-list", "--parents", "-n", "1", "HEAD"]))
        .split(/\s+/).slice(1);
      const subject = await git(expected, ["show", "-s", "--format=%s", "HEAD"]);
      const baseTags = (await git(expected, [
        "for-each-ref",
        "--format=%(objectname)",
        `refs/tags/hatch/${binder}/wave-*-base`,
      ])).split("\n").filter(Boolean);
      const recoverableTrees = new Set<string>();
      if (parents[0]) recoverableTrees.add(await git(expected, ["rev-parse", `${parents[0]}^{tree}`]));
      for (const tag of baseTags) {
        recoverableTrees.add(await git(expected, ["rev-parse", `${tag}^{tree}`]));
      }
      const recoverableMerge =
        parents.length === 2 &&
        recoverableTrees.has(indexTree) &&
        isItemMergeSubject(subject);
      const recoverableCompanion =
        parents.length === 1 &&
        indexTree === await git(expected, ["rev-parse", `${parents[0]}^{tree}`]) &&
        await this.#recoverableCompanionCommit(
          expected,
          binder,
          "HEAD",
          parents[0],
          subject,
          processContext,
        );
      if (!recoverableMerge && !recoverableCompanion) {
        throw new Error("Hatch integration index differs from HEAD outside a recoverable ref-first transaction");
      }
      await git(expected, ["read-tree", "--reset", "-u", "HEAD"]);
    }
    return expected;
  }

  /**
   * The environment preflight over committed bytes: every item not yet done, its oracle
   * resolved against `source`'s tree and `.hatch/environment.json`. A lockfile counts by
   * existence (`git cat-file -e`), so its size never matters; a file whose content cannot
   * be read counts as absent, since the rule only decides whether to ask. A malformed
   * environment file throws, failing closed before any build.
   */
  async #environmentPreflight(
    repoRoot: string,
    binder: string,
    items: DeliveryItem[],
    source: string,
  ): Promise<HatchEnvironmentFinding | undefined> {
    const pending: DeliveryItem[] = [];
    for (const item of items) {
      if ((await deriveItemGitState(repoRoot, binder, item.id)).state !== "done") pending.push(item);
    }
    if (pending.length === 0) return undefined;
    const config = await readEnvironmentConfig(repoRoot, source);
    const fileExists = async (path: string): Promise<boolean> => {
      try {
        await exec("git", ["-C", repoRoot, "cat-file", "-e", `${source}:${path}`]);
        return true;
      } catch {
        return false;
      }
    };
    return environmentPreflight(
      pending,
      config,
      async (path) => {
        if (!await fileExists(path)) return undefined;
        try {
          const { stdout } = await exec("git", ["-C", repoRoot, "show", `${source}:${path}`], {
            encoding: "utf8",
            maxBuffer: MAX_OUTPUT,
          });
          return stdout;
        } catch {
          return undefined;
        }
      },
      fileExists,
    );
  }

  /**
   * Every worktree this binder owns, found by branch ref *or* by the path the runner gives it.
   * Matching on the ref alone misses a worktree left detached by an interrupted operation —
   * which is precisely the one that would later trip `#ensureIntegrationWorktree`.
   */
  async #ownedWorktrees(
    repoRoot: string,
    binder: string,
  ): Promise<{ path: string; dirty: boolean; detachedHead?: string }[]> {
    const worktreesRoot = resolve(dirname(repoRoot), `${basename(repoRoot)}-worktrees`);
    const ownedByPath = (candidate: string): boolean => {
      const path = resolve(candidate);
      return (
        path === join(worktreesRoot, `hatch-${binder}-integration`) ||
        path.startsWith(join(worktreesRoot, `hatch-${binder}-item-`))
      );
    };
    const ownedByRef = (ref: string): boolean =>
      ref === `refs/heads/hatch/${binder}/integration` ||
      ref.startsWith(`refs/heads/hatch/${binder}/item-`);
    const porcelain = await git(repoRoot, ["worktree", "list", "--porcelain"]);
    const paths = new Set<string>([
      ...worktreePaths(porcelain).filter(ownedByPath),
      ...[...worktreeMap(porcelain).entries()]
        .filter(([ref]) => ownedByRef(ref))
        .map(([, path]) => path),
    ]);
    const detached = detachedHeads(porcelain);
    const found: { path: string; dirty: boolean; detachedHead?: string }[] = [];
    for (const path of paths) {
      const head = detached.get(path);
      found.push({ path, dirty: await this.#dirty(path), ...(head ? { detachedHead: head } : {}) });
    }
    return found;
  }

  async #dirty(path: string): Promise<boolean> {
    if (!await exists(path)) return false;
    try {
      return (await git(path, ["status", "--porcelain"])).trim() !== "";
    } catch {
      // Unreadable is not the same as clean: never force-remove a worktree we could not read.
      return true;
    }
  }

  /**
   * Every `refs/heads/hatch/<binder>/*` branch, the integration branch included, and every
   * owned worktree's detached HEAD, that holds commits no ref surviving Clear reaches.
   * Surviving means a branch, tag, or remote-tracking ref outside this binder's namespace. Each
   * `--exclude` applies only to the next `--branches`/`--tags`/`--remotes`, and is matched
   * without the `refs/heads/` or `refs/tags/` prefix, so it is given twice; `refs/hatch/<binder>/`
   * state refs are never branches or tags, so they never count as surviving. A detached HEAD
   * also counts the binder's branch tips as surviving, because each of those is backed up
   * itself when it needs to be. The count and a bounded sample are read separately, so a long
   * branch cannot overflow the output buffer. Throws, with git's stderr, when git cannot answer.
   */
  async #unlandedBranches(repoRoot: string, binder: string, stamp: string): Promise<UnlandedBranch[]> {
    const prefix = `refs/heads/hatch/${binder}/`;
    const exclude = `--exclude=hatch/${binder}/*`;
    const surviving = ["--not", exclude, "--branches", exclude, "--tags", "--remotes"];
    const unlanded = async (tip: string, extra: string[] = []): Promise<{ count: number; sample: string[] }> => {
      const count = Number(await git(repoRoot, ["rev-list", "--count", tip, ...surviving, ...extra]));
      if (!Number.isInteger(count)) throw new Error(`git rev-list --count gave no count for ${tip}`);
      const sample = count === 0
        ? []
        : (await git(repoRoot, ["rev-list", `--max-count=${UNLANDED_SAMPLE}`, tip, ...surviving, ...extra]))
          .split("\n")
          .map((sha) => sha.trim())
          .filter(Boolean);
      return { count, sample };
    };
    const lines = (await git(repoRoot, ["for-each-ref", "--format=%(refname) %(objectname)", prefix]))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const found: UnlandedBranch[] = [];
    const branchTips = new Set<string>();
    for (const line of lines) {
      const [ref, tip] = line.split(" ");
      branchTips.add(tip);
      const { count, sample } = await unlanded(tip);
      if (count === 0) continue;
      const rest = ref.slice(prefix.length);
      found.push({
        label: rest,
        restoreName: ref.slice("refs/heads/".length),
        tip,
        count,
        sample,
        backupRef: `refs/hatch-backup/${binder}/${stamp}/${rest}`,
      });
    }
    for (const worktree of await this.#ownedWorktrees(repoRoot, binder)) {
      const head = worktree.detachedHead;
      if (!head || branchTips.has(head)) continue;
      const { count, sample } = await unlanded(head, [...branchTips]);
      if (count === 0) continue;
      const dir = basename(worktree.path);
      found.push({
        label: `the detached HEAD in ${dir}`,
        restoreName: dir,
        tip: head,
        count,
        sample,
        backupRef: `refs/hatch-backup/${binder}/${stamp}/detached-${dir}`,
      });
    }
    return found;
  }

  async #tryClear(cwd: string, args: string[]): Promise<boolean> {
    try {
      await git(cwd, args);
      return true;
    } catch {
      // A ref or a worktree that is already gone is not a failure to clear; the re-read after
      // the sweep is what decides whether clearing actually worked.
      return false;
    }
  }

  /**
   * Doctrine: leftovers from an earlier run are never resumed or cleared silently — the human
   * chooses. Clearing removes the wave tags, the item state refs, the item branches, and the
   * integration branch with its worktrees, so the run below starts from wave 1 with nothing
   * remembered.
   *
   * `discardDirty` is the human's informed consent. With it false, a worktree holding uncommitted
   * work stops the clear instead of losing that work; the caller discloses the dirty worktrees in
   * the prompt, so this is the safety net for one that turns dirty between the prompt and the
   * sweep. It used to run `worktree remove --force` unconditionally, which deleted uncommitted
   * work without saying so, destroyed it before the survivor check could fail, and left a
   * detached worktree invisible to that check entirely.
   *
   * Committed work gets the same care. A hatch branch whose commits no surviving ref reaches is
   * kept under `refs/hatch-backup/<binder>/<stamp>/`, outside every pattern Clear deletes, before
   * anything is removed. The check runs again here rather than trusting the prompt's answer, and
   * a backup that cannot be written stops the clear with nothing removed.
   */
  async #clearDelivery(
    repoRoot: string,
    binder: string,
    discardDirty: boolean,
    stamp: string,
    onKept: (kept: UnlandedBranch[]) => void,
  ): Promise<{ removed: string[]; kept: UnlandedBranch[] }> {
    if (!discardDirty) {
      for (const worktree of await this.#ownedWorktrees(repoRoot, binder)) {
        if (worktree.dirty) {
          throw new Error(
            `Hatch refuses to clear ${worktree.path}: it holds uncommitted work. Commit, stash, or remove it, then clear again.`,
          );
        }
      }
    }
    let kept: UnlandedBranch[];
    try {
      kept = await this.#unlandedBranches(repoRoot, binder, stamp);
    } catch (error) {
      throw new Error(
        `Hatch refuses to clear binder '${binder}': it could not check its branches for unlanded commits (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
    for (const branch of kept) {
      try {
        // The empty old value makes this create-only, so an existing backup is never overwritten.
        await git(repoRoot, ["update-ref", branch.backupRef, branch.tip, ""]);
      } catch (error) {
        throw new Error(
          `Hatch refuses to clear binder '${binder}': it could not keep a backup of ${branch.restoreName} at ${branch.backupRef} (${error instanceof Error ? error.message : String(error)}). Nothing was removed.`,
        );
      }
    }
    // Every backup exists before anything is deleted; the caller reports them from here on,
    // so a sweep or a later step that throws cannot lose the restore commands.
    if (kept.length > 0) onKept(kept);
    const removed: string[] = [];
    // A branch cannot be deleted while a worktree still has it checked out.
    for (const worktree of await this.#ownedWorktrees(repoRoot, binder)) {
      const force = worktree.dirty ? ["--force"] : [];
      if (await this.#tryClear(repoRoot, ["worktree", "remove", ...force, worktree.path])) {
        removed.push(worktree.path);
      }
    }
    await this.#tryClear(repoRoot, ["worktree", "prune"]);
    const patterns = [
      `refs/tags/hatch/${binder}/`,
      `refs/hatch/${binder}/`,
      `refs/heads/hatch/${binder}/`,
    ];
    const refs = (await git(repoRoot, ["for-each-ref", "--format=%(refname)", ...patterns]))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    for (const ref of refs) {
      if (await this.#tryClear(repoRoot, ["update-ref", "-d", ref])) removed.push(ref);
    }
    // Start over restarts the gate-attempt counts too.
    await clearBinderAttempts(repoRoot, binder);
    // Verify both halves. A sweep that leaves a worktree behind still deletes the branch ref,
    // reports success, and then wedges the next run on `Hatch refuses to clobber integration path`.
    const refSurvivors = (await git(repoRoot, ["for-each-ref", "--format=%(refname)", ...patterns]))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const worktreeSurvivors = (await this.#ownedWorktrees(repoRoot, binder)).map((worktree) => worktree.path);
    if (refSurvivors.length > 0 || worktreeSurvivors.length > 0) {
      throw new Error(
        `Hatch could not clear the earlier run's state: ${[...refSurvivors, ...worktreeSurvivors].join(", ")}`,
      );
    }
    return { removed, kept };
  }

  /**
   * The gate-attempt ledger's key for an item: the digest of the raw binder item at the
   * integration tip, read exactly as the build runner reads it, so build-time and
   * merge-time verdicts share one count. An archived binder is read from the archive.
   */
  async #specDigest(repoRoot: string, binder: string, item: string): Promise<string> {
    const integrationRef = `refs/heads/hatch/${binder}/integration`;
    const raw = await readGit(repoRoot, ["show", `${integrationRef}:.hatch/binders/${binder}.json`])
      .catch(() => readGit(repoRoot, ["show", `${integrationRef}:.hatch/binders/archive/${binder}.json`]));
    const document = JSON.parse(raw) as { work_items?: unknown };
    const matches = Array.isArray(document.work_items)
      ? document.work_items.filter((entry) =>
          Boolean(entry) && typeof entry === "object" && (entry as { id?: unknown }).id === item,
        )
      : [];
    if (matches.length !== 1) throw new Error(`Hatch binder '${binder}' must contain item '${item}' exactly once`);
    return itemSpecDigest(matches[0]);
  }

  /** The item's current-spec ledger, or why it could not be read, so a prompt can say so. */
  async #itemAttempts(repoRoot: string, binder: string, item: string): Promise<ItemAttemptsRead> {
    try {
      return await readAttempts(repoRoot, binder, item, await this.#specDigest(repoRoot, binder, item));
    } catch (error) {
      return { error: (error as Error).message };
    }
  }

  /**
   * Record the gate verdicts a merge-time or accept-time integration returned, at the
   * merge tree it judged. It never throws: it runs after integrate(), which may already
   * have landed the item. A ledger that cannot be read or appended is returned as an
   * error and nothing is appended, so a retry takes the cap path naming it; the error is
   * also reported as a `gate-ledger-unrecorded` event, so a pass that lands still says so.
   */
  async #recordReview(
    repoRoot: string,
    binder: string,
    result: HatchIntegrationResult,
    phase: HatchGatePhase,
    report: { emit: HatchRunProgress; wave?: number },
  ): Promise<{ rows: HatchGateAttemptRecord[]; error?: string }> {
    const unrecorded = (error: string, file?: string): { rows: HatchGateAttemptRecord[]; error: string } => {
      report.emit({
        kind: "gate-ledger-unrecorded",
        ...(report.wave !== undefined ? { wave: report.wave } : {}),
        item: result.item,
        ...(file ? { file } : {}),
        error,
      });
      return { rows: [], error };
    };
    if (!result.verification || !result.targetTree) return { rows: [] };
    try {
      const specDigest = await this.#specDigest(repoRoot, binder, result.item);
      const attempts = await readAttempts(repoRoot, binder, result.item, specDigest);
      const broken = attempts.acceptance.error ? attempts.acceptance : attempts.safety.error ? attempts.safety : undefined;
      if (broken?.error) return unrecorded(broken.error, broken.file);
      const rows: HatchGateAttemptRecord[] = [];
      // An accept after an acceptance concern re-runs the safety gate alone; that
      // verdict is recorded beside the full review's, under the same phase.
      for (const verification of [result.verification, result.safetyVerification]) {
        if (!verification) continue;
        rows.push(...await recordVerification(repoRoot, {
          binder,
          item: result.item,
          specDigest,
          phase,
          itemTip: result.itemTip,
          reviewedTree: result.targetTree,
          integrationTip: result.base,
          verification,
        }));
      }
      const review = gateReviewedEvent(rows, report.wave);
      if (review) report.emit(review);
      return { rows };
    } catch (error) {
      return unrecorded((error as Error).message);
    }
  }

  /**
   * The gate a merge-time review kicks back on, after recording its verdicts. Only a
   * gate's concern qualifies; a failed check and a blocked review keep today's halt. When
   * the ledger cannot be trusted the concern is read from the verdicts and carries the
   * ledger error, so the kickback takes its cap path instead of a worker run.
   */
  async #mergeConcern(
    repoRoot: string,
    binder: string,
    result: HatchIntegrationResult,
    report: { emit: HatchRunProgress; wave?: number },
  ): Promise<{ role: HatchGateRole; ledgerError?: string } | undefined> {
    const { rows, error } = await this.#recordReview(repoRoot, binder, result, "merge", report);
    if (result.status !== "retry" || result.checkFailure) return undefined;
    const role = error ? verificationConcern(result.verification) : countedConcern(rows);
    if (!role) return undefined;
    return error ? { role, ledgerError: error } : { role };
  }

  /**
   * The doctrine's kickback loop at the point where Pi runs the merge-time gate. While the
   * faulted gate's shared budget remains, the reviewed built ref is dropped, the item's
   * own worker edits its earlier attempt with the current findings seeded as feedback,
   * the unchanged build-time finalization re-gates it, and the new tip integrates again.
   * Runs after the wave's merge pass, one item at a time, on the same lease and with no
   * wave-host ledger, as the serial recovery does. Only integrate() moves the tip, and it
   * is never given an acceptance, so nothing here can waive a finding.
   */
  async #kickBack(input: {
    ctx: ExtensionContext;
    repoRoot: string;
    binder: string;
    item: DeliveryItem;
    lease: DispatchLockLease;
    owner: BinderLifecycleOwner;
    integrationWorktree: string;
    wave: number;
    first: HatchIntegrationResult;
    role: HatchGateRole;
    ledgerError?: string;
    checks: HatchCheckPlanEntry[];
    emit: HatchRunProgress;
    haltLines: KickbackHaltLines;
  }): Promise<KickbackOutcome> {
    const { ctx, repoRoot, binder, item, lease, owner, integrationWorktree } = input;
    const root = `refs/hatch/${binder}/item-${item.id}`;
    let current = input.first;
    let role = input.role;
    let ledgerError = input.ledgerError;
    let checks = input.checks;
    for (let round = 1; ; round += 1) {
      // Acceptance and safety review in parallel, so one review can raise a concern in
      // both. Each such gate is held to its own cap, and its findings all go back in one round.
      const roles = [role, ...(["acceptance-gate", "visual-gate", "safety-gate"] as const).filter((each) => {
        const gate = current.verification?.gates[GATE_KEYS[each]];
        return each !== role && gate !== undefined && effectiveGateVerdict(each, gate.verdict, gate.findings) === "concerns";
      })];
      let state: GateAttemptState | undefined;
      if (!ledgerError) {
        try {
          const attempts = await readAttempts(repoRoot, binder, item.id, await this.#specDigest(repoRoot, binder, item.id));
          ledgerError = attempts.acceptance.error ?? attempts.safety.error;
          // The first gate whose cap is spent halts the item and is the gate it names.
          role = roles.find((each) => attempts[gateFileFor(each)].exhausted) ?? role;
          state = attempts[gateFileFor(role)];
        } catch (error) {
          ledgerError = (error as Error).message;
        }
      }
      if (ledgerError || !state || state.exhausted) {
        // The cap is spent, or the count cannot be trusted: the halt shape as today.
        const ledger = ledgerError
          ? `\nNo automatic retry: the gate-attempt ledger cannot be trusted (${ledgerError}).`
          : "";
        const fail = {
          integration: current,
          reason: `${integrationHaltReason(current)}${ledger}`,
          gate: {
            role,
            phase: "merge" as const,
            verification: current.verification,
            ...(current.targetTree ? { merge: { integrationTip: current.base, mergeTree: current.targetTree } } : {}),
          },
        };
        const kept = await input.haltLines(fail);
        await this.#markIntegrationFailed(repoRoot, binder, item.id, current.itemTip, kept.lines);
        return { status: "failed", ...fail, ...unrecorded(kept) };
      }
      if (round > MAX_KICKBACK_ROUNDS) {
        throw new Error("Hatch kickback accounting reached an impossible state");
      }
      const verification = current.verification;
      if (!verification || !current.targetTree) {
        throw new Error("Hatch kickback accounting reached an impossible state");
      }
      const brief = await findingsBrief(
        repoRoot,
        {
          kind: "merge-gate-kickback",
          gate: role,
          ...(roles.length > 1 ? { gates: roles } : {}),
          attempt: state.counted,
          cap: state.cap,
        },
        current.itemTip,
        {
          findings: roles.flatMap((each) => verification.gates[GATE_KEYS[each]]?.findings ?? []),
          evidenceHash: verification.evidenceHash,
          citationDefects: verification.citationDefects,
          merge: { integrationTip: current.base, mergeTree: current.targetTree },
        },
      );
      // finalizeCandidate creates built against the null id, and a built item is
      // recovered without a worker, so the reviewed checkpoint goes first.
      await updateRefsTransaction(repoRoot, [`delete ${root}/built ${current.itemTip}`]);
      input.emit({
        kind: "item-kicked-back",
        wave: input.wave,
        item: item.id,
        gate: role,
        attempt: state.counted,
        cap: state.cap,
      });
      const build = await this.#builds.runWithLease(
        ctx,
        binder,
        item.id,
        lease,
        owner,
        [item.id],
        undefined,
        { seedFeedback: [brief] },
      );
      if (build.status === "no-change") {
        const fail = {
          integration: current,
          reason: noChangeHaltReason(item.id, "merge", role, current.itemTip, build.worker?.summary ?? build.message, "kickback"),
          build,
        };
        const kept = await input.haltLines(fail);
        await this.#failUnchanged(repoRoot, binder, item.id, current.itemTip, build, "merge", role, "kickback", kept.lines);
        return { status: "failed", ...fail, ...unrecorded(kept) };
      }
      if (build.status === "failed") {
        // The build-time loop spent the shared cap, or its retry worker changed nothing;
        // either way the finalizer wrote failed.
        const { reason, gate } = failedBuildHalt(build);
        return {
          status: "failed",
          integration: current,
          reason,
          checkFailure: build.finalization?.checkFailure,
          ...(gate ? { gate } : {}),
          build,
        };
      }
      if (build.status !== "built") {
        return {
          status: "deferred",
          integration: current,
          buildStatus: build.status,
          reason: buildHaltReason(build),
          checkFailure: build.finalization?.checkFailure,
          verification: build.finalization?.verification,
          ...withNextStep(workerBlockedNextStep(binder, build)),
          build,
        };
      }
      const proposed = build.worker?.checks.map((check): HatchCheckPlanEntry => ({ ...check, purpose: "floor" })) ?? [];
      if (proposed.length > 0) checks = proposed;
      const next = await this.#integrations.integrate(
        ctx,
        binder,
        item.id,
        integrationWorktree,
        lease,
        checks,
        { manager: this.#processes, owner },
      );
      const concern = await this.#mergeConcern(repoRoot, binder, next, { emit: input.emit, wave: input.wave });
      current = next;
      if (next.status === "integrated") return { status: "integrated", integration: next, checks };
      if (!concern) {
        const fail = { integration: next, reason: integrationHaltReason(next), checkFailure: next.checkFailure };
        const kept = await input.haltLines(fail);
        await this.#markIntegrationFailed(repoRoot, binder, item.id, next.itemTip, kept.lines);
        return { status: "failed", ...fail, ...unrecorded(kept) };
      }
      role = concern.role;
      ledgerError = concern.ledgerError;
    }
  }

  /**
   * A seeded worker run that changed nothing: the verdict on these bytes stands, so the
   * item halts rather than having them re-reviewed. Its built or failed ref is already
   * gone, so failed is created at the same tip. Returns the halt reason.
   */
  async #failUnchanged(
    repoRoot: string,
    binder: string,
    item: string,
    reviewedTip: string,
    build: HatchBuildItemResult,
    phase: HatchGatePhase,
    role: HatchGateRole,
    what: "kickback" | "send-back" = "kickback",
    haltLines: readonly string[] = [],
  ): Promise<string> {
    await updateRefsTransaction(repoRoot, [
      `verify refs/heads/hatch/${binder}/item-${item} ${reviewedTip}`,
      `create refs/hatch/${binder}/item-${item}/failed ${build.commit ?? reviewedTip}`,
      ...haltLines,
    ]);
    return noChangeHaltReason(item, phase, role, reviewedTip, build.worker?.summary ?? build.message, what);
  }

  /**
   * Swap an item's built ref for a failed ref at the same tip, atomically, with the halt
   * record's lines (`haltLines`) in the same transaction.
   */
  async #markIntegrationFailed(
    repoRoot: string,
    binder: string,
    item: string,
    itemTip: string,
    haltLines: readonly string[] = [],
  ): Promise<void> {
    const root = `refs/hatch/${binder}/item-${item}`;
    await updateRefsTransaction(repoRoot, [
      `delete ${root}/built ${itemTip}`,
      `create ${root}/failed ${itemTip}`,
      ...haltLines,
    ]);
  }

  async #ensureItemWorktree(repoRoot: string, binder: string, item: string): Promise<string> {
    const branchRef = `refs/heads/hatch/${binder}/item-${item}`;
    const registered = worktreeMap(await git(repoRoot, ["worktree", "list", "--porcelain"])).get(branchRef);
    if (registered) return resolve(registered);
    const root = join(dirname(repoRoot), `${basename(repoRoot)}-worktrees`);
    const expected = resolve(root, `hatch-${binder}-item-${item}`);
    await mkdir(root, { recursive: true });
    if (await exists(expected)) throw new Error(`Hatch refuses to clobber item path: ${expected}`);
    await git(repoRoot, ["worktree", "add", expected, `hatch/${binder}/item-${item}`]);
    return expected;
  }

  async #deliveryBase(repoRoot: string, binder: string): Promise<string> {
    // The earliest wave base is the delivery's start. Sort the wave-*-base tags by
    // wave NUMBER, not refname — lexical order puts wave-10-base before wave-2-base.
    const bases = (await git(repoRoot, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      `refs/tags/hatch/${binder}/wave-*-base`,
    ])).split("\n").filter(Boolean).map((line) => {
      const [ref, object] = line.split(" ");
      return { object, wave: Number(ref.match(/\/wave-(\d+)-base$/)?.[1] ?? Infinity) };
    }).sort((left, right) => left.wave - right.wave);
    if (bases[0]) return bases[0].object;
    // Degenerate fallback (no wave tags): the integration branch's root. Take the
    // first of a multi-root history rather than crashing the delivery.
    const roots = (await git(repoRoot, [
      "rev-list",
      "--max-parents=0",
      `refs/heads/hatch/${binder}/integration`,
    ])).split("\n").filter(Boolean);
    if (roots.length === 0) throw new Error("Hatch cannot derive one delivery diff base");
    return roots[0];
  }

  async #pendingWaveAnchor(
    repoRoot: string,
    binder: string,
  ): Promise<{ binder: string; wave: number; base: string; baseTag: string } | undefined> {
    const refs = (await git(repoRoot, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      `refs/tags/hatch/${binder}/wave-*-base`,
    ])).split("\n").filter(Boolean).map((line) => {
      const [ref, object] = line.split(" ");
      return {
        ref,
        object,
        wave: Number(ref.match(/\/wave-(\d+)-base$/)?.[1] ?? 0),
      };
    }).sort((left, right) => right.wave - left.wave);
    const currentTip = await git(repoRoot, ["rev-parse", `refs/heads/hatch/${binder}/integration`]);
    for (const candidate of refs) {
      const terminalRefs = [
        `refs/tags/hatch/${binder}/wave-${candidate.wave}`,
        `refs/tags/hatch/${binder}/wave-${candidate.wave}-rolled-back`,
      ];
      const terminal = await Promise.all(terminalRefs.map((ref) =>
        git(repoRoot, ["show-ref", "--verify", "--quiet", ref])
          .then(() => true)
          .catch(() => false),
      ));
      if (!terminal.some(Boolean) && candidate.object !== currentTip) {
        return {
          binder,
          wave: candidate.wave,
          base: candidate.object,
          baseTag: candidate.ref,
        };
      }
    }
    return undefined;
  }

  /**
   * The stored floor list for an item, when it was recorded for this spec and this item
   * tree. Any failure is a miss, because the cache never halts a run.
   */
  async #reusedFloorChecks(
    repoRoot: string,
    binder: string,
    item: string,
    announce: (event: HatchFloorListReused) => void,
    wave?: number,
  ): Promise<HatchCheckPlanEntry[] | undefined> {
    try {
      const found = await lookupFloorCache(repoRoot, {
        binder,
        item,
        specDigest: await this.#specDigest(repoRoot, binder, item),
        tree: await git(repoRoot, ["rev-parse", `refs/heads/hatch/${binder}/item-${item}^{tree}`]),
      });
      if (!found.hit) return undefined;
      announce({ kind: "floor-list-reused", wave, item, match: found.match, commands: found.checks.length });
      return found.checks.map((check) => ({ ...check, purpose: "floor" }));
    } catch {
      return undefined;
    }
  }

  async #discoverFloorChecks(
    ctx: ExtensionContext,
    repoRoot: string,
    binder: string,
    item: DeliveryItem,
    ownerId: string,
    mode: "recover-committed" | "recover-merged",
    announce: (event: HatchFloorListReused) => void,
  ): Promise<FloorDiscovery> {
    const reused = await this.#reusedFloorChecks(repoRoot, binder, item.id, announce);
    if (reused) return { ok: true, value: reused };
    return floorFromDiscovery(await this.#discoveryWorker(ctx, repoRoot, binder, item, ownerId, mode));
  }

  // A worker that only proposes the item's floor list, on the item's own worktree.
  async #discoveryWorker(
    ctx: ExtensionContext,
    repoRoot: string,
    binder: string,
    item: DeliveryItem,
    ownerId: string,
    mode: "recover-committed" | "recover-merged",
  ): Promise<ChildOutcome<HatchWorkerResult>> {
    const worktree = await this.#ensureItemWorktree(repoRoot, binder, item.id);
    return this.#workers.run(ctx, worktree, `hatch/${binder}/item-${item.id}`, binder, item.id, item, [], ownerId, mode);
  }

  async run(
    ctx: ExtensionContext,
    binder: string,
    progress?: HatchRunProgress,
  ): Promise<HatchDeliveryResult> {
    const phaseMs = emptyPhaseMs();
    const sink = safeProgress(progress);
    // Each wave-finished carries the run's phase time so far.
    const report: HatchRunProgress = (event) =>
      sink(event.kind === "wave-finished" ? { ...event, phaseMs: { ...phaseMs } } : event);
    const { value } = await trackRun(report, () => this.#deliver(ctx, binder, report), phaseMs);
    return { ...value, hatch: hatchProvenance(), phaseMs: { ...phaseMs } };
  }

  async #deliver(
    runCtx: ExtensionContext,
    binder: string,
    progress: HatchRunProgress,
  ): Promise<HatchDeliveryResult> {
    // Only a wave barrier aborts this signal, and the run throws right after. It is derived
    // once per run, not per wave, because the gate probe cache keys on the context object.
    const waveBarrier = new AbortController();
    const ctx = withAddedSignal(runCtx, waveBarrier.signal);
    const emit = safeProgress(progress);
    // A recovered item is looked up in its build round and again before its merge, so a
    // same-tree hit prints once per item per run.
    const reuseAnnounced = new Set<string>();
    const announceFloorReuse = (event: HatchFloorListReused): void => {
      // A hand-fix hit always prints: the operator must see a list was reused, not re-derived.
      if (event.match === "same-tree" && reuseAnnounced.has(event.item)) return;
      reuseAnnounced.add(event.item);
      emit(event);
    };
    const lease = await this.#locks.acquire(ctx.cwd, binder);
    let owner;
    try {
      owner = this.#processes.createBinderOwner(ctx.cwd, binder);
    } catch (error) {
      await this.#locks.release(lease);
      throw error;
    }
    // Only now does the run own the binder; a run refused the lock never reports a start.
    emit({ kind: "run-started", binder });
    // Backups Clear wrote in this run. Every exit after Clear names them: a result through
    // `report()`, a thrown error through the catch below.
    let keptByClear: UnlandedBranch[] = [];
    try {
      const repoRoot = await git(ctx.cwd, ["rev-parse", "--show-toplevel"]);
      const integrationRef = `refs/heads/hatch/${binder}/integration`;
      // Doctrine: leftovers from an earlier run — wave tags and item refs — are neither
      // resumed nor cleared silently. The integration branch alone is not a leftover: a
      // first run creates it a few lines below, and it carries no wave state on its own.
      const leftoverPatterns = [
        `refs/tags/hatch/${binder}/`,
        `refs/hatch/${binder}/`,
        `refs/heads/hatch/${binder}/`,
      ];
      const leftovers = (
        await git(repoRoot, ["for-each-ref", "--format=%(refname)", ...leftoverPatterns])
      )
        .split("\n")
        .map((line) => line.trim())
        .filter((ref) => ref !== "" && ref !== integrationRef);
      // One stamp per run, so the backup ref the prompt names is the one Clear writes.
      const clearStamp = backupStamp();
      if (leftovers.length > 0) {
        if (!ctx.hasUI) {
          return stopResult(binder, { stop: "earlier-run-headless", refs: leftovers.length }, { integrationWorktree: "", waves: [] });
        }
        const ownedWorktrees = await this.#ownedWorktrees(repoRoot, binder);
        const dirtyWorktrees = ownedWorktrees.filter((worktree) => worktree.dirty);
        const worktreeDisclosure = dirtyWorktrees.length
          ? `\n\nClear will also delete these worktrees, losing any uncommitted work in them:\n${dirtyWorktrees
              .map((worktree) => `  ${worktree.path}`)
              .join("\n")}`
          : "";
        // Committed work that only a hatch branch holds is named too. A check that fails says
        // so rather than staying silent; Clear itself re-checks and refuses on failure.
        let unlandedDisclosureText: string;
        try {
          const unlanded = await this.#unlandedBranches(repoRoot, binder, clearStamp);
          unlandedDisclosureText = unlanded.length
            ? `\n\n${unlandedDisclosures(unlanded)}`
            : "";
        } catch {
          unlandedDisclosureText = "\n\nHatch could not check for unlanded commits on this binder's branches.";
        }
        const haltText = await haltDisclosure(repoRoot, binder, leftovers, (item) => this.#specDigest(repoRoot, binder, item));
        const choice = await ctx.ui.select(
          `Binder '${binder}' carries state from an earlier run${worktreeDisclosure}${unlandedDisclosureText}${haltText}`,
          ["Resume", "Clear", "Clear and stop"],
        );
        const answer = earlierRunOutcome(choice);
        if (answer === "dismissed") {
          return stopResult(binder, { stop: "earlier-run-unanswered" }, { integrationWorktree: "", waves: [] });
        }
        if (answer === "clear" || answer === "clear-and-stop") {
          await this.#clearDelivery(repoRoot, binder, dirtyWorktrees.length > 0, clearStamp, (kept) => {
            keptByClear = kept;
            emit({
              kind: "clear-kept-backups",
              binder,
              kept: kept.map((branch) => ({ backupRef: branch.backupRef, commits: branch.count, restoreName: branch.restoreName })),
              lines: kept.map(keptReport),
            });
          });
          // Clear and stop ends here: no preflight, no integration branch, no wave. It is the
          // route for withdrawing or replacing a binder, which needs a clean namespace and no build.
          if (answer === "clear-and-stop") {
            return {
              schema: "hatch-delivery-v1",
              binder,
              status: "cleared",
              integrationWorktree: "",
              waves: [],
              message: [
                `The hatch state of binder '${binder}' was cleared; nothing was delivered. ` +
                  "Commit the binder's deletion to withdraw it, or deliver it again to start fresh.",
                ...keptByClear.map(keptReport),
              ].join("\n"),
            };
          }
        } else if (answer !== "resume") {
          return unhandledAnswer(answer);
        }
      }
      const processContext = { manager: this.#processes, owner };
      // A successor binder (`supersedes`) inherits its predecessor's delivered work. Every
      // result from here on carries the preflight's supersedes report.
      let successorReport: HatchSupersedesReport | undefined;
      // Every halt recorded in this run, in order. The result reports the latest halt per
      // item and drops an item that is done when the run returns, so an item that halted
      // and then landed after Fix and rerun is not reported as halted.
      const halts: HatchDeliveryHalt[] = [];
      // Items kicked back in this run, and the binder's items once it is read: the
      // result's gateAttempts comes from their ledgers.
      const kickedBack = new Set<string>();
      let ledgerItems: string[] = [];
      // Set once the binder and this run's memory exist: the snapshot `report()` takes at
      // exit, since the pass snapshot is stale after a wave's merges or a rollback.
      let exitSnapshot: (() => Promise<DeliverySnapshot>) | undefined;
      const report = async (result: HatchDeliveryResult): Promise<HatchDeliveryResult> => {
        const latest = new Map<string, HatchDeliveryHalt>();
        for (const halt of halts) {
          latest.delete(halt.item);
          latest.set(halt.item, halt);
        }
        const open: HatchDeliveryHalt[] = [];
        // An exit snapshot that cannot be taken (an item that did not halt fails to derive)
        // falls back to deriving each halted item, so a blocked result never becomes an error.
        const exit = latest.size > 0 && exitSnapshot ? await exitSnapshot().catch(() => undefined) : undefined;
        for (const halt of latest.values()) {
          const done = exit
            ? exit.items.some((item) => item.id === halt.item && item.done)
            : (await deriveItemGitState(repoRoot, binder, halt.item)).state === "done";
          if (!done) open.push(halt);
        }
        const halted = new Set(halts.map((halt) => halt.item));
        const gateAttempts: HatchGateAttemptRecord[] = [];
        for (const item of ledgerItems) {
          const attempts = await this.#itemAttempts(repoRoot, binder, item);
          if (!("records" in attempts)) continue;
          if (kickedBack.has(item) || halted.has(item) || attempts.records.some((record) => record.counted)) {
            gateAttempts.push(...attempts.records);
          }
        }
        return {
          ...result,
          // Clear's backups go in the message the operator reads, with the command that restores each.
          ...(keptByClear.length > 0
            ? { message: [result.message, ...keptByClear.map(keptReport)].filter(Boolean).join("\n") }
            : {}),
          ...(successorReport ? { supersedes: successorReport } : {}),
          ...(open.length > 0 ? { halts: open } : {}),
          ...(gateAttempts.length > 0 ? { gateAttempts } : {}),
        };
      };
      const integrationExists = await git(repoRoot, ["show-ref", "--verify", "--quiet", integrationRef])
        .then(() => true, () => false);
      const planned = await this.#plannedBinder(repoRoot, binder, integrationExists);
      // Before any build, and before this run writes any branch, worktree, ref or tag: an
      // oracle that needs installed dependencies cannot pass in the fresh merge worktree
      // unless the integration branch declares a setup. A first run reads the tree it is
      // about to branch from (HEAD); a later run reads the integration branch. The human
      // decides each run; nothing is stored.
      if (planned) {
        const carriedByPlan = new Set(planned.supersedes?.carried ?? []);
        const finding = await this.#environmentPreflight(
          repoRoot,
          binder,
          planned.work_items.filter((item) => !carriedByPlan.has(item.id)),
          integrationExists ? integrationRef : "HEAD",
        );
        if (finding) {
          emit({
            kind: "environment-preflight",
            items: [...new Set(finding.needs.map((need) => need.item))],
            suggestedSetup: finding.suggestedSetup,
            message: finding.message,
          });
          // The prompt title is bounded; the event and the result keep the full finding.
          const choice = ctx.hasUI
            ? await ctx.ui.select(
              `Hatch binder '${binder}' environment preflight:\n${clipText(finding.message, PREFLIGHT_TITLE_LIMIT)}`,
              ["Stop to add the setup", "Build anyway"],
            )
            : undefined;
          const answer = preflightOutcome(choice);
          if (answer === "stop") {
            return report(stopResult(
              binder,
              { stop: "environment-preflight", finding: finding.message },
              { integrationWorktree: "", waves: [] },
              { environmentFinding: finding },
            ));
          }
          if (answer !== "build") return unhandledAnswer(answer);
        }
      }
      // Before any worker, check or ref of this run: a gate model that cannot answer stops
      // the run here instead of after the build. A plan whose uncarried items are all done
      // needs no gate and skips it; a first run (no integration branch) reads no item state.
      let needsGate = !planned;
      for (const item of planned?.work_items ?? []) {
        if (planned?.supersedes?.carried.includes(item.id)) continue;
        needsGate = !integrationExists || (await deriveItemGitState(repoRoot, binder, item.id)).state !== "done";
        if (needsGate) break;
      }
      // The committed binder's inputs, checked once per run: an unmet declared precondition or
      // a failing environment `preflight` stops it; a static finding about a command only warns.
      if (planned && needsGate) {
        const inputs = await this.#inputCheck(repoRoot, binder, integrationExists ? integrationRef : "HEAD");
        const text = (f: InputFinding) =>
          `${f.subject} (${f.kind})${f.items.length && f.items.join() !== f.subject ? `, items: ${f.items.join(", ")}` : ""}: ${f.detail}`;
        const warnings = inputs.findings.filter((f) => !f.halts).map(text);
        if (warnings.length > 0) emit({ kind: "input-check", lines: warnings });
        if (inputs.halt === true) {
          const tail = (f: InputFinding) => clipText(f.output?.trim().split("\n").at(-1) ?? "", 300);
          const findings = inputs.findings.filter((f) => f.halts).map((f) => `\n- ${text(f)}${f.command ? `\n  command: ${f.command}` : ""}${
            tail(f) ? `\n  output: ${tail(f)}` : ""}`).join("");
          return report(stopResult(binder, { stop: "input-check", findings }, { integrationWorktree: "", waves: [] }));
        }
      }
      const refused = needsGate ? await this.#probeGates(ctx) : undefined;
      if (refused) {
        return report(stopResult(binder, { stop: "gate-probe-refused", refused }, { integrationWorktree: "", waves: [] }));
      }
      if (planned?.supersedes && !integrationExists) {
        const plannedPath = `.hatch/binders/${binder}.json`;
        const blocked = (stop: NamedStop): Promise<HatchDeliveryResult> =>
          report(stopResult(binder, stop, { integrationWorktree: "", waves: [] }));
        const uncommitted = await git(repoRoot, ["diff", "--quiet", "HEAD", "--", plannedPath])
          .then(() => false, () => true);
        if (uncommitted) {
          return blocked({ stop: "successor-uncommitted" });
        }
        const packet = await this.#preflight(repoRoot, join(repoRoot, plannedPath));
        successorReport = supersedesReport(packet);
        const halt = successorHalt(packet, planned.supersedes);
        if (halt) return blocked({ stop: "successor-cannot-start", halt });
        const refused = await this.#createSuccessorBranch(
          ctx,
          repoRoot,
          binder,
          planned.supersedes.slug,
          packet,
          processContext,
        );
        if (refused) return blocked(refused);
      }
      const integrationWorktree = await this.#ensureIntegrationWorktree(
        repoRoot,
        binder,
        processContext,
      );
      const liveBinder = join(integrationWorktree, ".hatch", "binders", `${binder}.json`);
      const archivedBinder = join(integrationWorktree, ".hatch", "binders", "archive", `${binder}.json`);
      const archived = !await exists(liveBinder);
      if (archived && !await exists(archivedBinder)) {
        throw new Error(`Hatch binder '${binder}' is missing from live and archive paths`);
      }
      const document = parseBinder(await readFile(archived ? archivedBinder : liveBinder, "utf8"), binder);
      // Proven carried items count as done and never enter the frontier.
      const carried = new Set<string>();
      if (document.supersedes) {
        const supersedes = document.supersedes;
        const binderPath = archived ? archivedBinder : liveBinder;
        let archive: HatchSupersedesReport["archive"];
        // Preflight proves the carried work on every run, as the deliver skill re-runs it.
        const prove = async (): Promise<string | undefined> => {
          const packet = await this.#preflight(repoRoot, binderPath);
          const proven = supersedesReport(packet);
          successorReport = proven && (archive ? { ...proven, archive } : proven);
          return successorHalt(packet, supersedes);
        };
        const blocked = (halt: string): Promise<HatchDeliveryResult> =>
          report(stopResult(binder, { stop: "successor-cannot-continue", halt }, { integrationWorktree, waves: [] }));
        let halt = await prove();
        if (halt) return blocked(halt);
        archive = await this.#retirePredecessor(
          ctx,
          binder,
          supersedes.slug,
          integrationWorktree,
          processContext,
        );
        if (successorReport) successorReport = { ...successorReport, archive };
        if (archive.status === "committed") {
          halt = await prove();
          if (halt) return blocked(halt);
        }
        for (const id of supersedes.carried) carried.add(id);
      }
      // The wave being run: where its halts start in `halts`, and every item it landed.
      // `openWave` starts one and returns its landed set read-only: only `landItem` adds to it.
      let openedWave: { wave: number; haltsFrom: number; landed: Set<string> } | undefined;
      const openWave = (wave: number): ReadonlySet<string> => {
        openedWave = { wave, haltsFrom: halts.length, landed: new Set() };
        return openedWave.landed;
      };
      // The one place a wave ends: every `wave-finished` event, and so every wave line, is
      // emitted here. A source check in delivery-decision.test.ts holds it to one. Its lists
      // come from the wave, never from the caller: `landed` from the opened wave, `failed` from
      // the wave's finalization, and `halted` from the halts recorded since the wave opened.
      // `next` is "stop" only when the caller returns right after. For a wave the run goes on
      // from, it is what the next pass will do: the pass table's action on a read of Git with
      // no halt records or diagnoses (the exit snapshot's read). A read that throws keeps the
      // caller's fact: after a wave that left an item failed, the next pass prompts the human,
      // or with no host to ask, stops naming the item; otherwise the run continues.
      const closeWave = async (
        end: Pick<Extract<HatchRunEvent, { kind: "wave-finished" }>, "wave" | "status"> & {
          next: "stop" | { readonly leftFailed: boolean };
        },
      ): Promise<void> => {
        const opened = openedWave;
        const recorded = waves.at(-1);
        if (!opened || opened.wave !== end.wave || recorded?.wave !== end.wave) {
          throw new Error(`Hatch wave ${end.wave} closed without being opened and recorded`);
        }
        openedWave = undefined;
        const failed = recorded.finalization?.failedItems ?? [];
        let next: HatchWaveNext = "stop";
        if (end.next !== "stop") {
          const after = exitSnapshot ? await exitSnapshot().catch(() => undefined) : undefined;
          next = after
            ? WAVE_NEXT[decide(after, { hasUI: ctx.hasUI, stopping: runCtx.signal?.aborted === true }).kind]
            : end.next.leftFailed ? (ctx.hasUI ? "prompt" : "stop") : "continue";
        }
        emit({
          kind: "wave-finished",
          wave: end.wave,
          status: end.status,
          landed: [...opened.landed],
          failed,
          halted: waveHalted(halts.slice(opened.haltsFrom), failed),
          next,
        });
      };
      // The one way into the open wave's landed set, and the one place an item's merged line
      // is emitted, so every item a wave line names as landed has its merged line: a merge, a
      // kickback or a done item in the merge loop, an accept that integrated, and on Resume
      // the pending-wave and accept recoveries. Source checks in delivery-decision.test.ts
      // hold both to this function.
      const landItem = (item: string, wave: number, accepted: boolean): void => {
        if (!openedWave || openedWave.wave !== wave) {
          throw new Error(`Hatch item '${item}' landed in wave ${wave}, which is not the open wave`);
        }
        openedWave.landed.add(item);
        emit({ kind: "item-merged", wave, item, accepted });
      };
      const activeItems = document.work_items.filter((item) => !carried.has(item.id));
      ledgerItems = activeItems.map((item) => item.id);
      // The active item a pass action names; `decide` took the id from the active items.
      const itemOf = (id: string): DeliveryItem => {
        const found = activeItems.find((item) => item.id === id);
        if (!found) throw new Error(`Hatch pass action names '${id}', which is not an active item`);
        return found;
      };
      // Why each item halted in this run, shown at the human's fix/accept/defer prompt,
      // and the gate whose cap halted it, when a cap did. Every halt sets both, so a later
      // halt of another cause never inherits an earlier halt's gate.
      const haltReasons = new Map<string, string>();
      const haltGates = new Map<string, HaltGate>();
      const setHalt = (item: string, reason: string, gate?: HaltGate): void => {
        haltReasons.set(item, reason);
        if (gate) haltGates.set(item, gate);
        else haltGates.delete(item);
      };
      // Items whose build halted in this run, with the status and reason. In memory only:
      // Git refs stay the record, and a later run rebuilds the frontier from them.
      const deferred = new Map<string, DeferredItem>();
      // Items whose send-back brief could not be built in this run, with the reason the
      // prompt gives instead of the choice.
      const sendBackRefused = new Map<string, string>();
      // Items whose Fix and rerun this run refused, with the reason the next prompt shows once,
      // naming Send back only when that prompt offers it.
      const fixRefused = new Map<string, (sendBack: boolean) => string>();
      // The checks a sent-back build's worker proposed. Its item merges in a later wave,
      // recovered without a worker, so the merge pass takes them from here, as it takes a
      // merge kickback's, instead of starting a worker to discover them again.
      const sentBackChecks = new Map<string, HatchCheckPlanEntry[]>();
      // Read when a build halt is recorded. Nothing merges while a wave builds, so it is
      // the tip the halted build started from.
      const integrationTip = () =>
        readGit(repoRoot, ["rev-parse", "--verify", `refs/heads/hatch/${binder}/integration`]).catch(() => null);
      // The item's commits past integration that hold `tree`. A merge or accept row names the commit it judged, and a
      // marked commit keeping those files moves `failed` past it, so the spent-cap key reads them all (F43).
      const holding = async (tip: string, tree: string) => (await git(repoRoot, ["log", "--format=%H %T", `refs/heads/hatch/${binder}/integration..${tip}`]))
        .split("\n").filter((line) => line.endsWith(` ${tree}`)).map((line) => line.split(" ")[0]);
      // A tip on files a spent gate judged with concerns, halted without a review (F43): a gate-cap record at that row's attempt.
      const spentCapHalt = async (item: string, tip: string, spent: { role: HatchGateRole; attempt: number; phase: HatchGatePhase }, reason: string, recoveryState: HatchBuildItemResult["recoveryState"]) =>
        haltOfBuild({ schema: "hatch-build-item-v1", binder, item, status: "failed", recoveryState, attempts: 0, commit: tip, capGate: spent.role, capPhase: spent.phase, message: reason,
          gateAttempts: { acceptance: 0, safety: 0, [gateFileFor(spent.role)]: spent.attempt }, specDigest: await this.#specDigest(repoRoot, binder, item).catch(() => undefined) }, { integrationTip: await integrationTip() });
      // Every item halt of this run is mapped through here. `keep` says what happens to its
      // record: `map` keeps none (the record is kept elsewhere, or the site writes none),
      // `write` writes it alone, and `lines` returns the update-ref lines for the caller's
      // `failed` transaction. A record that cannot be kept never changes the halt (design
      // 5.1): `lines` is then empty, and the run reports an `item-halt-unrecorded` event.
      const recordHalt = async (halt: ItemHalt, keep: "map" | "write" | "lines" = "map") => {
        let lines: string[] = [];
        const sink: ItemHaltSink = keep === "write"
          ? (kept) => this.#haltStore.write(repoRoot, kept)
          : keep === "lines"
            ? async (kept) => {
              lines = await this.#haltStore.lines(repoRoot, kept);
            }
            : noItemHaltSink;
        const recorded = await recordItemHalt(halt, sink);
        if (recorded.sinkError !== undefined) {
          emit({
            kind: "item-halt-unrecorded",
            ...(halt.wave !== undefined ? { wave: halt.wave } : {}),
            item: halt.item,
            error: recorded.sinkError,
          });
        }
        return { ...recorded, lines };
      };
      // A halted build sits out the rest of this run; a failed one's next pass asks the
      // human, naming this run's reason and the gate whose cap halted it.
      // A failed build wrote its halt record in its `failed` write, from its own mapping of
      // this result; this maps it again, with a sink that keeps nothing, for `halts` and the
      // event, and reports a record the build could not keep.
      const recordBuildHalt = async (item: string, build: HatchBuildItemResult): Promise<string> => {
        const halt = build.status === "failed" ? failedBuildHalt(build) : undefined;
        const reason = halt?.reason ?? buildHaltReason(build);
        deferred.set(item, { status: build.status, message: reason });
        const nextStepText = hostVerdictNextStep(binder, "kept", build.finalization?.verification) ??
          workerBlockedNextStep(binder, build) ??
          (build.failure ? workerFailureNextStep(binder, build.failure, "kept") : undefined);
        const { record } = await recordItemHalt(
          {
            ...buildHaltOf(build, await integrationTip()),
            item,
            reason,
            ...(nextStepText ? { nextStepText } : {}),
          },
          noItemHaltSink,
        );
        if (build.haltUnrecorded !== undefined) emit({ kind: "item-halt-unrecorded", item, error: build.haltUnrecorded });
        halts.push(record);
        if (halt) setHalt(item, reason, halt.gate);
        return reason;
      };
      // A merge- or accept-time halt, mapped with the item's spec digest and the attempts
      // its ledger holds now.
      const mergeHaltOf = async (
        result: HatchIntegrationResult,
        at: Omit<Parameters<typeof haltOfIntegration>[1], "specDigest" | "records">,
        say: Pick<ItemHalt, "reason" | "nextStepText" | "wave">,
      ): Promise<ItemHalt> => {
        const ledger = await this.#itemAttempts(repoRoot, binder, result.item);
        const specDigest = await this.#specDigest(repoRoot, binder, result.item).catch(() => null);
        return {
          ...haltOfIntegration(result, { ...at, specDigest, ...("records" in ledger ? { records: ledger.records } : {}) }),
          ...say,
        };
      };
      // A floor-discovery worker that failed or returned blocked halts its item where it
      // stands: no ref is written or removed, so a built item stays built and a failed one
      // stays failed.
      const recordDiscoveryHalt = async (
        item: string,
        stop: DiscoveryStop,
        at: { phase: "merge" | "accept"; failedRef: boolean; wave?: number },
      ): Promise<string> => {
        const failure = "failure" in stop ? stop.failure : undefined;
        const reason = "failure" in stop
          ? workerFailureReason(stop.failure, binder, item)
          : discoveryBlockedReason(stop.blocked, binder, item);
        const status = at.failedRef ? "failed" : "blocked";
        if (!at.failedRef) deferred.set(item, { status, message: reason });
        const { record, event } = await recordHalt(
          {
            ...haltOfWorkerFailure(failure ?? "blocked", {
              binder,
              item,
              status,
              phase: at.phase,
              failedRef: at.failedRef,
              itemTip: await readGit(repoRoot, ["rev-parse", "--verify", `refs/heads/hatch/${binder}/item-${item}`]).catch(() => null),
              integrationTip: await integrationTip(),
              specDigest: await this.#specDigest(repoRoot, binder, item).catch(() => null),
            }),
            reason,
            nextStepText: failure ? workerFailureNextStep(binder, failure, at.failedRef ? "failed" : "kept") : workerBlockedStep(binder),
            ...(at.wave !== undefined ? { wave: at.wave } : {}),
          },
          // A discovery halt writes no record (ruling 6a): at accept the gate-cap record stands.
          "map",
        );
        halts.push(record);
        emit(event);
        return reason;
      };
      // Items merged during this run, for the aggregate stop's "landed" line.
      const landedThisRun: string[] = [];
      // A merged-unmarked item's recovery in an open wave, kept from its pass until the next
      // pass's pending-wave recovery lands the item and puts it in that wave's builds.
      const pendingRecoveries = new Map<string, HatchBuildItemResult>();
      const waves: HatchDeliveryWave[] = [];
      const existingTags = await git(repoRoot, [
        "for-each-ref",
        "--format=%(refname)",
        `refs/tags/hatch/${binder}/wave-*`,
      ]);
      let waveNumber = Math.max(
        0,
        ...existingTags.split("\n").map((ref) =>
          Number(ref.match(/\/wave-(\d+)(?:-base)?$/)?.[1] ?? 0),
        ),
      ) + 1;
      const memory = { haltReasons, haltGates, halts };
      let lastPass = 0;
      exitSnapshot = () => takeSnapshot(
        { repoRoot, pendingAnchor: () => this.#pendingWaveAnchor(repoRoot, binder) },
        { binder, pass: lastPass, wave: waveNumber, archived, items: document.work_items, carried, deferred, landedThisRun, sendBackRefused, ...memory },
      );
      for (let pass = 1; pass <= document.work_items.length * 4 + 4; pass += 1) {
        lastPass = pass;
        // One read of Git per pass: every active item's state, the pending wave anchor, then
        // the halt record of a failed item this run has no reason for, and the diagnosis of an
        // inconsistent one.
        const snapshot = await takeSnapshot(
          {
            repoRoot,
            pendingAnchor: () => this.#pendingWaveAnchor(repoRoot, binder),
            haltView: (item) => readHaltView(repoRoot, binder, item, () => this.#specDigest(repoRoot, binder, item)),
            diagnose: (found) => diagnoseItem(repoRoot, binder, document.work_items.map((item) => item.id), found),
          },
          { binder, pass, wave: waveNumber, archived, items: document.work_items, carried, deferred, landedThisRun, sendBackRefused, ...memory },
        );
        // Pass 1's snapshot is the binder as this run found it: every item already done in
        // Git counts as landed, the ones an earlier run of this binder merged included.
        if (pass === 1) {
          emit({
            kind: "binder-loaded",
            items: document.work_items.map((item) => item.id),
            carried: [...snapshot.carried],
            landed: [...snapshot.landed],
          });
        }
        const states = snapshot.states;
        // The pass table (delivery-decision.ts) picks this pass's action; each branch below
        // runs one action kind.
        const action = decide(snapshot, { hasUI: ctx.hasUI, stopping: runCtx.signal?.aborted === true });
        // A stop asked for since the last pass (a cancel, a session shutdown) starts nothing:
        // no branch, worktree or worker of a further wave. The throw ends the run as the host
        // already finished it, cancelled or aborted, as a cancelled worker's throw does.
        if (action.kind === "stop-requested") {
          throw new Error(`Hatch delivery of binder '${binder}' stopped before pass ${pass}: the run was cancelled or its session shut down`);
        }
        // A merge with no `done` ref in the open wave: the build runner re-validates the landed
        // merge and writes `done` at it, as the merge loop's recovery does, and the next pass's
        // pending-wave recovery lands it in that wave. A halted recovery stops the run naming
        // its reason and leaves the wave open, so no wave closes over a merge that failed fresh
        // verification; items that do not depend on it wait until a Resume's recovery passes.
        if (action.kind === "recover-merged-unmarked") {
          const { item, wave } = action;
          const recovery = await this.#builds.runWithLease(ctx, binder, item, lease, owner, [item], undefined, {
            onFloorListReused: (event) => announceFloorReuse({ ...event, wave }),
          });
          emit(buildEvent(wave, recovery));
          if (BUILD_HALT_STATUSES.includes(recovery.status)) {
            const reason = await recordBuildHalt(item, recovery);
            return report(stopResult(binder, { stop: "merged-unmarked-recovery-halted", reason }, { integrationWorktree, waves }));
          }
          pendingRecoveries.set(item, recovery);
          continue;
        }
        // Recover a pending wave anchor BEFORE deriving a new frontier, whether or not
        // every item is done: starting a fresh wave over an unfinalized anchor lets the
        // later all-done recovery roll that anchor back and destroy the newer wave's work.
        const pending = action.kind === "recover-pending-wave" ? action.pending : undefined;
        if (
          action.kind === "recover-pending-wave" || action.kind === "complete" || action.kind === "finish-delivery"
        ) {
          if (pending) {
            openWave(pending.wave);
            const landed = new Set((await git(repoRoot, [
              "rev-list",
              "--first-parent",
              `${pending.base}..refs/heads/hatch/${binder}/integration`,
            ])).split("\n").filter(Boolean));
            const integrations: HatchIntegrationResult[] = [];
            const checks: HatchCheckPlanEntry[] = [];
            for (const item of activeItems) {
              const state = states.get(item.id);
              if (!state?.refs.done || !state.itemTip || !landed.has(state.refs.done)) continue;
              const parents = (await git(repoRoot, [
                "rev-list",
                "--parents",
                "-n",
                "1",
                state.refs.done,
              ])).split(/\s+/).slice(1);
              integrations.push({
                schema: "hatch-integration-item-v1",
                binder,
                item: item.id,
                status: "integrated",
                base: parents[0],
                itemTip: state.itemTip,
                mergeCommit: state.refs.done,
                accepted: Boolean(state.refs.accepted),
                message: "Recovered pending wave integration.",
              });
              const discovered = await this.#discoverFloorChecks(
                ctx,
                repoRoot,
                binder,
                item,
                owner.id,
                "recover-merged",
                announceFloorReuse,
              );
              if (!discovered.ok) {
                const reason = await recordDiscoveryHalt(item.id, discovered.stop, { phase: "merge", failedRef: false, wave: pending.wave });
                return report(stopResult(binder, { stop: "discovery-halted", reason }, { integrationWorktree, waves }));
              }
              checks.push(...discovered.value);
              landItem(item.id, pending.wave, Boolean(state.refs.accepted));
            }
            if (integrations.length === 0) {
              return report(stopResult(binder, { stop: "pending-wave-unrecoverable" }, { integrationWorktree, waves }));
            }
            const waveResult: HatchDeliveryWave = {
              wave: pending.wave,
              items: integrations.map((integration) => integration.item),
              builds: integrations.flatMap(({ item }) => pendingRecoveries.get(item) ?? []),
              integrations,
            };
            pendingRecoveries.clear();
            waves.push(waveResult);
            const finalization = await this.#waves.finish(
              ctx,
              pending,
              integrationWorktree,
              lease,
              integrations,
              checks,
              { manager: this.#processes, owner },
            );
            waveResult.finalization = finalization;
            await closeWave({
              wave: pending.wave,
              status: finalization.status,
              next: finalization.status === "passed" ? { leftFailed: false } : "stop",
            });
            if (finalization.status !== "passed") {
              return report(stopResult(binder, { stop: "pending-wave-rolled-back" }, { integrationWorktree, waves }));
            }
            landedThisRun.push(...integrations.map((integration) => integration.item));
            continue;
          }
          if (archived) {
            return report({
              schema: "hatch-delivery-v1",
              binder,
              status: "complete",
              integrationWorktree,
              waves,
              message: "Every binder item is durably done and the binder is archived.",
            });
          }
          emit({ kind: "companions-started" });
          const diffBase = await this.#deliveryBase(repoRoot, binder);
          let companions: HatchCompanionResult;
          try {
            companions = await this.#companions.finishDelivery(
              ctx,
              binder,
              integrationWorktree,
              lease,
              { manager: this.#processes, owner },
              { diffBase, sme: document.sme },
            );
          } catch (error) {
            if (!(error instanceof HatchRepositoryAuthorityError)) throw error;
            // The repository may still hold what the writer planted, so no
            // further host git runs: the person checks it by hand first.
            return report(stopResult(
              binder,
              { stop: "authority-broken", reason: error.message, step: error.nextStep },
              { integrationWorktree, waves },
              {
                authorityHalt: {
                  role: error.role,
                  restoreFailure: error.restoreFailure,
                  ...(error.result.reason ? { refusal: error.result.reason } : {}),
                  nextStep: error.nextStep,
                  result: error.result,
                },
              },
            ));
          }
          // A refused companion never downgrades a delivery whose items are all
          // done and archived, but it is never silent either: it is named in the
          // message a person actually reads.
          const message = describeCompanionOutcome(companions);
          return report({
            schema: "hatch-delivery-v1",
            binder,
            status: "complete",
            integrationWorktree,
            waves,
            message,
            companions,
          });
        }
        if (action.kind === "stop-inconsistent") {
          // Each inconsistent item with its cause, refs, commits and the one safe repair.
          return report(stopResult(binder, { stop: "inconsistent", snapshot }, { integrationWorktree, waves }));
        }
        if (action.kind === "recover-accept") {
          const acceptPending = itemOf(action.item);
          const discovered = await this.#discoverFloorChecks(
            ctx,
            repoRoot,
            binder,
            acceptPending,
            owner.id,
            "recover-merged",
            announceFloorReuse,
          );
          if (!discovered.ok) {
            const reason = await recordDiscoveryHalt(acceptPending.id, discovered.stop, { phase: "merge", failedRef: false });
            return report(stopResult(binder, { stop: "discovery-halted", reason }, { integrationWorktree, waves }));
          }
          const checks = discovered.value;
          const recovered = await this.#integrations.recoverAccepted(
            ctx,
            binder,
            acceptPending.id,
            integrationWorktree,
            lease,
            checks,
            { manager: this.#processes, owner },
          );
          const anchor = await this.#pendingWaveAnchor(repoRoot, binder);
          if (!anchor) {
            return report(stopResult(binder, { stop: "accept-anchor-missing" }, { integrationWorktree, waves }));
          }
          const waveResult: HatchDeliveryWave = {
            wave: anchor.wave,
            items: [acceptPending.id],
            builds: [],
            integrations: [recovered],
          };
          openWave(anchor.wave);
          waves.push(waveResult);
          if (recovered.status !== "integrated") {
            return report(stopResult(binder, { stop: "accept-recovery-failed" }, { integrationWorktree, waves }));
          }
          landItem(recovered.item, anchor.wave, Boolean(recovered.accepted));
          const finalization = await this.#waves.finish(
            ctx,
            anchor,
            integrationWorktree,
            lease,
            [recovered],
            checks,
            { manager: this.#processes, owner },
          );
          waveResult.finalization = finalization;
          await closeWave({
            wave: anchor.wave,
            status: finalization.status,
            next: finalization.status === "passed" ? { leftFailed: false } : "stop",
          });
          if (finalization.status !== "passed") {
            return report(stopResult(binder, { stop: "accept-recovery-rolled-back" }, { integrationWorktree, waves }));
          }
          landedThisRun.push(acceptPending.id);
          continue;
        }
        // A marked fix committed past the failed ref is the human's decision: take the
        // Fix-and-rerun route without asking, so the new tip re-validates (checks and
        // both gates, one pass, no waiver). A worker cannot produce this shape, because
        // attestation forbids it to move HEAD.
        if (action.kind === "hand-fixed") {
          const superseded = itemOf(action.item);
          const supersededState = states.get(superseded.id);
          const stale = supersededState?.refs.failed;
          if (!stale || !supersededState?.itemTip) throw new Error("Hatch superseded failed item has no failed ref or item tip");
          fixRefused.delete(superseded.id); // A refused Fix's text names the tip this commit moved past.
          // A marked commit keeping files a spent gate judged with concerns, beside uncommitted changes, is no fix
          // (Q17), whatever the integration tip did (Q18). The clean shape halts in the build runner's first recovery round (build-runner.ts, `spentConcerns`).
          const tip = supersededState.itemTip;
          const tree = await git(repoRoot, ["rev-parse", `${tip}^{tree}`]);
          const commits = await holding(tip, tree);
          const read = await this.#itemAttempts(repoRoot, binder, superseded.id);
          const spent = "records" in read && Object.values(supersededState.dirty).some(Boolean) ? spentConcerns(read, { tree, commits }).at(-1) : undefined;
          if (spent) {
            const reason = `Item '${superseded.id}' was not reviewed again: its tip ${shortSha(tip)} holds files the ${GATE_NAMES[spent.role]} gate judged with concerns at attempt ${spent.attempt} of ${GATE_ATTEMPT_CAPS[gateFileFor(spent.role)]}. Those concerns stand, so ${shortSha(tip)} is marked failed. Commit a fix on hatch/${binder}/item-${superseded.id} with [hatch:item-${superseded.id}] in the subject, or choose Accept exact current findings, which reviews these exact files again as your recorded decision.`;
            const { record, event, lines } = await recordHalt({ ...(await spentCapHalt(superseded.id, tip, spent, reason, "failed-superseded")), reason }, "lines");
            await updateRefsTransaction(repoRoot, [`update refs/hatch/${binder}/item-${superseded.id}/failed ${tip} ${stale}`, ...(lines.length ? lines : [haltDeleteLine(binder, superseded.id)])]);
            setHalt(superseded.id, reason, { role: spent.role, phase: spent.phase });
            halts.push(record);
            emit(event);
            continue;
          }
          // The halt record leaves with `failed`: the hand fix moved the human past it.
          await updateRefsTransaction(repoRoot, [
            `delete refs/hatch/${binder}/item-${superseded.id}/failed ${stale}`,
            haltDeleteLine(binder, superseded.id),
          ]);
          deferred.delete(superseded.id);
          haltReasons.delete(superseded.id);
          haltGates.delete(superseded.id);
          emit({ kind: "item-hand-fixed", item: superseded.id, failed: stale, tip: supersededState.itemTip });
          continue;
        }
        if (action.kind === "stop-failed-headless" || action.kind === "prompt-failed") {
          const failed = itemOf(action.item);
          const attempts = await this.#itemAttempts(repoRoot, binder, failed.id);
          const haltGate = spentHaltGate(haltGates.get(failed.id), attempts);
          if (action.kind === "stop-failed-headless") {
            const ledger = "records" in attempts ? attempts : undefined;
            const files = !ledger
              ? []
              : haltGate
                ? [ledger[gateFileFor(haltGate.role)].file]
                : ledger.records.length > 0
                  ? [ledger.acceptance.file, ledger.safety.file]
                  : [];
            return report(stopResult(
              binder,
              { stop: "failed-headless", item: failed.id, files, ...("error" in attempts ? { readError: attempts.error } : {}) },
              { integrationWorktree, waves },
            ));
          }
          const failedTip = states.get(failed.id)?.itemTip;
          if (!failedTip) throw new Error("Hatch failed item has no item tip");
          const failedTree = await git(repoRoot, ["rev-parse", `${failedTip}^{tree}`]);
          let sendBack = sendBackOffer(attempts, haltReasons.has(failed.id), haltGate, { commit: failedTip, tree: failedTree });
          // The worker would build on uncommitted edits it did not make, so the choice waits
          // for a clean worktree, and a brief that could not be built is not offered again.
          const worktree = states.get(failed.id)?.worktree;
          const withheld = !sendBack
            ? undefined
            : sendBackRefused.get(failed.id) ??
              (worktree && Object.values(states.get(failed.id)?.dirty ?? {}).some(Boolean)
                ? uncommittedReason(worktree, await uncommittedPaths(worktree), binder, failed.id)
                : undefined);
          if (withheld) sendBack = undefined;
          const failedItem = snapshot.items.find((item) => item.id === failed.id);
          const choice = await ctx.ui.select(
            failedPrompt(
              binder,
              failed.id,
              failedItem?.halt?.reason ??
                haltReason(
                  failedItem?.record,
                  "it was halted by an earlier run that left no halt record",
                ),
              attempts,
              haltGate,
              sendBack,
              withheld,
              fixRefused.get(failed.id)?.(Boolean(sendBack)),
            ),
            ["Fix and rerun", ...(sendBack ? [SEND_BACK_CHOICE] : []), "Accept exact current findings", "Defer and stop delivery"],
          );
          const answer = failedPromptOutcome(choice);
          fixRefused.delete(failed.id);
          if (answer === "fix") {
            const itemTip = states.get(failed.id)?.itemTip;
            if (!itemTip) throw new Error("Hatch failed item has no item tip");
            // A gate whose cap is spent judged these files with concerns. The same files, read
            // now, would only be asked again until the gate passes, so the rerun waits for a
            // fix (F43). The key is the newest counted row of a spent gate across every review
            // of these bytes, so a later uncounted review (an Accept that did not land) does
            // not hide it. An unreadable ledger cannot say, so it refuses too, whatever the
            // integration tip. Uncommitted changes are never a fix (Q17, reversing Q14), so only
            // committed files count. A moved integration tip voids only the rows judged against the old tip
            // (merge and accept); a build row judged the item's files alone and still stands
            // (Q16). Beside uncommitted changes it voids none: they never land by a rerun (Q18).
            // A branch that cannot be read reruns into the stop that says so.
            const unreadable = "records" in attempts ? (attempts.acceptance.error ?? attempts.safety.error) : attempts.error;
            const dirt = worktree ? await uncommittedPaths(worktree).catch(() => []) : [];
            const tip = dirt.length ? undefined : await integrationTip();
            const capped = "records" in attempts ? spentConcerns(attempts, { tree: failedTree, commits: await holding(itemTip, failedTree) }, tip).at(-1) : undefined;
            const branch = `hatch/${binder}/item-${failed.id}`;
            if (
              (unreadable || capped) &&
              (await git(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{tree}`]).catch(() => "")) === failedTree
            ) {
              fixRefused.set(
                failed.id,
                (offer) => `Fix and rerun did not run: no fix was committed. ${branch} still holds the files of ${itemTip.slice(0, 7)}, ` +
                  (unreadable || !capped
                    ? `and the attempt ledger could not be read (${unreadable}), so hatch cannot tell whether a gate whose attempts are used up judged these files with concerns. ` +
                      "Repair the ledger file named above: when no gate whose attempts are used up judged these files, Fix and rerun then runs. "
                    : `which the ${GATE_NAMES[capped.role]} gate judged with concerns; its ${GATE_ATTEMPT_CAPS[gateFileFor(capped.role)]} ${gateFileFor(capped.role)} attempts are used up, so those concerns stand. `) +
                  (dirt.length ? `The item worktree ${worktree} has uncommitted changes (${dirt.slice(0, 5).join(", ")}${dirt.length > 5 ? ` and ${dirt.length - 5} more` : ""}); they are not a fix. Commit them on ${branch} with [hatch:item-${failed.id}] in the subject, or discard them. ` : "") +
                  `Commit a fix on ${branch} with [hatch:item-${failed.id}] in the subject, then choose Fix and rerun; ` +
                  (offer ? `or choose ${SEND_BACK_CHOICE}; ` : "") +
                  "or choose Accept exact current findings, which reviews these exact files again as your recorded decision.",
              );
              continue;
            }
            // A rerun is the human's decision, so a build-time halt recorded earlier in
            // this run no longer keeps the item out of the frontier.
            deferred.delete(failed.id);
            // The tip stays, so the halt record goes with `failed` in one transaction;
            // otherwise it would read as current for an item the human moved on.
            await updateRefsTransaction(repoRoot, [
              `delete refs/hatch/${binder}/item-${failed.id}/failed ${itemTip}`,
              haltDeleteLine(binder, failed.id),
            ]);
            continue;
          }
          if (answer === "send-back" && sendBack) {
            // The human authorizes one worker attempt past the spent cap, and nothing else.
            // A failed item is recovered without a worker, so the failed ref goes first, at
            // the tip the prompt showed. The build's first round always runs, so the worker
            // edits once; the cap stays spent, so a new concern from that gate writes failed
            // again and this prompt returns. Its verdicts are ordinary ledger rows.
            // Everything the worker needs is gathered before the failed ref goes; when it
            // cannot be, the ref stays and the prompt opens again without this choice.
            let brief: Record<string, unknown>;
            try {
              brief = await findingsBrief(
                repoRoot,
                { kind: "human-authorized-retry", gate: sendBack.role, phase: sendBack.phase, attempt: sendBack.attempt, cap: sendBack.cap },
                failedTip,
                sendBack,
              );
            } catch (error) {
              sendBackRefused.set(failed.id, `hatch could not gather what the worker needs (${(error as Error).message}), so nothing ran and the failed ref is kept.`);
              continue;
            }
            // The findings describe the tip the prompt showed. An edit or commit made on the
            // item while the prompt was open is the operator's own work, so no worker runs:
            // the next pass asks again about an edit and takes a commit as a hand fix.
            if (Object.values((await deriveItemGitState(repoRoot, binder, failed.id)).dirty).some(Boolean)) continue;
            const branchRef = `refs/heads/hatch/${binder}/item-${failed.id}`;
            try {
              await updateRefsTransaction(repoRoot, [
                `verify ${branchRef} ${failedTip}`,
                `delete refs/hatch/${binder}/item-${failed.id}/failed ${failedTip}`,
                haltDeleteLine(binder, failed.id),
              ]);
            } catch (error) {
              if ((await git(repoRoot, ["rev-parse", "--verify", "--quiet", branchRef]).catch(() => "")) === failedTip) throw error;
              continue;
            }
            deferred.delete(failed.id);
            emit({ kind: "item-kicked-back", item: failed.id, gate: sendBack.role, attempt: sendBack.attempt, cap: sendBack.cap, authorized: true });
            const build = await this.#builds.runWithLease(ctx, binder, failed.id, lease, owner, [failed.id], undefined, {
              seedFeedback: [brief],
            });
            if (build.status === "no-change") {
              // The send-back changed nothing, so the reviewed tip is marked failed again,
              // and its record rides that `failed` transaction (decision 2a).
              const reason = noChangeHaltReason(
                failed.id,
                sendBack.phase,
                sendBack.role,
                failedTip,
                build.worker?.summary ?? build.message,
                "send-back",
              );
              const { record, event, lines } = await recordHalt(
                {
                  ...haltOfBuild({ ...build, status: "failed", noChange: true }, { integrationTip: await integrationTip() }),
                  gate: sendBack.role,
                  itemTip: failedTip,
                  reason,
                },
                "lines",
              );
              await this.#failUnchanged(repoRoot, binder, failed.id, failedTip, build, sendBack.phase, sendBack.role, "send-back", lines);
              setHalt(failed.id, reason);
              halts.push(record);
              emit(event);
            } else {
              emit(buildEvent(undefined, build));
              if (BUILD_HALT_STATUSES.includes(build.status)) await recordBuildHalt(failed.id, build);
              else sentBackChecks.set(failed.id, build.worker?.checks.map((check) => ({ ...check, purpose: "floor" as const })) ?? []);
            }
            // A built item merges in the next wave, where the merge-time gates review it.
            continue;
          }
          // A send-back the prompt did not offer stops as Defer does.
          if (answer === "defer" || answer === "send-back") {
            return report(stopResult(binder, { stop: "failed-deferred", item: failed.id }, { integrationWorktree, waves }));
          }
          if (answer !== "accept") return unhandledAnswer(answer);
          const discovered = await this.#discoverFloorChecks(
            ctx,
            repoRoot,
            binder,
            failed,
            owner.id,
            "recover-committed",
            announceFloorReuse,
          );
          if (!discovered.ok) {
            // The item keeps its failed ref, so the next run puts it to the human again.
            const reason = await recordDiscoveryHalt(failed.id, discovered.stop, { phase: "accept", failedRef: true });
            setHalt(failed.id, reason);
            return report(stopResult(binder, { stop: "discovery-halted", reason }, { integrationWorktree, waves }));
          }
          const checks = discovered.value;
          if ((await deriveItemGitState(repoRoot, binder, failed.id)).state !== "failed") {
            throw new Error("Hatch failed item changed during human-accept floor discovery");
          }
          // A spent gate's counted verdict on these exact files, which a passing fresh review overrides only by this Accept (F43).
          const prior = "records" in attempts ? spentConcerns(attempts, { tree: failedTree, commits: await holding(failedTip, failedTree) }, await integrationTip()).at(-1) : undefined;
          const anchor = await this.#waves.start(binder, waveNumber, integrationWorktree, lease);
          const integrated = await this.#integrations.integrate(
            ctx,
            binder,
            failed.id,
            integrationWorktree,
            lease,
            checks,
            { manager: this.#processes, owner },
            {
              // The human's answer is no phase's time.
              authorize: (findings) => untimed(async () => {
                const details = findings.length > 0
                  ? findings.map((finding) =>
                      `[${finding.severity}] ${finding.code}${finding.path ? ` — ${finding.path}${finding.line ? `:${finding.line}` : ""}` : ""}: ${finding.message}`,
                    ).join("\n")
                  : "Fresh acceptance and safety review now pass; record why this failed checkpoint is being accepted.";
                // Safety must pass to reach here; an acceptance cap disagrees only when no acceptance finding remains.
                const over = prior && (prior.role === "safety-gate" || findings.length === 0) ? prior : undefined;
                const head = !over ? "" : `The ${GATE_NAMES[over.role]} gate judged these exact files (${shortSha(failedTip)}) with concerns at attempt ${over.attempt} of ${GATE_ATTEMPT_CAPS[gateFileFor(over.role)]}: ` +
                  `${over.findings.map((finding) => finding.code).join(", ")}. The fresh ${GATE_NAMES[over.role]} review passed them and disagrees with that verdict; landing them is your call, and the merge commit records it.\n\n`;
                const confirmed = await ctx.ui.confirm(
                  `Accept exact findings for '${failed.id}'?`,
                  head + details,
                );
                if (!confirmed) return undefined;
                const reason = await ctx.ui.input(
                  "Human acceptance reason",
                  "Why is accepting this exact gap appropriate?",
                );
                const accepted = over?.findings.map((finding) => `spent-cap-overridden ${over.role} ${over.attempt}/${GATE_ATTEMPT_CAPS[gateFileFor(over.role)]} ${finding.code}${finding.path ? `@${finding.path}${finding.line ? `:${finding.line}` : ""}` : ""}`);
                return reason?.trim() ? { reason, accepted } : undefined;
              }),
            },
          );
          // The accept-time review is one more verdict on the item's spec: it goes in the
          // ledger with phase accept, and, like a merge-time record, never throws.
          await this.#recordReview(repoRoot, binder, integrated, "accept", { emit, wave: waveNumber });
          openWave(waveNumber);
          if (integrated.status === "integrated") landItem(failed.id, waveNumber, Boolean(integrated.accepted));
          const waveResult: HatchDeliveryWave = {
            wave: waveNumber,
            items: [failed.id],
            builds: [],
            integrations: [integrated],
          };
          waves.push(waveResult);
          const finalization = await this.#waves.finish(
            ctx,
            anchor,
            integrationWorktree,
            lease,
            [integrated],
            checks,
            { manager: this.#processes, owner },
          );
          waveResult.finalization = finalization;
          if (integrated.status !== "integrated") {
            // Accept did not land the item: the human declined at the confirm or reason
            // prompt, or the accepted integration itself failed. The item keeps its failed
            // ref, and the run stops naming why.
            const reason = integrationHaltReason(integrated);
            setHalt(failed.id, reason);
            // Its record is written alone beside the `failed` that stands (decision 6a),
            // except for the human's own decline, which says nothing new about the item and
            // would overwrite the record of why it failed.
            const halt = await mergeHaltOf(
              integrated,
              { status: "failed", failedRef: true, phase: "accept" },
              { reason, nextStepText: hostVerdictNextStep(binder, "failed", integrated.safetyVerification, integrated.verification), wave: waveNumber },
            );
            const declined = halt.kind === "host-verdict" && halt.findings.some(({ code }) => code === "accept-declined");
            const { record, event } = await recordHalt(halt, declined ? "map" : "write");
            halts.push(record);
            emit(event);
          }
          const acceptLanded = integrated.status === "integrated" && finalization.status === "passed";
          await closeWave({
            wave: waveNumber,
            status: finalization.status,
            next: acceptLanded ? { leftFailed: false } : "stop",
          });
          if (!acceptLanded) {
            return report(stopResult(binder, { stop: "accept-not-landed", item: failed.id }, { integrationWorktree, waves }));
          }
          landedThisRun.push(failed.id);
          waveNumber += 1;
          continue;
        }
        if (action.kind === "stop-deferred") {
          return report(stopResult(binder, { stop: "deferred", snapshot }, { integrationWorktree, waves }));
        }
        if (action.kind === "stop-stuck") {
          return report(stopResult(binder, { stop: "stuck" }, { integrationWorktree, waves }));
        }
        // Every other kind returned or continued above; a kind with no branch fails typecheck here.
        const wave: Extract<PassAction, { kind: "build-wave" }> = action;
        const ready = activeItems.filter((item) => wave.frontier.includes(item.id));
        const batch = collisionBatch(ready);
        const waveMates = batch.map((waveItem) => waveItem.id);
        // One host ledger per wave: every build's host phase records what it
        // authored for its own item, so a wave-mate's worker is not blamed for
        // this host's mid-wave branch, ref, and worktree writes.
        const ledger = new WaveHostLedger(repoRoot, binder);
        emit({ kind: "wave-started", wave: waveNumber, items: waveMates });
        // Every item this wave lands: a merge, a kickback that lands, or an item already done.
        const landed = openWave(waveNumber);
        const builds = await mapWithConcurrencyLimit(
          batch,
          MAX_PARALLEL_BUILDS,
          (item) =>
            this.#builds
              .runWithLease(ctx, binder, item.id, lease, owner, waveMates, ledger, {
                onFloorListReused: (event) => announceFloorReuse({ ...event, wave: waveNumber }),
              })
              // Reported as each build settles, not at the wave barrier, so a long wave shows motion.
              .then((build) => {
                emit(buildEvent(waveNumber, build));
                return build;
              }),
          // A whole-run error from one build aborts its in-flight mates through ctx.signal.
          waveBarrier,
        );
        const waveResult: HatchDeliveryWave = {
          wave: waveNumber,
          items: batch.map((item) => item.id),
          builds,
          integrations: [],
        };
        waves.push(waveResult);
        // Each item's own build decides that item. A halted build writes no ref and is
        // set aside for the rest of this run; its dependents stall because it has no done
        // ref. The wave-mates that built still merge, serially, in batch order.
        const pairs = batch.map((item, index) => ({ item, build: builds[index] }));
        for (const { item, build } of pairs) {
          if (BUILD_HALT_STATUSES.includes(build.status)) await recordBuildHalt(item.id, build);
        }
        // A failed build holds a failed ref, so the next pass asks the human about it.
        const buildFailed = pairs.some(({ build }) => build.status === "failed");
        const mergeable = pairs.filter(({ build }) => !BUILD_HALT_STATUSES.includes(build.status));
        if (mergeable.length === 0) {
          await closeWave({
            wave: waveNumber,
            status: "nothing-to-merge",
            next: { leftFailed: buildFailed },
          });
          continue;
        }
        // The anchor is written only when a merge follows: a started wave that never
        // finishes leaves an anchor the pending-wave recovery cannot resolve.
        const anchor = await this.#waves.start(
          binder,
          waveNumber,
          integrationWorktree,
          lease,
        );
        // Post-wave checks come only from items that are on the tip at the end of the wave.
        // A check proposed by an item that failed its merge-time review describes code that
        // never landed; running it would roll back the wave-mates that did.
        const itemChecks = new Map<string, HatchCheckPlanEntry[]>();
        let integrationFailed = false;
        // Items whose merge-time review drew a gate's counted concern, kicked back after
        // the pass so no wave-mate's merge waits on another item's worker.
        const kickbacks: { item: DeliveryItem; role: HatchGateRole; ledgerError?: string; first: HatchIntegrationResult }[] = [];
        // A landed item recovered on its stored list ran no worker, and its list must still
        // reach the post-wave floor, or a wave-mate that breaks its command goes unseen.
        const landWithFloor = async (item: DeliveryItem, accepted: boolean): Promise<void> => {
          if (!itemChecks.get(item.id)?.length) {
            itemChecks.set(item.id, (await this.#reusedFloorChecks(repoRoot, binder, item.id, announceFloorReuse, waveNumber)) ?? []);
          }
          landItem(item.id, waveNumber, accepted);
        };
        for (const { item, build } of mergeable) {
          itemChecks.set(item.id, build.worker?.checks.map((check) => ({
            ...check,
            purpose: "floor" as const,
          })) ?? sentBackChecks.get(item.id) ?? []);
          let state = await deriveItemGitState(repoRoot, binder, item.id);
          if (state.state === "done") {
            await landWithFloor(item, Boolean(state.refs.accepted));
            continue;
          }
          let recovery: HatchBuildItemResult | undefined;
          if (state.state === "merged-unmarked") {
            // Serial recovery after the wave barrier: nothing is building concurrently,
            // so only this item's own worktree may churn.
            recovery = await this.#builds.runWithLease(ctx, binder, item.id, lease, owner, [item.id], undefined, {
              onFloorListReused: (event) => announceFloorReuse({ ...event, wave: waveNumber }),
            });
            state = await deriveItemGitState(repoRoot, binder, item.id);
            if (state.state === "done") {
              await landWithFloor(item, Boolean(state.refs.accepted));
              continue;
            }
          }
          if (state.state !== "built") {
            // A recovery that halted names its own cause, as a halted build does; the
            // generic line is for a state no recovery explains.
            const recovered = recovery && BUILD_HALT_STATUSES.includes(recovery.status) ? recovery : undefined;
            const reason = recovered
              ? buildHaltReason(recovered)
              : `Item '${item.id}' is not in a serially mergeable built state.`;
            deferred.set(item.id, { status: state.state, message: reason });
            const nextStepText = hostVerdictNextStep(binder, "kept", recovered?.finalization?.verification) ??
              (recovered?.failure ? workerFailureNextStep(binder, recovered.failure, "kept") : undefined);
            const tip = await integrationTip();
            const { record } = await recordHalt(
              {
                ...(recovered
                  ? haltOfBuild(recovered, { integrationTip: tip })
                  : {
                      binder,
                      item: item.id,
                      kind: "host-verdict" as const,
                      gate: null,
                      attempt: null,
                      findings: [{ severity: "major" as const, code: "not-mergeable", path: null, line: null }],
                      nextStep: "fix-and-rerun" as const,
                      requiredCheckId: null,
                      itemTip: state.itemTip ?? null,
                      integrationTip: tip,
                      specDigest: await this.#specDigest(repoRoot, binder, item.id).catch(() => null),
                    }),
                phase: "merge",
                status: state.state,
                reason,
                ...(nextStepText ? { nextStepText } : {}),
              },
            );
            halts.push(record);
            // Should that state be failed, the next pass's prompt names this run's reason.
            setHalt(item.id, reason);
            continue;
          }
          // A built tip a spent gate judged with a counted concern (a crash before the kickback
          // wrote `failed`) is not reviewed again at merge (F43, ruling (b)): only Accept re-judges it.
          const read = await this.#itemAttempts(repoRoot, binder, item.id);
          const tip = state.itemTip ?? "";
          const spent = "records" in read ? spentConcerns(read, { tree: await git(repoRoot, ["rev-parse", `${tip}^{tree}`]), commits: [tip] }, await integrationTip()).at(-1) : undefined;
          if (spent) {
            const reason = `Item '${item.id}' was not reviewed again: its tip ${shortSha(tip)} holds the files the ${GATE_NAMES[spent.role]} gate judged with concerns at attempt ${spent.attempt} of ${GATE_ATTEMPT_CAPS[gateFileFor(spent.role)]} ` +
              `(${spent.phase}, ${spent.findings.map((finding) => finding.code).join(", ")}). Those concerns stand, so ${shortSha(tip)} is marked failed. Commit a fix, choose Send back to the worker once if the prompt offers it, or choose Accept to have these exact files reviewed again as your decision.`;
            const { record, event, lines } = await recordHalt({ ...(await spentCapHalt(item.id, tip, spent, reason, "built")), phase: "merge", reason, wave: waveNumber }, "lines");
            await this.#markIntegrationFailed(repoRoot, binder, item.id, tip, lines);
            setHalt(item.id, reason, { role: spent.role, phase: spent.phase });
            halts.push(record);
            emit(event);
            integrationFailed = true;
            continue;
          }
          let checks: HatchCheckPlanEntry[] = itemChecks.get(item.id) ?? [];
          if (checks.length === 0) {
            checks = (await this.#reusedFloorChecks(repoRoot, binder, item.id, announceFloorReuse, waveNumber)) ?? [];
            itemChecks.set(item.id, checks);
          }
          if (checks.length === 0) {
            const discovery = floorFromDiscovery(await this.#discoveryWorker(ctx, repoRoot, binder, item, owner.id, "recover-committed"));
            if (!discovery.ok) {
              // Deferred with its built ref kept: a later run discovers its floor again.
              await recordDiscoveryHalt(item.id, discovery.stop, { phase: "merge", failedRef: false, wave: waveNumber });
              continue;
            }
            checks = discovery.value;
            itemChecks.set(item.id, checks);
          }
          const integrated = await this.#integrations.integrate(
            ctx,
            binder,
            item.id,
            integrationWorktree,
            lease,
            checks,
            { manager: this.#processes, owner },
          );
          waveResult.integrations.push(integrated);
          const concern = await this.#mergeConcern(repoRoot, binder, integrated, { emit, wave: waveNumber });
          if (integrated.status === "integrated") {
            landItem(item.id, waveNumber, Boolean(integrated.accepted));
          } else if (concern) {
            // A gate concern, not a failed check: the item keeps its built ref until
            // its kickback runs, and no failed ref is written while budget remains.
            kickbacks.push({ item, role: concern.role, ledgerError: concern.ledgerError, first: integrated });
            kickedBack.add(item.id);
          } else {
            // The documented halt shape for a merge-time review failure: the committed
            // item branch plus a failed ref at its tip, with built gone. That routes the
            // item to the orchestrator's own fix/accept/defer prompt instead of leaving
            // it built, where every later run would re-integrate it and fail the same way.
            // The rest of the wave keeps merging: only this item halts.
            // The item now holds a failed ref and waits for the human: "failed", never
            // the integration's retry, since nothing retries it. Its record rides the
            // transaction that swaps built for failed (decision 2a).
            const reason = integrationHaltReason(integrated);
            const { record, event, lines } = await recordHalt(
              await mergeHaltOf(
                integrated,
                { status: "failed", failedRef: true, phase: "merge" },
                { reason, nextStepText: hostVerdictNextStep(binder, "failed", integrated.safetyVerification, integrated.verification), wave: waveNumber },
              ),
              "lines",
            );
            await this.#markIntegrationFailed(repoRoot, binder, item.id, integrated.itemTip, lines);
            setHalt(item.id, reason);
            halts.push(record);
            emit(event);
            integrationFailed = true;
          }
        }
        // A kickback that ended `failed`, mapped as a merge halt from what #kickBack returns.
        // #kickBack maps it before its `failed` write, for the record's lines, and the
        // outcome is mapped again below for `halts` and the event.
        const failedKickbackHalt = async (item: string, fail: Parameters<KickbackHaltLines>[0]) => {
          const ledger = await this.#itemAttempts(repoRoot, binder, item);
          return mergeHaltOf(
            fail.integration,
            {
              status: "failed",
              failedRef: true,
              phase: "merge",
              checkFailure: fail.checkFailure,
              // With no rebuild, #kickBack's ledger-cap halt: the gate whose cap it found spent.
              ...(fail.build
                ? { rebuild: { build: fail.build, ...(fail.gate ? { capGate: fail.gate.role } : {}) } }
                : fail.gate ? { capGate: fail.gate.role } : {}),
            },
            {
              reason: withAttempts(fail.reason, "records" in ledger ? ledger.records : []),
              nextStepText: hostVerdictNextStep(binder, "failed", fail.integration.safetyVerification, fail.integration.verification),
              wave: waveNumber,
            },
          );
        };
        for (const kickback of kickbacks) {
          const { item } = kickback;
          const outcome = await this.#kickBack({
            ctx,
            repoRoot,
            binder,
            item,
            lease,
            owner,
            integrationWorktree,
            wave: waveNumber,
            first: kickback.first,
            role: kickback.role,
            ledgerError: kickback.ledgerError,
            checks: itemChecks.get(item.id) ?? [],
            emit,
            haltLines: async (fail) => {
              try {
                let lines: string[] = [];
                const { sinkError } = await recordItemHalt(await failedKickbackHalt(item.id, fail), async (kept) => {
                  lines = await this.#haltStore.lines(repoRoot, kept);
                });
                return sinkError !== undefined ? { lines: [], error: sinkError } : { lines };
              } catch (error) {
                return { lines: [], error: error instanceof Error ? error.message : String(error) };
              }
            },
          });
          // One integration entry per item: the wave's failedItems derives from every
          // entry that did not integrate, so the earlier retry gives way to the final result.
          // A deferred kickback holds no ref and is set aside as a blocked build is, which
          // never has an entry, so its entry is dropped and the wave is not rolled back.
          const entry = waveResult.integrations.indexOf(kickback.first);
          if (outcome.status === "deferred") waveResult.integrations.splice(entry, 1);
          else waveResult.integrations[entry] = outcome.integration;
          if (outcome.status === "integrated") {
            itemChecks.set(item.id, outcome.checks);
            landItem(item.id, waveNumber, Boolean(outcome.integration.accepted));
            continue;
          }
          // The prompt lists the attempts itself; the result and the event carry them
          // after the reason.
          const ledger = await this.#itemAttempts(repoRoot, binder, item.id);
          const reason = withAttempts(outcome.reason, "records" in ledger ? ledger.records : []);
          if (outcome.status === "failed") {
            setHalt(item.id, outcome.reason, outcome.gate);
            if (outcome.haltUnrecorded !== undefined) {
              emit({ kind: "item-halt-unrecorded", wave: waveNumber, item: item.id, error: outcome.haltUnrecorded });
            }
            // The record rode #kickBack's `failed` write, except after a failed rebuild, whose
            // finalizer wrote `failed` with a phase-build record: that one is written again
            // here, alone, at phase `merge` (design 1.2 row 12).
            const { record, event } = await recordHalt(
              await failedKickbackHalt(item.id, outcome),
              outcome.build?.status === "failed" ? "write" : "map",
            );
            halts.push(record);
            emit(event);
            integrationFailed = true;
          } else {
            deferred.set(item.id, { status: outcome.buildStatus, message: reason });
            // The rebuild's build wrote its record at phase `build`; it is written again
            // here, alone, at phase `merge` (design 1.2 row 13).
            const { record, event } = await recordHalt(await mergeHaltOf(
              outcome.integration,
              {
                status: outcome.buildStatus,
                failedRef: false,
                phase: "merge",
                checkFailure: outcome.checkFailure,
                rebuild: { verification: outcome.verification, workerBlocked: outcome.nextStep !== undefined, build: outcome.build },
              },
              {
                reason,
                nextStepText: hostVerdictNextStep(binder, "kept", outcome.verification) ??
                  outcome.nextStep ??
                  (outcome.build.failure ? workerFailureNextStep(binder, outcome.build.failure, "kept") : undefined),
                wave: waveNumber,
              },
            ), "write");
            halts.push(record);
            emit(event);
          }
        }
        const waveChecks = batch.flatMap((item) =>
          landed.has(item.id) ? itemChecks.get(item.id) ?? [] : [],
        );
        const waveFinalization = await this.#waves.finish(
          ctx,
          anchor,
          integrationWorktree,
          lease,
          waveResult.integrations,
          waveChecks,
          { manager: this.#processes, owner },
        );
        waveResult.finalization = waveFinalization;
        const landedAny = waveResult.integrations.some((value) => value.status === "integrated");
        // A rollback stops the run unless it undid nothing: no merge landed and the
        // failures were merge-time ones, which the next pass puts to the human.
        const waveStops = waveFinalization.status === "rolled-back" && (landedAny || !integrationFailed);
        await closeWave({
          wave: waveNumber,
          status: waveFinalization.status,
          next: waveStops ? "stop" : { leftFailed: integrationFailed || buildFailed },
        });
        if (waveStops) {
          return report(stopResult(binder, { stop: "wave-rolled-back" }, { integrationWorktree, waves }));
        }
        landedThisRun.push(...landed);
        // A merge-time failure is not a stop by itself: the next pass finds the item
        // failed and asks the human (or, with no host to ask, blocks naming it).
        // Every merge pass progresses: a batch with nothing to merge has just deferred every
        // item, and each mergeable item either lands, is deferred, or is marked failed.
        waveNumber += 1;
      }
      throw new Error("Hatch delivery exceeded its deterministic orchestration bound");
    } catch (error) {
      if (keptByClear.length === 0) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error([message, ...keptByClear.map(keptReport)].join("\n"), { cause: error });
    } finally {
      try {
        await this.#processes.stopOwner(owner);
      } finally {
        await this.#locks.release(lease);
      }
    }
  }
}
