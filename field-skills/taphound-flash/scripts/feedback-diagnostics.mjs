// A managed script can supply arbitrary argv and error codes. Apply the same
// projection before saving a summary and when reading untrusted archive entries.
const actions=['tap','tap-if-present','tapIfPresent','long-press','longPress','type','back','swipe','dump','windows',
  'wait','expect','waitAll','wait-all','expectActivity','assert-absent','exists'];
const reasons=['APK_IDENTITY_REQUIRED','APP_CRASHED','APP_NOT_INSTALLED','APP_NOT_RUNNING','UI_STEP_FAILED','UI_PREFLIGHT_FAILED',
  'NO_BACKEND','MCP_BENCHMARK_INELIGIBLE','UI_PROBE_FAILED','MCP_DEVICE_UNAVAILABLE','MCP_DISCONNECTED','MCP_ERROR',
  'MCP_TIMEOUT','ENOENT','ETIMEDOUT','EACCES','DEVICE_CONFLICT','ADB_FAILED','ADB_MISSING','ADB_UNAVAILABLE',
  'FLOW_STALE','FLOW_CHECKPOINT_MISMATCH','FLOW_INVALID','FLOW_REGRESSION_ONLY',
  'UI_OBSERVATION_UNAVAILABLE','TARGET_NOT_FOUND','TARGET_AMBIGUOUS','EXPECT_FAILED','EXPECT_HOLD_UNVERIFIED',
  'CRASH_CHECK_UNAVAILABLE','INPUT_DISPATCH_UNCONFIRMED','ACTIVITY_MISMATCH','LOGCAT_UNAVAILABLE','LOG_CHAIN_MISMATCH',
  'LOG_EVIDENCE_INSUFFICIENT','ASSERTION_FAILURE','SCRIPT_ERROR','BUILD_ERROR','ENVIRONMENT_ERROR','ASYNC_NOT_COMPLETED',
  'INFRA_ERROR','INCONCLUSIVE','UNDETERMINED_FAILURE','DEVICE_GUARD_ERROR','TEST_RUNNER_FAILURE','LOGCAT_EVIDENCE_UNAVAILABLE',
  'STALE_EXPECTATION','FRESHNESS_UNVERIFIED','TAP_POINT_AMBIGUOUS','NOT_CLICKABLE','TARGET_DISABLED',
  'TARGET_UNAVAILABLE','TAP_DISPATCH_UNCONFIRMED','UI_DUMP_FAILED','UI_BUSY','UI_COMMAND_FAILED',
  'ACTIVITY_UNAVAILABLE','EVIDENCE_MISSING','CAPABILITY_MISSING','POSITIVE_LOG_EVIDENCE_MISSING',
  'LOG_ORACLE_NOT_DEFINED','MCP_TOOL_FAILED','MCP_CLOSED','LEFT_APP','UI_UNAVAILABLE','NO_FOCUSED_INPUT',
  'DEVICE_IDENTITY_UNVERIFIED','DEVICE_REQUIRED','APPIUM_NOT_READY','APPIUM_URL_INVALID','APPIUM_ERROR',
  'STEP_FAILED','PLAN_INVALID','RUNNER_ERROR','EXECUTION_ERROR','FLASH_OUTPUT_INVALID',
  'ERR_PARSE_ARGS_UNKNOWN_OPTION','ERR_PARSE_ARGS_INVALID_OPTION_VALUE','ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL',
  'TEST_REPORT_EMPTY','TEST_REPORT_INVALID','GATE_SCENARIO_EVIDENCE','CUSTOM_ASSERTION_UNVERIFIED'];

export const reason=value=>reasons.includes(value)?value:'OTHER';
// Plan v1 also probes Appium. This list is for reporting only, never reader selection.
export const diagnosticBackends=Object.freeze(['mobile-mcp','android-cli','adb','appium']);
export function probeSummary(probe){
  return {backend:diagnosticBackends.includes(probe?.backend)?probe.backend:null,code:reason(probe?.code)};
}
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;

export function stepSummary(step){
  return {
    index:count(step.index),action:actions.includes(step.action)?step.action:'other',
    durationMs:count(step.durationMs),reads:count(step.reads),readMs:count(step.readMs),
    inputMs:count(step.inputMs),parseMs:count(step.parseMs),locateMs:count(step.locateMs),
    error:step.error?reason(step.error):null
  };
}
