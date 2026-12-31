# Render preflight and a local render slot

Node 20 or newer. Both helpers use built-in modules. They do not launch a renderer or change the machine's settings.

```js
import {planRender, withRenderSlot} from './lib/render-budget.mjs'

export async function runBatch(workDir, render) {
  const estimate = {
    workDir, width: 3840, height: 2160, frames: 48,
    bytesPerFrame: 1_500_000, modelBytes: 56_000_000
  }
  return withRenderSlot(workDir, async () => {
    const plan = planRender(estimate)
    if (!plan.fits) throw Error('Insufficient render scratch space')
    return await render(plan)
  })
}
```

Use the same job root for jobs that should take turns. Keep files that require an empty output directory in a separate child directory. A plan can also be inspected before waiting. Probe again inside the slot because free space can change in the queue.

## Reading a plan

`planRender(options)` returns a JSON-safe snapshot. It reads the available filesystem blocks for the calling user on the nearest existing directory, reported as `diskProbeDir`. Planning itself does not create directories. A new mount or redirected output may change the available space, so use the actual scratch destination.

| Field | Meaning |
| --- | --- |
| width, height, frames | Positive integer pixel dimensions and frame count. The default count is one. |
| bytesPerFrame | Expected bytes per stored frame. Defaults to four bytes per pixel. Measure a representative high-detail frame for compressed sequences. |
| modelBytes | Estimate for one staged model copy, default 0. |
| projectedScratchBytes | (frames + 1) × bytesPerFrame + modelBytes. The extra frame covers staging. |
| reserveBytes | Free space to leave after staging, default 1 GiB. Increase this for other caches, video encoding, or additional deliverables. |
| requiredBytes, freeDiskBytes, fits | The disk check passes if scratch plus reserve fits in the observed free space. Nothing is reserved on disk. |
| hardware | Platform, OS release, architecture, available CPU parallelism, CPU model, physical memory and currently free memory in bytes. |
| estimatedWorkingBytes | Rough planning allowance of 512 MiB + 48 bytes per pixel + four times the model bytes. It excludes independent applications, driver caches and untracked render passes. |
| recommendedHeavyJobs | One on hosts with at most 12 GiB RAM, including the 8 GiB Mac. Larger hosts use available CPU parallelism and a free-memory estimate, capped at four for this suggestion. |

An OS may use idle memory for reclaimable caches. The free-memory reading fluctuates. A positive disk check does not guarantee sufficient CPU, GPU or unified memory. Record elapsed time, actual frame sizes and observed memory separately for cost comparisons.

## Coordinating jobs

`withRenderSlot(workDir, asyncJob, {timeoutMs, pollMs, signal})` returns the callback's result and propagates failures. Only the first two arguments are required. It creates the directory if needed and grants one slot there regardless of the planning recommendation. Separate roots are independent. This is cooperative coordination on one host's local filesystem, with no FIFO promise or global process restrictions.

The default wait timeout is ten minutes and the polling interval is 250 ms. A zero timeout attempts acquisition immediately. A timed-out wait rejects with `ETIMEDOUT`. An AbortSignal can cancel waiting. A running job retains its slot until its promise settles. Await any child render process in the callback.

An already populated private directory is renamed into `.city-render.lock` to claim the slot atomically. A unique PID and UUID marker distinguishes each owner. The helper releases its claim in a finally block. Later callers can recover a dead PID or an empty lock left during cleanup. Unrecognized entries and symlinks fail closed. A denied PID probe is treated as potentially live. Long-running jobs retain their slot, and a reused PID can delay recovery. A process killed while waiting may leave a private staging directory that does not block subsequent jobs. No recursive cleanup is performed by the helper.

Run `node --test test/render-budget.test.mjs` to check disk accounting, overlap control, timeouts, cancellation, job failures, crashed processes and foreign file preservation.
