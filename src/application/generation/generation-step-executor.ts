import { createHash } from "node:crypto";

import { z } from "zod";

import {
  appProcessPids,
  primaryAppPid
} from "../../domain/app-process.js";
import {
  GenerationSessionSchema,
  GenerationInFlightSchema,
  expandProposedStepVariables,
  hashGenerationConfirmationEvidence,
  isGenerationConfirmationExpired,
  type GenerationInFlight,
  type GenerationSession,
  type PendingConfirmation
} from "../../domain/generation.js";
import {
  ExpectSchema,
  JourneyStepSchema,
  type Expectation,
  type JourneyStep
} from "../../domain/journey.js";
import type { LayoutElement } from "../../domain/layout.js";
import { uiBackendIdAsSelection } from "../../domain/ui-backend.js";
import type { DisplayViewport } from "../../domain/geometry.js";
import { assessWindowHierarchy } from "../../domain/window-hierarchy.js";
import {
  ProposedStepSchema,
  hashProposedStep,
  type ProposedStep
} from "../../domain/proposed-step.js";
import {
  RuntimeSnapshotSchema,
  hashRuntimeSnapshot,
  type RuntimeSnapshot
} from "../../domain/runtime-snapshot.js";
import type { Clock } from "../../ports/clock.js";
import type {
  RuntimeSessionOpener
} from "../../ports/runtime-backend.js";
import type {
  RuntimeSessionPortViews,
  RuntimeSessionPortViewsFactory
} from "../../ports/runtime-session-ports.js";
import type { GenerationSessionStore } from "../../ports/generation-session-store.js";
import type {
  CaptureUiSnapshotOptions,
  UiSnapshot,
  UiSnapshotProvider
} from "../../ports/ui-snapshot.js";
import {
  isKnownSystemPackage,
  isSystemScenario
} from "../../domain/system-app-profiles.js";
import type { ExternalStep } from "../../domain/journey.js";
import type { ExternalFlowResolution } from "../journey/external-flow-resolver.js";
import { ExpectationEvaluator } from "../assertion/expectation-evaluator.js";
import {
  GuardedExpectationObservations,
  settledExpectationForeground
} from "../assertion/guarded-expectation.js";
import { LogcatCollector } from "../collector/logcat-collector.js";
import { logcatStopFailed } from "../collector/logcat-stop.js";
import { resolveActionTarget } from "../interaction/action-target.js";
import { ActionExecutor, type ActionTarget } from "../interaction/action-executor.js";
import { ScrollToExecutor } from "../interaction/scroll-to-executor.js";
import {
  BridgeRunner,
  ExternalStepRunner,
  idleTimeoutDetails
} from "../interaction/external-step-runner.js";
import { resolveLocator } from "../locator/locator-resolver.js";
import {
  IdleWaiter,
  type IdleConfig
} from "../wait/idle-waiter.js";
import { deviceIdentityResolver } from "../wait/idle-profiles.js";
import { withIdleAdvice } from "../wait/idle-advice.js";
import {
  summarizeProposedStep
} from "./generation-confirmation-service.js";
import { GenerationOperationError } from "./generation-starter.js";
import type { SnapshotReobservationGuard } from "./runtime-observer.js";
import type {
  CollectedRuntimeState,
  RuntimeObservation
} from "./runtime-observer.js";
import { RiskEvaluator } from "./risk-evaluator.js";
import {
  hasExactlyOneEnabledFocusedElement
} from "./focused-input.js";
import { closeUiSnapshotProvider } from "../ui/ui-snapshot-lifecycle.js";
import { uiStabilityProbe } from "../ui/ui-stability-probe.js";
import { uiBackendMismatchMessage } from "./binding-mismatch.js";
import { expectationHoldsOnScreen } from "../assertion/expectation-evaluator.js";
import { bindExpectationEvidence } from "./proposed-step-validator.js";

export type GenerationCandidateSource = "planner" | "manualOverride";

export interface GenerationStepExecutionInput {
  generationId: string;
  proposal: ProposedStep;
  snapshot: RuntimeSnapshot;
  source: GenerationCandidateSource;
  signal?: AbortSignal | undefined;
}

export interface GenerationStepFailure {
  code: string;
  message: string;
  details?: unknown;
}

export interface GenerationStepTiming {
  freshnessCheckMs: number;
  evidenceSetupMs: number;
  logcatStartMs: number;
  preActionObservationMs: number;
  actionExecutionMs: number;
  idleWaitMs: number;
  postActionObservationMs: number;
  expectationMs: number;
  logcatStopMs: number;
  totalMs: number;
  nextObservationMs?: number | undefined;
}

export type GenerationStepExecutionResult =
  | {
      status: "succeeded";
      step: JourneyStep;
      timing?: GenerationStepTiming | undefined;
      nextObservation?: RuntimeObservation | undefined;
      nextObservationFailure?: GenerationStepFailure | undefined;
    }
  | {
      status: "failed";
      failure: GenerationStepFailure;
      timing?: GenerationStepTiming | undefined;
    }
  | {
      status: "cancelled";
      failure: GenerationStepFailure;
      timing?: GenerationStepTiming | undefined;
    };

export interface GenerationExpectationAmendmentInput {
  generationId: string;
  expect: Expectation;
  signal?: AbortSignal | undefined;
}

export type GenerationExpectationAmendmentResult =
  | {
      status: "succeeded";
      step: JourneyStep;
      source: GenerationCandidateSource;
      amendmentId: string;
      nextObservation?: RuntimeObservation | undefined;
      nextObservationFailure?: GenerationStepFailure | undefined;
    }
  | { status: "failed"; failure: GenerationStepFailure; amendmentId: string }
  | { status: "cancelled"; failure: GenerationStepFailure };

/**
 * Expectation failures that Core reports only after the action, idle wait,
 * and post-action observation succeeded, so the device already shows the
 * action's result.
 */
export const AMENDABLE_EXPECTATION_FAILURES: ReadonlySet<string> = new Set([
  "EXPECT_ACTIVITY_FAILED",
  "EXPECT_ELEMENT_FAILED",
  "EXPECT_LOGCAT_FAILED",
  "EXPECT_LOGCAT_AMBIGUOUS"
]);

const StepAttemptResultSchema = z.looseObject({
  stepIndex: z.number().int().nonnegative(),
  proposalHash: z.string(),
  snapshotHash: z.string(),
  attemptId: z.string(),
  source: z.enum(["planner", "manualOverride"]),
  proposalEvidence: z.strictObject({ path: z.string(), sha256: z.string() }),
  snapshotEvidence: z.strictObject({ path: z.string(), sha256: z.string() }),
  outcome: z.looseObject({
    status: z.enum(["succeeded", "failed", "cancelled"]),
    failure: z.looseObject({ code: z.string() }).optional()
  })
});

function amendmentUnavailable(message: string): never {
  throw new GenerationOperationError("RECOVERY_REQUIRED", message);
}

export interface GenerationStepExecutorDependencies {
  store: Pick<
    GenerationSessionStore,
    | "read"
    | "readEvidence"
    | "beginStep"
    | "completeStep"
    | "amendStep"
    | "update"
    | "writeEvidence"
    | "writeTextEvidence"
  >;
  freshnessGuard?: Pick<SnapshotReobservationGuard, "assertFresh"> | undefined;
  createFreshnessGuard?: ((
    uiSnapshotProvider: UiSnapshotProvider,
    views: RuntimeSessionPortViews
  ) => Pick<SnapshotReobservationGuard, "assertFresh">) | undefined;
  views?: RuntimeSessionPortViews | undefined;
  sessions?: RuntimeSessionOpener | undefined;
  sessionPorts?: RuntimeSessionPortViewsFactory | undefined;
  uiSnapshotProvider?: UiSnapshotProvider | undefined;
  uiCacheEnabled?: boolean | undefined;
  clock: Clock;
  idle: IdleConfig;
  now: () => Date;
  generateAttemptId: () => string;
  projectRoot: string;
  externalFlowResolver?: {
    resolve: (input: {
      projectRoot: string;
      name: string;
    }) => Promise<ExternalFlowResolution>;
  } | undefined;
  clearApprovedConfirmation: (
    generationId: string,
    challenge: PendingConfirmation
  ) => Promise<void>;
  observeNext?: (input: {
    generationId: string;
    runtime: CollectedRuntimeState;
    signal?: AbortSignal | undefined;
  }) => Promise<RuntimeObservation>;
}

interface LiveRuntime {
  foregroundPackageName: string;
  activity: string;
  pid: number;
  pids: readonly number[];
  layout: readonly LayoutElement[];
  viewport: DisplayViewport;
  uiSnapshot: Pick<
    UiSnapshot,
    "observationId" | "capturedAt" | "durationMs" | "backend" | "viewport"
  >;
  windowHierarchy: ReturnType<typeof assessWindowHierarchy>;
}

class StepCancelledError extends Error {
  public override readonly name = "StepCancelledError";
}

function cancellation(): GenerationStepExecutionResult {
  return {
    status: "cancelled",
    failure: {
      code: "RECOVERY_REQUIRED",
      message: "Step was cancelled"
    }
  };
}

function isCancelled(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (isCancelled(signal)) {
    throw new StepCancelledError("Step was cancelled");
  }
}

function executionPath(
  inFlight: GenerationInFlight,
  suffix: string
): string {
  return `evidence/steps/${String(inFlight.stepIndex)}-${
    inFlight.attemptId
  }/${suffix}`;
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalEvidenceBytes(value: unknown): Buffer {
  const canonicalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonicalize);
    if (input !== null && typeof input === "object") {
      return Object.fromEntries(
        Object.keys(input)
          .sort((left, right) => left.localeCompare(right))
          .map((key) => [
            key,
            canonicalize((input as Record<string, unknown>)[key])
          ])
      );
    }
    return input;
  };
  return Buffer.from(`${JSON.stringify(canonicalize(value), null, 2)}\n`);
}

function asFailure(error: unknown): GenerationStepFailure {
  if (
    error !== null
    && typeof error === "object"
    && "code" in error
    && typeof error.code === "string"
  ) {
    return {
      code: error.code,
      message: error instanceof Error ? error.message : error.code,
      ...("details" in error ? { details: error.details } : {})
    };
  }
  return {
    code: "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : "Unknown step failure"
  };
}

function fail(code: string, message: string, details?: unknown): never {
  throw Object.assign(
    new Error(message),
    { code, ...(details === undefined ? {} : { details }) }
  );
}

function sameSession(
  left: GenerationSession,
  right: GenerationSession
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function exactApprovedChallenge(
  session: GenerationSession,
  proposal: ProposedStep,
  snapshot: RuntimeSnapshot,
  source: GenerationCandidateSource,
  now: Date
): PendingConfirmation {
  const challenge = session.pendingConfirmation;
  if (
    challenge === null
    || challenge.status !== "approved"
    || session.revision !== proposal.binding.baseRevision + 2
    || challenge.stepIndex !== session.candidateSteps.length
    || challenge.proposalHash !== hashProposedStep(proposal)
    || challenge.snapshotHash !== hashRuntimeSnapshot(snapshot)
    || challenge.snapshotHash !== proposal.binding.snapshotHash
    || challenge.evidenceHash !== hashGenerationConfirmationEvidence({
      version: 1,
      proposal,
      snapshot,
      source
    })
    || challenge.actionSummary !== summarizeProposedStep(proposal)
    || isGenerationConfirmationExpired(challenge, now)
  ) {
    throw new GenerationOperationError(
      "RISK_CONFIRMATION_REQUIRED",
      "An exact non-expired approved confirmation is required"
    );
  }
  return challenge;
}

function isBoundApprovedChallenge(
  challenge: PendingConfirmation | null,
  session: GenerationSession,
  proposal: ProposedStep,
  snapshot: RuntimeSnapshot
): challenge is PendingConfirmation {
  return challenge !== null
    && challenge.status === "approved"
    && challenge.stepIndex === session.candidateSteps.length
    && challenge.proposalHash === hashProposedStep(proposal)
    && challenge.snapshotHash === hashRuntimeSnapshot(snapshot)
    && challenge.snapshotHash === proposal.binding.snapshotHash
    && challenge.actionSummary === summarizeProposedStep(proposal);
}

function assertBaseAuthorization(
  session: GenerationSession,
  proposal: ProposedStep,
  snapshot: RuntimeSnapshot
): void {
  if (
    session.id !== proposal.binding.generationId
    || session.id !== snapshot.generationId
    || proposal.binding.generationId !== snapshot.generationId
    || proposal.binding.baseRevision !== snapshot.baseRevision
    || proposal.binding.snapshotHash !== hashRuntimeSnapshot(snapshot)
    || proposal.binding.snapshotHash !== session.bindings.snapshotHash
    || snapshot.expectedPackageName !== session.target.packageName
    || snapshot.deviceSerial !== session.target.deviceSerial
    || snapshot.activity !== proposal.activity.before
    || session.state !== "active"
    || session.inFlight !== null
    || session.verification.status !== "notRun"
    || session.publication.status !== "notRun"
  ) {
    throw new GenerationOperationError(
      "SNAPSHOT_STALE",
      "Proposal is not bound to the authoritative generation snapshot"
    );
  }
}

function executableStep(
  proposal: ProposedStep,
  variables: GenerationSession["variables"],
  after: string,
  extra?: Record<string, unknown>
): JourneyStep {
  const expanded = expandProposedStepVariables(proposal, variables);
  const action = Object.fromEntries(
    Object.entries(expanded).filter(
      ([key]) => key !== "binding" && key !== "activity" && key !== "flow"
    )
  );
  return JourneyStepSchema.parse({
    ...action,
    ...(extra === undefined ? {} : extra),
    activity: {
      before: expanded.activity.before,
      after
    }
  });
}

function requireTarget(
  layout: readonly LayoutElement[],
  step: JourneyStep,
  viewport: DisplayViewport
): ActionTarget | undefined {
  if (
    (
      step.action !== "click"
      && step.action !== "longClick"
      && step.action !== "swipe"
    )
    || step.locator === undefined
  ) {
    return undefined;
  }
  const resolution = resolveActionTarget(
    layout,
    step.action,
    step.locator,
    viewport,
    step.action === "swipe" ? undefined : step.touchPolicy
  );
  if (resolution.status !== "found") {
    fail(resolution.code, resolution.message);
  }
  return resolution.target;
}

function requireBridgeTrigger(
  layout: readonly LayoutElement[],
  step: Extract<JourneyStep, { action: "bridge" }>,
  viewport: DisplayViewport
): ActionTarget {
  const resolution = resolveLocator(layout, step.triggerLocator, {
    requiredCapability: "clickable",
    viewport
  });
  if (resolution.status !== "found") {
    fail(resolution.code, resolution.message);
  }
  if (resolution.element.clickable !== true) {
    fail("ACTION_FAILED", "bridge trigger target is not clickable");
  }
  return {
    point: resolution.point,
    ...(resolution.element.bounds === undefined
      ? {}
      : { bounds: resolution.element.bounds })
  };
}

export class GenerationStepExecutor {
  private readonly riskEvaluator = new RiskEvaluator();
  private currentViewport: DisplayViewport | undefined;
  private currentUiSnapshot: LiveRuntime["uiSnapshot"] | undefined;

  public constructor(
    private readonly dependencies: GenerationStepExecutorDependencies
  ) {}

  private boundUiSnapshotProvider(): UiSnapshotProvider {
    const uiSnapshotProvider = this.dependencies.uiSnapshotProvider;
    if (uiSnapshotProvider === undefined) {
      throw new Error("Generation UI snapshot provider is not bound");
    }
    return uiSnapshotProvider;
  }

  private boundViews(): RuntimeSessionPortViews {
    const views = this.dependencies.views;
    if (views === undefined) {
      throw new Error("Generation runtime session views are not bound");
    }
    return views;
  }

  private requireCurrentViewport(): DisplayViewport {
    if (this.currentViewport === undefined) {
      throw new Error("Generation UI snapshot viewport is unavailable");
    }
    return this.currentViewport;
  }

  private requireCurrentUiSnapshot(): LiveRuntime["uiSnapshot"] {
    if (this.currentUiSnapshot === undefined) {
      throw new Error("Generation UI snapshot metadata is unavailable");
    }
    return this.currentUiSnapshot;
  }

  private async captureLayout(
    reason: CaptureUiSnapshotOptions["reason"],
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<readonly LayoutElement[]> {
    const uiSnapshotProvider = this.boundUiSnapshotProvider();
    const snapshot = await uiSnapshotProvider.capture({
      reason,
      freshness: "sameMutationEpoch",
      timeoutMs,
      ...(signal === undefined ? {} : { signal })
    });
    this.currentViewport = snapshot.viewport;
    this.currentUiSnapshot = {
      observationId: snapshot.observationId,
      capturedAt: snapshot.capturedAt,
      durationMs: snapshot.durationMs,
      backend: snapshot.backend,
      viewport: snapshot.viewport
    };
    return snapshot.roots;
  }

  /**
   * Runs `run` on an executor bound to one borrowed device session and the
   * session's bound UI backend, or on this executor when it is already bound.
   */
  private async withBoundExecutor<T>(
    generationId: string,
    signal: AbortSignal | undefined,
    run: (executor: GenerationStepExecutor) => Promise<T>
  ): Promise<T> {
    if (this.dependencies.uiSnapshotProvider !== undefined) {
      return run(this);
    }
    if (
      this.dependencies.sessions === undefined
      || this.dependencies.sessionPorts === undefined
      || this.dependencies.createFreshnessGuard === undefined
    ) {
      throw new Error("Generation UI snapshot provider factory is unavailable");
    }
    const session = GenerationSessionSchema.parse(
      await this.dependencies.store.read(generationId)
    );
    const idle = session.idlePolicy === undefined
      ? this.dependencies.idle
      : session.idlePolicy;
    const deviceSession = await this.dependencies.sessions.openSession({
      deviceSerial: session.target.deviceSerial,
      ...(signal === undefined ? {} : { signal })
    });
    try {
      const views = this.dependencies.sessionPorts(deviceSession);
      const boundBackendSelection = uiBackendIdAsSelection(
        session.bindings.uiBackend.id
      );
      const uiSnapshotProvider = await deviceSession.openUiSnapshots({
        timeoutMs: idle.timeoutMs,
        ...(boundBackendSelection === undefined
          ? {}
          : { backend: boundBackendSelection }),
        ...(this.dependencies.uiCacheEnabled === undefined
          ? {}
          : { cacheEnabled: this.dependencies.uiCacheEnabled }),
        ...(signal === undefined ? {} : { signal })
      });
      try {
        return await run(new GenerationStepExecutor({
          ...this.dependencies,
          idle,
          freshnessGuard: this.dependencies.createFreshnessGuard(
            uiSnapshotProvider,
            views
          ),
          views,
          uiSnapshotProvider
        }));
      } finally {
        await closeUiSnapshotProvider(uiSnapshotProvider);
      }
    } finally {
      await deviceSession.close();
    }
  }

  public readonly execute = async (
    input: GenerationStepExecutionInput
  ): Promise<GenerationStepExecutionResult> => {
    if (this.dependencies.uiSnapshotProvider === undefined) {
      return this.withBoundExecutor(
        input.generationId,
        input.signal,
        (executor) => executor.execute(input)
      );
    }
    const freshnessGuard = this.dependencies.freshnessGuard;
    if (freshnessGuard === undefined) {
      throw new Error("Generation freshness guard is unavailable");
    }
    const executionStartedAt = this.dependencies.clock.now();
    const timing: GenerationStepTiming = {
      freshnessCheckMs: 0,
      evidenceSetupMs: 0,
      logcatStartMs: 0,
      preActionObservationMs: 0,
      actionExecutionMs: 0,
      idleWaitMs: 0,
      postActionObservationMs: 0,
      expectationMs: 0,
      logcatStopMs: 0,
      totalMs: 0
    };
    const proposal = ProposedStepSchema.parse(input.proposal);
    const snapshot = RuntimeSnapshotSchema.parse(input.snapshot);
    const source = z.enum(["planner", "manualOverride"]).parse(input.source);
    const session = GenerationSessionSchema.parse(
      await this.dependencies.store.read(input.generationId)
    );
    if (
      JSON.stringify(session.bindings.uiBackend)
        !== JSON.stringify(this.boundUiSnapshotProvider().descriptor)
    ) {
      throw new GenerationOperationError(
        "CONFIG_INVALID",
        uiBackendMismatchMessage(
          session.bindings.uiBackend,
          this.boundUiSnapshotProvider().descriptor
        )
      );
    }
    assertBaseAuthorization(session, proposal, snapshot);
    const risk = this.riskEvaluator.evaluate(
      proposal,
      session.target.interactionPolicy,
      snapshot
    );
    if (risk.effectiveRisk === "forbidden") {
      throw new GenerationOperationError(
        "ACTION_FORBIDDEN",
        `${proposal.action} is forbidden by the Core interaction policy`
      );
    }
    let approved: PendingConfirmation | undefined;
    if (risk.effectiveRisk === "confirmationRequired") {
      try {
        approved = exactApprovedChallenge(
          session,
          proposal,
          snapshot,
          source,
          this.dependencies.now()
        );
      } catch (error) {
        if (isBoundApprovedChallenge(
          session.pendingConfirmation,
          session,
          proposal,
          snapshot
        )) {
          await this.dependencies.clearApprovedConfirmation(
            session.id,
            session.pendingConfirmation
          );
        }
        throw error;
      }
    } else if (
      session.revision !== proposal.binding.baseRevision
      || session.pendingConfirmation !== null
    ) {
      throw new GenerationOperationError(
        "SNAPSHOT_STALE",
        "Safe proposal revision is no longer current"
      );
    }

    const clearApproved = async (): Promise<void> => {
      if (approved !== undefined) {
        await this.dependencies.clearApprovedConfirmation(
          session.id,
          approved
        );
      }
    };
    if (isCancelled(input.signal)) {
      await clearApproved();
      return cancellation();
    }
    let fresh: RuntimeSnapshot;
    try {
      const freshnessStartedAt = this.dependencies.clock.now();
      fresh = await freshnessGuard.assertFresh(
        proposal.binding,
        input.signal,
        approved,
        // A wait proposal has no Locator target; a pure Layout change (a
        // loading indicator that settled between bind and execute) is not
        // a reason to force a re-observe round trip.
        proposal.action === "wait"
          ? { layoutChangeFrom: snapshot }
          : undefined
      );
      timing.freshnessCheckMs = (
        this.dependencies.clock.now() - freshnessStartedAt
      );
    } catch (error) {
      await clearApproved();
      if (isCancelled(input.signal)) {
        return cancellation();
      }
      throw error;
    }
    if (isCancelled(input.signal)) {
      await clearApproved();
      return cancellation();
    }
    if (fresh.foregroundPackageName !== session.target.packageName) {
      await clearApproved();
      throw new GenerationOperationError(
        "PACKAGE_ESCAPE",
        "Fresh foreground package escaped the generation target"
      );
    }
    if (fresh.pid === null) {
      await clearApproved();
      throw new GenerationOperationError(
        "APP_CRASHED",
        "Fresh generation process is not running"
      );
    }
    if (fresh.activity !== proposal.activity.before) {
      await clearApproved();
      throw new GenerationOperationError(
        "SNAPSHOT_STALE",
        "Fresh Activity does not match the accepted proposal"
      );
    }
    const authoritativePid = fresh.pid;

    let inFlight: GenerationInFlight;
    try {
      inFlight = GenerationInFlightSchema.parse({
        stepIndex: session.candidateSteps.length,
        snapshotHash: proposal.binding.snapshotHash,
        proposalHash: hashProposedStep(proposal),
        attemptId: this.dependencies.generateAttemptId(),
        ...(approved === undefined
          ? {}
          : {
              confirmation: {
                challengeId: approved.challengeId,
                approvalMode: approved.approvalMode ?? "localTty"
              }
            })
      });
    } catch (error) {
      await clearApproved();
      throw error;
    }
    if (isCancelled(input.signal)) {
      await clearApproved();
      return cancellation();
    }
    let begun: GenerationSession;
    try {
      begun = await this.dependencies.store.beginStep(
        session.id,
        session.revision,
        inFlight,
        approved
      );
    } catch (error) {
      const latest = GenerationSessionSchema.parse(
        await this.dependencies.store.read(session.id)
      );
      if (JSON.stringify(latest.inFlight) === JSON.stringify(inFlight)) {
        await this.markRecovery(session.id, inFlight);
      } else {
        await clearApproved();
      }
      throw error;
    }
    if (isCancelled(input.signal)) {
      await this.markRecovery(session.id, inFlight);
      return cancellation();
    }
    const proposalEvidencePath = executionPath(inFlight, "proposal.json");
    const snapshotEvidencePath = executionPath(inFlight, "snapshot.json");
    let proposalEvidenceSha256: string;
    let snapshotEvidenceSha256: string;
    try {
      const evidenceStartedAt = this.dependencies.clock.now();
      await this.dependencies.store.writeEvidence(
        session.id,
        proposalEvidencePath,
        proposal
      );
      proposalEvidenceSha256 = sha256(canonicalEvidenceBytes(proposal));
      await this.dependencies.store.writeEvidence(
        session.id,
        snapshotEvidencePath,
        snapshot
      );
      snapshotEvidenceSha256 = sha256(canonicalEvidenceBytes(snapshot));
      timing.evidenceSetupMs = (
        this.dependencies.clock.now() - evidenceStartedAt
      );
    } catch (error) {
      await this.markRecovery(session.id, inFlight);
      throw error;
    }
    if (isCancelled(input.signal)) {
      await this.markRecovery(session.id, inFlight);
      return cancellation();
    }

    const logcat = new LogcatCollector(
      this.boundViews().adb,
      this.dependencies.clock
    );
    let logcatStarted = false;
    let finalStep: JourneyStep | undefined;
    let outcome: GenerationStepExecutionResult | undefined;
    let stableLayout: readonly LayoutElement[] | undefined;
    let postActionRuntime: LiveRuntime | undefined;
    let bridgeEscapedPackageName: string | undefined;
    let bridgeExternalSteps: readonly ExternalStep[] | undefined;
    const stepStartedAt = this.dependencies.clock.now();
    try {
      const preActionStartedAt = this.dependencies.clock.now();
      const preAction = await this.observeLive(
        session,
        authoritativePid,
        proposal.activity.before,
        input.signal,
        // The freshness guard already tolerated a pure Layout change for
        // wait proposals, so the pre-action hash gate must not re-impose
        // it; package, process, and Activity checks above still apply.
        proposal.action === "wait" ? undefined : fresh,
        this.dependencies.idle.timeoutMs,
        this.adoptFreshSnapshotUi(fresh)
      );
      timing.preActionObservationMs = (
        this.dependencies.clock.now() - preActionStartedAt
      );
      throwIfCancelled(input.signal);
      const logcatStartedAt = this.dependencies.clock.now();
      await logcat.start({
        deviceSerial: session.target.deviceSerial,
        pids: preAction.pids,
        ...(input.signal === undefined ? {} : { signal: input.signal })
      });
      timing.logcatStartMs = (
        this.dependencies.clock.now() - logcatStartedAt
      );
      logcatStarted = true;
      throwIfCancelled(input.signal);
      const proposedFlow = proposal.action === "bridge"
        ? proposal.flow
        : undefined;
      const provisional = executableStep(
        proposal,
        session.variables,
        proposal.activity.before
      );
      const actionExecutor = new ActionExecutor(
        this.boundViews().adb,
        session.target.deviceSerial,
        (): void => this.boundUiSnapshotProvider().invalidate?.("beforeAction")
      );
      const idleWaiter = new IdleWaiter(
        uiStabilityProbe(
          this.boundUiSnapshotProvider(),
          this.boundViews().uiStability
        ),
        this.dependencies.clock,
        session.target.deviceSerial,
        session.target.packageName,
        deviceIdentityResolver(this.boundViews().adb, {
          packageName: session.target.packageName,
          deviceSerial: session.target.deviceSerial,
          timeoutMs: this.dependencies.idle.timeoutMs
        })
      );

      if (provisional.action === "scrollTo") {
        const actionStartedAt = this.dependencies.clock.now();
        const scroll = await new ScrollToExecutor({
          uiSnapshotProvider: this.boundUiSnapshotProvider(),
          actionExecutor,
          idleWaiter,
          deviceSerial: session.target.deviceSerial,
          idle: this.dependencies.idle,
          viewport: (): DisplayViewport | undefined => this.currentViewport,
          beforeSwipe: async (): Promise<readonly LayoutElement[]> => {
            const guarded = await this.observeLive(
              session,
              authoritativePid,
              proposal.activity.before,
              input.signal
            );
            return guarded.layout;
          },
          beforeMutation: async (): Promise<void> => {
            await this.assertForegroundIdentity(
              session,
              authoritativePid,
              proposal.activity.before,
              input.signal
            );
          },
          requireLiveContainerCapability: true
        }).execute(provisional, input.signal, preAction.layout);
        const scrollDurationMs = (
          this.dependencies.clock.now() - actionStartedAt
        );
        timing.idleWaitMs = scroll.idleDurationMs;
        timing.actionExecutionMs = Math.max(
          0,
          scrollDurationMs - timing.idleWaitMs
        );
        throwIfCancelled(input.signal);
        if (scroll.status === "cancelled") {
          outcome = {
            status: "cancelled",
            failure: { code: "RECOVERY_REQUIRED", message: "Step was cancelled" }
          };
        } else if (scroll.status === "failed") {
          fail(
            scroll.code,
            scroll.message,
            scroll.idle === undefined
              ? undefined
              : { idle: scroll.idle }
          );
        }
      } else if (provisional.action === "bridge") {
        throwIfCancelled(input.signal);
        await this.assertForegroundIdentity(
          session,
          authoritativePid,
          proposal.activity.before,
          input.signal
        );
        throwIfCancelled(input.signal);
        const triggerTarget = requireBridgeTrigger(
          preAction.layout,
          provisional,
          preAction.viewport
        );
        const scenario = provisional.scenario;
        const bridge = await new BridgeRunner({
          adb: this.boundViews().adb,
          clock: this.dependencies.clock,
          actionExecutor,
          externalSteps: this.externalStepRunner(session),
          idleWaiter,
          idle: this.dependencies.idle,
          packageName: session.target.packageName,
          deviceSerial: session.target.deviceSerial
        }).run({
          trigger: {
            layout: preAction.layout,
            step: JourneyStepSchema.parse({
              action: "click",
              locator: provisional.triggerLocator,
              activity: {
                before: provisional.activity.before,
                after: provisional.activity.before
              }
            }),
            target: triggerTarget
          },
          escapeTimeoutMs: provisional.escapeTimeoutMs ?? 3000,
          returnTimeoutMs: provisional.returnTimeoutMs,
          acceptEscape: (escapedPackageName) => {
            if (
              isSystemScenario(scenario)
              && !isKnownSystemPackage(scenario, escapedPackageName)
            ) {
              fail(
                "SCENARIO_PACKAGE_MISMATCH",
                `Escaped package "${escapedPackageName}" is not a known ${scenario} package`
              );
            }
            return undefined;
          },
          external: {
            kind: "steps",
            steps: (escapedPackageName) => (
              proposedFlow === undefined
                ? Promise.resolve(undefined)
                : this.resolveExternalFlow(
                    session,
                    proposedFlow,
                    escapedPackageName,
                    input.signal
                  )
            )
          },
          signal: input.signal
        });
        timing.actionExecutionMs = bridge.timing.actionMs;
        timing.idleWaitMs = bridge.timing.waitMs;
        if (bridge.status === "cancelled") {
          outcome = {
            status: "cancelled",
            failure: {
              code: "RECOVERY_REQUIRED",
              message: "Step was cancelled"
            }
          };
        } else if (bridge.status === "failed") {
          fail(bridge.code, bridge.message, bridge.details);
        } else {
          bridgeEscapedPackageName = bridge.escapedPackageName;
          bridgeExternalSteps = bridge.externalSteps;
          stableLayout = bridge.idle.layout;
        }
      } else {
        const target = requireTarget(
          preAction.layout,
          provisional,
          preAction.viewport
        );
        if (provisional.action === "inputText") {
          if (!hasExactlyOneEnabledFocusedElement(preAction.layout)) {
            fail(
              "ACTION_FAILED",
              "inputText requires exactly one enabled focused Layout element"
            );
          }
        }
        if (outcome === undefined) {
          throwIfCancelled(input.signal);
          await this.assertForegroundIdentity(
            session,
            authoritativePid,
            proposal.activity.before,
            input.signal
          );
          throwIfCancelled(input.signal);
          const actionStartedAt = this.dependencies.clock.now();
          const action = await actionExecutor.execute(
            preAction.layout,
            provisional,
            target,
            input.signal
          );
          timing.actionExecutionMs = (
            this.dependencies.clock.now() - actionStartedAt
          );
          if (isCancelled(input.signal)) {
            outcome = {
              status: "cancelled",
              failure: {
                code: "RECOVERY_REQUIRED",
                message: "Step was cancelled"
              }
            };
          } else if (action.status === "failed") {
            fail(action.code, action.message);
          }
        }
        if (outcome === undefined) {
          const idleStartedAt = this.dependencies.clock.now();
          const idle = await idleWaiter.waitUntilIdle(
            this.dependencies.idle,
            input.signal
          );
          timing.idleWaitMs = (
            this.dependencies.clock.now() - idleStartedAt
          );
          if (idle.status === "cancelled") {
            outcome = {
              status: "cancelled",
              failure: {
                code: "RECOVERY_REQUIRED",
                message: "Step was cancelled"
              }
            };
          } else if (idle.status === "timeout") {
            fail(
              idle.code,
              withIdleAdvice(
                "Layout did not become stable before timeout",
                idle
              ),
              idleTimeoutDetails(idle)
            );
          } else {
            stableLayout = idle.layout;
          }
          throwIfCancelled(input.signal);
        }
      }

      if (outcome === undefined) {
        throwIfCancelled(input.signal);
        const postActionStartedAt = this.dependencies.clock.now();
        const after = await this.observeLive(
          session,
          authoritativePid,
          undefined,
          input.signal,
          undefined,
          this.dependencies.idle.timeoutMs,
          stableLayout
        );
        timing.postActionObservationMs = (
          this.dependencies.clock.now() - postActionStartedAt
        );
        postActionRuntime = after;
        logcat.scopeToPids(after.pids);
        const bridgeExtra: Record<string, unknown> = {};
        if (bridgeEscapedPackageName !== undefined) {
          bridgeExtra.escapedPackageName = bridgeEscapedPackageName;
        }
        if (bridgeExternalSteps !== undefined) {
          bridgeExtra.externalSteps = bridgeExternalSteps;
          bridgeExtra.replayMode = "auto" as const;
        }
        finalStep = executableStep(
          proposal,
          session.variables,
          after.activity,
          Object.keys(bridgeExtra).length === 0 ? undefined : bridgeExtra
        );
        if (finalStep.expect !== undefined) {
          const expectationStartedAt = this.dependencies.clock.now();
          const observations = new GuardedExpectationObservations<LiveRuntime>({
            activity: (observation): Promise<string> => this.assertForegroundIdentity(
              session,
              authoritativePid,
              undefined,
              observation.signal,
              observation.timeoutMs
            ),
            layout: (observation): Promise<LiveRuntime> => this.observeLive(
              session,
              authoritativePid,
              after.activity,
              observation.signal,
              undefined,
              observation.timeoutMs
            ),
            rethrow: (error): boolean => error instanceof StepCancelledError
          }, after);
          const expectation = await new ExpectationEvaluator(
            this.boundViews().adb,
            this.boundUiSnapshotProvider(),
            logcat,
            this.dependencies.clock
          ).evaluate(finalStep.expect, {
            packageName: session.target.packageName,
            deviceSerial: session.target.deviceSerial,
            stepStartedAt
          }, input.signal, observations.boundary());
          if (expectation.status === "cancelled") {
            outcome = {
              status: "cancelled",
              failure: {
                code: "RECOVERY_REQUIRED",
                message: "Expectation evaluation was cancelled"
              }
            };
          } else if (expectation.status === "failed") {
            fail(expectation.code, expectation.message);
          } else {
            throwIfCancelled(input.signal);
            postActionRuntime = await this.settledExpectationRuntime(
              session,
              authoritativePid,
              finalStep.expect,
              after,
              observations.lastLayoutObservation(),
              input.signal
            );
            throwIfCancelled(input.signal);
          }
          timing.expectationMs = (
            this.dependencies.clock.now() - expectationStartedAt
          );
        }
      }
    } catch (error) {
      outcome = error instanceof StepCancelledError
        ? cancellation()
        : { status: "failed", failure: asFailure(error) };
    }

    let stopFailure: GenerationStepFailure | undefined;
    if (logcatStarted) {
      const logcatStopStartedAt = this.dependencies.clock.now();
      try {
        const stopped = await logcat.stop();
        if (isCancelled(input.signal)) {
          outcome = cancellation();
        }
        if (logcatStopFailed(stopped)) {
          stopFailure = {
            code: "COLLECTION_FAILED",
            message: stopped.stderr.trim()
              || stopped.spawnError
              || "Logcat collector failed to stop"
          };
        }
      } catch (error) {
        stopFailure = {
          code: "COLLECTION_FAILED",
          message: error instanceof Error
            ? error.message
            : "Logcat collector failed to stop"
        };
      }
      timing.logcatStopMs = (
        this.dependencies.clock.now() - logcatStopStartedAt
      );
    }
    outcome ??= stopFailure === undefined
      ? { status: "succeeded", step: finalStep as JourneyStep }
      : { status: "failed", failure: stopFailure };
    timing.totalMs = this.dependencies.clock.now() - executionStartedAt;
    outcome = { ...outcome, timing };

    const log = logcatStarted
      ? logcat.rawLines().map((line) => line.raw).join("\n")
      : "";
    try {
      await this.dependencies.store.writeTextEvidence(
        session.id,
        executionPath(inFlight, "logcat.txt"),
        log.length === 0 ? "" : `${log}\n`
      );
    } catch (error) {
      await this.markRecovery(session.id, inFlight);
      throw error;
    }
    if (isCancelled(input.signal)) {
      await this.markRecovery(session.id, inFlight);
      return cancellation();
    }
    try {
      await this.dependencies.store.writeEvidence(
        session.id,
        executionPath(inFlight, "result.json"),
        {
          version: 1,
          stepIndex: inFlight.stepIndex,
          proposalHash: inFlight.proposalHash,
          snapshotHash: inFlight.snapshotHash,
          attemptId: inFlight.attemptId,
          source,
          proposalEvidence: {
            path: proposalEvidencePath,
            sha256: proposalEvidenceSha256
          },
          snapshotEvidence: {
            path: snapshotEvidencePath,
            sha256: snapshotEvidenceSha256
          },
          ...(inFlight.confirmation === undefined
            ? {}
            : { confirmation: inFlight.confirmation }),
          outcome,
          ...(stopFailure === undefined
            ? {}
            : { logcatStopFailure: stopFailure })
        }
      );
    } catch (error) {
      await this.markRecovery(session.id, inFlight);
      throw error;
    }
    if (isCancelled(input.signal)) {
      await this.markRecovery(session.id, inFlight);
      return cancellation();
    }

    if (outcome.status === "succeeded") {
      const next = GenerationSessionSchema.parse({
        ...begun,
        revision: begun.revision + 1,
        inFlight: null,
        candidateSteps: [...begun.candidateSteps, outcome.step],
        candidateSources: [...begun.candidateSources, source]
      });
      if (isCancelled(input.signal)) {
        await this.markRecovery(session.id, inFlight);
        return cancellation();
      }
      try {
        await this.dependencies.store.completeStep(
          session.id,
          begun.revision,
          inFlight,
          next
        );
      } catch (error) {
        let latest: GenerationSession;
        try {
          latest = GenerationSessionSchema.parse(
            await this.dependencies.store.read(session.id)
          );
        } catch {
          throw new GenerationOperationError(
            "RECOVERY_REQUIRED",
            "Unable to reconcile step completion state"
          );
        }
        if (sameSession(latest, next)) {
          return outcome;
        }
        if (
          latest.state === "active"
          && JSON.stringify(latest.inFlight) === JSON.stringify(inFlight)
        ) {
          await this.markRecovery(session.id, inFlight);
          throw error;
        }
        throw new GenerationOperationError(
          "RECOVERY_REQUIRED",
          "Step completion state is ambiguous and requires recovery"
        );
      }
      if (
        this.dependencies.observeNext === undefined
        || postActionRuntime === undefined
      ) {
        return outcome;
      }
      const nextObservationStartedAt = this.dependencies.clock.now();
      try {
        const nextObservation = await this.dependencies.observeNext({
          generationId: session.id,
          runtime: {
            foregroundPackageName: postActionRuntime.foregroundPackageName,
            activity: postActionRuntime.activity,
            pid: postActionRuntime.pid,
            layout: postActionRuntime.layout,
            windowHierarchy: postActionRuntime.windowHierarchy,
            uiSnapshot: postActionRuntime.uiSnapshot
          },
          ...(input.signal === undefined ? {} : { signal: input.signal })
        });
        return {
          ...outcome,
          timing: {
            ...timing,
            nextObservationMs: (
              this.dependencies.clock.now() - nextObservationStartedAt
            )
          },
          nextObservation
        };
      } catch (error) {
        return {
          ...outcome,
          timing: {
            ...timing,
            nextObservationMs: (
              this.dependencies.clock.now() - nextObservationStartedAt
            )
          },
          nextObservationFailure: asFailure(error)
        };
      }
    }

    await this.markRecovery(session.id, inFlight);
    return outcome;
  };

  /**
   * `generation recover --decision amend-expect`: replaces the expectation
   * of a recovery-held step whose action completed but whose expectation
   * failed, evaluates the new expectation on the current screen without
   * touching the device, and commits the step when it passes. The final
   * Replay still re-executes every step.
   */
  public readonly amendExpectation = async (
    input: GenerationExpectationAmendmentInput
  ): Promise<GenerationExpectationAmendmentResult> => {
    if (this.dependencies.uiSnapshotProvider === undefined) {
      return this.withBoundExecutor(
        input.generationId,
        input.signal,
        (executor) => executor.amendExpectation(input)
      );
    }
    const session = GenerationSessionSchema.parse(
      await this.dependencies.store.read(input.generationId)
    );
    if (
      JSON.stringify(session.bindings.uiBackend)
        !== JSON.stringify(this.boundUiSnapshotProvider().descriptor)
    ) {
      throw new GenerationOperationError(
        "CONFIG_INVALID",
        uiBackendMismatchMessage(
          session.bindings.uiBackend,
          this.boundUiSnapshotProvider().descriptor
        )
      );
    }
    const inFlight = session.inFlight;
    if (
      session.state !== "recoveryRequired"
      || inFlight === null
      || session.pendingConfirmation !== null
      || session.verification.status !== "notRun"
      || session.publication.status !== "notRun"
    ) {
      amendmentUnavailable(
        "amend-expect requires a recovery-held in-flight step"
      );
    }
    if (inFlight.confirmation !== undefined) {
      amendmentUnavailable(
        "amend-expect is unavailable for a risk-confirmed step; use --decision retry and generation step --replace"
      );
    }
    const attempt = StepAttemptResultSchema.parse(JSON.parse(
      (await this.dependencies.store.readEvidence(
        session.id,
        executionPath(inFlight, "result.json")
      )).toString("utf8")
    ) as unknown);
    const failedCode = attempt.outcome.failure?.code;
    if (
      attempt.attemptId !== inFlight.attemptId
      || attempt.stepIndex !== inFlight.stepIndex
      || attempt.proposalHash !== inFlight.proposalHash
      || attempt.snapshotHash !== inFlight.snapshotHash
      || attempt.outcome.status !== "failed"
      || failedCode === undefined
      || !AMENDABLE_EXPECTATION_FAILURES.has(failedCode)
    ) {
      amendmentUnavailable(
        `amend-expect requires a step that failed only its expectation after the action completed (last outcome: ${
          failedCode ?? attempt.outcome.status
        }); use --decision retry and generation step --replace`
      );
    }
    const proposalBytes = await this.dependencies.store.readEvidence(
      session.id,
      attempt.proposalEvidence.path
    );
    const snapshotBytes = await this.dependencies.store.readEvidence(
      session.id,
      attempt.snapshotEvidence.path
    );
    const proposal = ProposedStepSchema.parse(
      JSON.parse(proposalBytes.toString("utf8")) as unknown
    );
    const snapshot = RuntimeSnapshotSchema.parse(
      JSON.parse(snapshotBytes.toString("utf8")) as unknown
    );
    if (
      sha256(canonicalEvidenceBytes(proposal)) !== attempt.proposalEvidence.sha256
      || sha256(canonicalEvidenceBytes(snapshot)) !== attempt.snapshotEvidence.sha256
      || hashProposedStep(proposal) !== inFlight.proposalHash
      || hashRuntimeSnapshot(snapshot) !== inFlight.snapshotHash
    ) {
      amendmentUnavailable(
        "Stored step evidence does not match the in-flight attempt"
      );
    }
    if (proposal.action === "bridge") {
      throw new GenerationOperationError(
        "EXPECT_UNSUPPORTED",
        "amend-expect does not support bridge steps; use --decision retry and generation step --replace"
      );
    }
    const risk = this.riskEvaluator.evaluate(
      proposal,
      session.target.interactionPolicy,
      snapshot
    );
    if (risk.effectiveRisk !== "safe") {
      amendmentUnavailable(
        "amend-expect is unavailable for a step that requires risk confirmation"
      );
    }
    const expect = ExpectSchema.parse(input.expect);
    if (expect.type !== "element" && expect.type !== "activity") {
      throw new GenerationOperationError(
        "EXPECT_UNSUPPORTED",
        "amend-expect accepts only an element or activity expectation; the step's Logcat window has passed"
      );
    }
    const amended = ProposedStepSchema.parse({
      ...proposal,
      expect: bindExpectationEvidence(snapshot.layout, expect)
    });
    if (
      (amended.action === "click" || amended.action === "longClick")
      && amended.touchPolicy === "element"
      && expectationHoldsOnScreen(expect, snapshot.layout, snapshot.activity)
    ) {
      throw new GenerationOperationError(
        "EXPECT_UNSUPPORTED",
        "touchPolicy element expectation already holds before the touch, so it cannot prove the touch took effect"
      );
    }
    const authoritativePid = snapshot.pid;
    if (authoritativePid === null) {
      amendmentUnavailable("The failed step's snapshot has no App process");
    }

    const amendmentId = this.dependencies.generateAttemptId();
    const amendmentPath = executionPath(
      inFlight,
      `amendment-${amendmentId}.json`
    );
    const writeAmendment = (
      outcome: Record<string, unknown>
    ): Promise<void> => this.dependencies.store.writeEvidence(
      session.id,
      amendmentPath,
      {
        version: 1,
        stepIndex: inFlight.stepIndex,
        attemptId: inFlight.attemptId,
        amendmentId,
        originalFailure: attempt.outcome.failure,
        ...(proposal.expect === undefined
          ? {}
          : { originalExpect: proposal.expect }),
        amendedExpect: amended.expect,
        amendedProposalHash: hashProposedStep(amended),
        outcome
      }
    );

    let after: LiveRuntime;
    let settled: LiveRuntime;
    const stepStartedAt = this.dependencies.clock.now();
    try {
      after = await this.observeLive(
        session,
        authoritativePid,
        undefined,
        input.signal
      );
      const observations = new GuardedExpectationObservations<LiveRuntime>({
        activity: (observation): Promise<string> => this.assertForegroundIdentity(
          session,
          authoritativePid,
          undefined,
          observation.signal,
          observation.timeoutMs
        ),
        layout: (observation): Promise<LiveRuntime> => this.observeLive(
          session,
          authoritativePid,
          after.activity,
          observation.signal,
          undefined,
          observation.timeoutMs
        ),
        rethrow: (error): boolean => error instanceof StepCancelledError
      }, after);
      const expectation = await new ExpectationEvaluator(
        this.boundViews().adb,
        this.boundUiSnapshotProvider(),
        new LogcatCollector(this.boundViews().adb, this.dependencies.clock),
        this.dependencies.clock
      ).evaluate(expect, {
        packageName: session.target.packageName,
        deviceSerial: session.target.deviceSerial,
        stepStartedAt
      }, input.signal, observations.boundary());
      if (expectation.status === "cancelled") {
        return {
          status: "cancelled",
          failure: {
            code: "RECOVERY_REQUIRED",
            message: "Expectation amendment was cancelled"
          }
        };
      }
      if (expectation.status === "failed") {
        const failure = { code: expectation.code, message: expectation.message };
        await writeAmendment({ status: "failed", failure });
        return { status: "failed", failure, amendmentId };
      }
      settled = await this.settledExpectationRuntime(
        session,
        authoritativePid,
        expect,
        after,
        observations.lastLayoutObservation(),
        input.signal
      );
    } catch (error) {
      if (error instanceof StepCancelledError || isCancelled(input.signal)) {
        return {
          status: "cancelled",
          failure: {
            code: "RECOVERY_REQUIRED",
            message: "Expectation amendment was cancelled"
          }
        };
      }
      const failure = asFailure(error);
      await writeAmendment({ status: "failed", failure });
      return { status: "failed", failure, amendmentId };
    }

    const step = executableStep(amended, session.variables, after.activity);
    await writeAmendment({ status: "succeeded", step });
    const next = GenerationSessionSchema.parse({
      ...session,
      revision: session.revision + 1,
      state: "active",
      inFlight: null,
      candidateSteps: [...session.candidateSteps, step],
      candidateSources: [...session.candidateSources, attempt.source]
    });
    await this.dependencies.store.amendStep(
      session.id,
      session.revision,
      inFlight,
      next
    );
    if (this.dependencies.observeNext === undefined) {
      return { status: "succeeded", step, source: attempt.source, amendmentId };
    }
    try {
      const nextObservation = await this.dependencies.observeNext({
        generationId: session.id,
        runtime: {
          foregroundPackageName: settled.foregroundPackageName,
          activity: settled.activity,
          pid: settled.pid,
          layout: settled.layout,
          windowHierarchy: settled.windowHierarchy,
          uiSnapshot: settled.uiSnapshot
        },
        ...(input.signal === undefined ? {} : { signal: input.signal })
      });
      return {
        status: "succeeded",
        step,
        source: attempt.source,
        amendmentId,
        nextObservation
      };
    } catch (error) {
      return {
        status: "succeeded",
        step,
        source: attempt.source,
        amendmentId,
        nextObservationFailure: asFailure(error)
      };
    }
  };

  /**
   * The freshness guard captured this Layout and proved it equals the
   * authoritative binding hash, and nothing mutates the device between that
   * capture and the pre-action observation, so re-capturing it would only
   * repeat the most expensive device call of the step.
   */
  private adoptFreshSnapshotUi(
    fresh: RuntimeSnapshot
  ): readonly LayoutElement[] {
    this.currentViewport = fresh.viewport;
    this.currentUiSnapshot = {
      observationId: fresh.uiObservationId,
      capturedAt: fresh.capturedAt,
      durationMs: fresh.uiCaptureDurationMs,
      backend: fresh.uiBackend,
      viewport: fresh.viewport
    };
    return fresh.layout;
  }

  /**
   * The post-action runtime after a passing expectation: an `element`
   * expectation already observed it, and a proven `activity` expectation on
   * the post-action Activity adds nothing to re-observe. Otherwise the
   * settled foreground is observed again.
   */
  private async settledExpectationRuntime(
    session: GenerationSession,
    expectedPid: number,
    expectation: Expectation,
    after: LiveRuntime,
    lastLayoutObservation: LiveRuntime | undefined,
    signal?: AbortSignal
  ): Promise<LiveRuntime> {
    const settled = settledExpectationForeground(expectation, after.activity);
    if (expectation.type === "element") {
      return lastLayoutObservation ?? after;
    }
    if (settled.proven && settled.activity === after.activity) {
      return after;
    }
    return this.observeLive(session, expectedPid, settled.activity, signal);
  }

  private async observeLive(
    session: GenerationSession,
    expectedPid: number,
    expectedActivity: string | undefined,
    signal?: AbortSignal,
    authoritativeSnapshot?: RuntimeSnapshot,
    timeoutMs = this.dependencies.idle.timeoutMs,
    stableLayout?: readonly LayoutElement[]
  ): Promise<LiveRuntime> {
    const deadline = this.dependencies.clock.now()
      + Math.max(timeoutMs, this.dependencies.idle.timeoutMs);
    const identity = (): {
      packageName: string;
      deviceSerial: string;
      signal?: AbortSignal;
      timeoutMs: number;
    } => ({
      packageName: session.target.packageName,
      deviceSerial: session.target.deviceSerial,
      ...(signal === undefined ? {} : { signal }),
      timeoutMs: Math.max(1, deadline - this.dependencies.clock.now())
    });
    const foreground = await this.boundViews().adb.foregroundComponent(
      identity()
    );
    throwIfCancelled(signal);
    if (foreground.packageName !== session.target.packageName) {
      fail("PACKAGE_ESCAPE", "Foreground package escaped generation target");
    }
    const processes = await this.boundViews().adb.appProcesses(identity());
    const pid = primaryAppPid(processes, session.target.packageName);
    throwIfCancelled(signal);
    if (pid === null || pid !== expectedPid) {
      fail("APP_CRASHED", "Generation process identity changed");
    }
    if (
      expectedActivity !== undefined
      && foreground.activity !== expectedActivity
    ) {
      fail("SNAPSHOT_STALE", "Generation Activity changed unexpectedly");
    }
    const [layout, topology] = await Promise.all([
      stableLayout === undefined
        ? this.captureLayout(
            "locate",
            Math.max(1, deadline - this.dependencies.clock.now()),
            signal
          )
        : Promise.resolve(stableLayout),
      this.boundViews().adb.windowTopology(identity())
    ]);
    const windowHierarchy = assessWindowHierarchy(topology, layout);
    throwIfCancelled(signal);
    // A Layout captured here must be bracketed by a second identity check.
    // A settled Layout passed in was captured before the checks above, so
    // they already confirm it and a second pair would observe nothing new.
    if (stableLayout === undefined) {
      const confirmedForeground = await this.boundViews().adb
        .foregroundComponent(identity());
      throwIfCancelled(signal);
      if (confirmedForeground.packageName !== session.target.packageName) {
        fail("PACKAGE_ESCAPE", "Foreground package escaped generation target");
      }
      const confirmedPid = primaryAppPid(
        await this.boundViews().adb.appProcesses(identity()),
        session.target.packageName
      );
      throwIfCancelled(signal);
      if (confirmedPid === null || confirmedPid !== expectedPid) {
        fail("APP_CRASHED", "Generation process identity changed");
      }
      if (
        confirmedForeground.activity
          !== (expectedActivity ?? foreground.activity)
      ) {
        fail("SNAPSHOT_STALE", "Generation Activity changed unexpectedly");
      }
    }
    if (authoritativeSnapshot !== undefined) {
      const liveHash = hashRuntimeSnapshot({
        ...authoritativeSnapshot,
        foregroundPackageName: foreground.packageName,
        activity: foreground.activity,
        pid,
        layout,
        ...(authoritativeSnapshot.windowHierarchy === undefined
          ? {}
          : { windowHierarchy })
      });
      const authoritativeHash = hashRuntimeSnapshot(authoritativeSnapshot);
      if (liveHash !== authoritativeHash) {
        fail(
          "SNAPSHOT_STALE",
          `Generation Layout changed before action (${authoritativeHash} -> ${
            liveHash
          })`
        );
      }
    }
    return {
      foregroundPackageName: foreground.packageName,
      activity: foreground.activity,
      pid,
      pids: appProcessPids(processes),
      layout,
      viewport: this.requireCurrentViewport(),
      uiSnapshot: this.requireCurrentUiSnapshot(),
      windowHierarchy
    };
  }

  private async assertForegroundIdentity(
    session: GenerationSession,
    expectedPid: number,
    expectedActivity: string | undefined,
    signal?: AbortSignal,
    timeoutMs = this.dependencies.idle.timeoutMs
  ): Promise<string> {
    const deadline = this.dependencies.clock.now()
      + Math.max(timeoutMs, this.dependencies.idle.timeoutMs);
    const identity = (): {
      packageName: string;
      deviceSerial: string;
      signal?: AbortSignal;
      timeoutMs: number;
    } => ({
      packageName: session.target.packageName,
      deviceSerial: session.target.deviceSerial,
      ...(signal === undefined ? {} : { signal }),
      timeoutMs: Math.max(1, deadline - this.dependencies.clock.now())
    });
    const foreground = await this.boundViews().adb.foregroundComponent(
      identity()
    );
    throwIfCancelled(signal);
    if (foreground.packageName !== session.target.packageName) {
      fail("PACKAGE_ESCAPE", "Foreground package escaped generation target");
    }
    if (
      expectedActivity !== undefined
      && foreground.activity !== expectedActivity
    ) {
      fail("SNAPSHOT_STALE", "Generation Activity changed before mutation");
    }
    const pid = primaryAppPid(
      await this.boundViews().adb.appProcesses(identity()),
      session.target.packageName
    );
    throwIfCancelled(signal);
    if (pid === null || pid !== expectedPid) {
      fail("APP_CRASHED", "Generation process identity changed");
    }
    return foreground.activity;
  }

  private async markRecovery(
    generationId: string,
    inFlight: GenerationInFlight
  ): Promise<void> {
    const latest = GenerationSessionSchema.parse(
      await this.dependencies.store.read(generationId)
    );
    if (
      latest.state === "recoveryRequired"
      && JSON.stringify(latest.inFlight) === JSON.stringify(inFlight)
    ) {
      return;
    }
    if (
      latest.state !== "active"
      || JSON.stringify(latest.inFlight) !== JSON.stringify(inFlight)
    ) {
      throw new GenerationOperationError(
        "RECOVERY_REQUIRED",
        "Step execution state changed before recovery could be persisted"
      );
    }
    const recovery = GenerationSessionSchema.parse({
      ...latest,
      revision: latest.revision + 1,
      state: "recoveryRequired",
      inFlight
    });
    await this.dependencies.store.update(
      generationId,
      latest.revision,
      recovery
    );
  }

  /** Resolves and validates the bound External Flow for the escaped app. */
  private async resolveExternalFlow(
    session: GenerationSession,
    flowName: string,
    escapedPackageName: string,
    signal: AbortSignal | undefined
  ): Promise<readonly ExternalStep[]> {
    if (this.dependencies.externalFlowResolver === undefined) {
      fail(
        "EXTERNAL_FLOW_NOT_FOUND",
        "External Flow resolver is unavailable in this runtime"
      );
    }
    const binding = session.externalFlows.find(
      (entry) => entry.name === flowName
    );
    if (binding === undefined) {
      fail(
        "EXTERNAL_FLOW_NOT_FOUND",
        `External Flow "${flowName}" is not bound to generation session ${
          session.id
        }`
      );
    }
    const resolution = await this.dependencies.externalFlowResolver.resolve({
      projectRoot: this.dependencies.projectRoot,
      name: flowName
    });
    if (resolution.flowSha256 !== binding.flowSha256) {
      fail(
        "EXTERNAL_FLOW_STALE",
        `External Flow "${flowName}" has changed since session start`
      );
    }
    if (resolution.flow.escapedPackageName !== binding.escapedPackageName) {
      fail(
        "EXTERNAL_PACKAGE_MISMATCH",
        `External Flow "${flowName}" escaped package does not match session binding`
      );
    }
    if (resolution.flow.escapedPackageName !== escapedPackageName) {
      fail(
        "EXTERNAL_PACKAGE_MISMATCH",
        `Escaped package "${escapedPackageName}" does not match Flow package "${
          resolution.flow.escapedPackageName
        }"`
      );
    }
    if (resolution.flow.expectedEscapeActivity !== undefined) {
      const foreground = await this.boundViews().adb.foregroundComponent({
        packageName: escapedPackageName,
        deviceSerial: session.target.deviceSerial,
        ...(signal === undefined ? {} : { signal }),
        timeoutMs: 5000
      });
      if (foreground.activity !== resolution.flow.expectedEscapeActivity) {
        fail(
          "EXTERNAL_ACTIVITY_MISMATCH",
          `External escape Activity "${
            foreground.activity
          }" does not match expected "${
            resolution.flow.expectedEscapeActivity
          }"`
        );
      }
    }
    return resolution.flow.steps;
  }

  private externalStepRunner(session: GenerationSession): ExternalStepRunner {
    return new ExternalStepRunner({
      adb: this.boundViews().adb,
      actionExecutor: new ActionExecutor(
        this.boundViews().adb,
        session.target.deviceSerial,
        (): void => this.boundUiSnapshotProvider().invalidate?.("beforeAction")
      ),
      uiSnapshotProvider: this.boundUiSnapshotProvider(),
      captureLayout: (reason, timeoutMs, signal) => this.captureLayout(
        reason,
        timeoutMs,
        signal
      ),
      createIdleWaiter: (packageName: string): IdleWaiter => new IdleWaiter(
        uiStabilityProbe(
          this.boundUiSnapshotProvider(),
          this.boundViews().uiStability
        ),
        this.dependencies.clock,
        session.target.deviceSerial,
        packageName,
        deviceIdentityResolver(this.boundViews().adb, {
          packageName,
          deviceSerial: session.target.deviceSerial,
          timeoutMs: this.dependencies.idle.timeoutMs
        })
      ),
      idle: this.dependencies.idle,
      viewport: (): DisplayViewport | undefined => this.currentViewport,
      deviceSerial: session.target.deviceSerial
    });
  }
}
