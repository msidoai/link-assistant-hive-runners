import { integer, requireValue } from './validation.js';
import { sliceName } from './slices.js';

const size = /^(0|[1-9][0-9]*)([KMGT])?$/;
const percent = /^[1-9][0-9]{0,4}%$/;

function systemdSize(value, label) {
  const text = typeof value === 'number' ? String(value) : value;
  requireValue(
    typeof text === 'string' && size.test(text),
    `${label} must be bytes or a K, M, G or T size such as 8G`
  );
  return text;
}

function sizeMiB(text) {
  const [, number, unit] = text.match(size);
  const factor = { K: 1 / 1024, M: 1, G: 1024, T: 1048576 }[unit] ?? 1 / 1048576;
  return Number(number) * factor;
}

function weight(value, label) {
  return value === undefined ? undefined : integer(value, 1, 10000, label);
}

/** `system-ci.slice` keeps its runner processes in `system-ci-runners.slice`. */
export function runnerSliceName(slice) {
  return `${slice.slice(0, -'.slice'.length)}-runners.slice`;
}

/**
 * The optional `(hostBudget ...)` section: one systemd slice that bounds all
 * CI work on a host. Docker job and service containers use it as their cgroup
 * parent and persistent runners run in its `-runners` child slice.
 */
export function hostBudgetConfig(input) {
  if (input === undefined) {
    return undefined;
  }
  requireValue(
    input && typeof input === 'object' && !Array.isArray(input),
    'hostBudget must be an object'
  );
  const slice = input.slice ?? 'system-ci.slice';
  requireValue(
    typeof slice === 'string' &&
      sliceName.test(slice) &&
      slice.length <= 90 &&
      !['system.slice', 'user.slice', 'machine.slice', '-.slice'].includes(
        slice
      ),
    'hostBudget slice must be a dedicated systemd slice such as system-ci.slice'
  );
  const budget = {
    slice,
    ...(input.memoryHigh === undefined
      ? {}
      : { memoryHigh: systemdSize(input.memoryHigh, 'hostBudget memoryHigh') }),
    ...(input.memoryMax === undefined
      ? {}
      : { memoryMax: systemdSize(input.memoryMax, 'hostBudget memoryMax') }),
    ...(input.swapMax === undefined
      ? {}
      : { swapMax: systemdSize(input.swapMax, 'hostBudget swapMax') }),
  };
  requireValue(
    budget.memoryHigh === undefined ||
      budget.memoryMax === undefined ||
      sizeMiB(budget.memoryHigh) <= sizeMiB(budget.memoryMax),
    'hostBudget memoryHigh must not exceed memoryMax'
  );
  if (input.cpuQuota !== undefined) {
    requireValue(
      typeof input.cpuQuota === 'string' && percent.test(input.cpuQuota),
      'hostBudget cpuQuota must be a percentage such as 600%'
    );
    budget.cpuQuota = input.cpuQuota;
  }
  for (const key of ['cpuWeight', 'ioWeight']) {
    const value = weight(input[key], `hostBudget ${key}`);
    if (value !== undefined) {
      budget[key] = value;
    }
  }
  if (input.runnerSlice !== undefined) {
    const runnerSlice = input.runnerSlice;
    requireValue(
      runnerSlice && typeof runnerSlice === 'object',
      'hostBudget runnerSlice must be an object'
    );
    budget.runnerSlice = {
      slice: runnerSliceName(slice),
      perRunnerMiB: integer(
        runnerSlice.perRunnerMiB ?? 256,
        64,
        65536,
        'hostBudget runnerSlice perRunnerMiB'
      ),
    };
  }
  return budget;
}

/** systemd resource-control properties of the CI slice. */
export function sliceProperties(budget) {
  return {
    ...(budget.memoryHigh ? { MemoryHigh: budget.memoryHigh } : {}),
    ...(budget.memoryMax ? { MemoryMax: budget.memoryMax } : {}),
    ...(budget.swapMax ? { MemorySwapMax: budget.swapMax } : {}),
    ...(budget.cpuQuota ? { CPUQuota: budget.cpuQuota } : {}),
    ...(budget.cpuWeight ? { CPUWeight: String(budget.cpuWeight) } : {}),
    ...(budget.ioWeight ? { IOWeight: String(budget.ioWeight) } : {}),
  };
}

/**
 * Playbook variables for one host. `runners` is the number of persistent
 * runners the host carries; their slice gets `perRunnerMiB` each.
 */
export function budgetVariables(budget, { runners = 0, docker = false } = {}) {
  const runnerSlice = budget.runnerSlice;
  return {
    hive_budget_slice: budget.slice,
    hive_budget_properties: sliceProperties(budget),
    hive_budget_docker: docker,
    ...(runnerSlice
      ? {
          hive_budget_runner_slice: runnerSlice.slice,
          hive_budget_runner_properties: {
            MemoryMax: `${Math.max(1, runners) * runnerSlice.perRunnerMiB}M`,
          },
        }
      : {}),
  };
}
