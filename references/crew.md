# Track a local scene handoff

Run [crew-cli.mjs](../lib/crew-cli.mjs) with Node 20 or newer. The command reads JSON and hashes local files. The [planner](../lib/crew-plan.mjs) checks ownership, dependencies and review records. Assign work through the host, inspect the actual result and then record each handoff. The CLI starts no agents, runs no commands from the plan and uses no renderer or network.

## Describe the work

Save the plan and event files as UTF-8 JSON in the project directory. The examples use a neighbouring directory named `work`. Use stable IDs for each participant.

A possible `../work/plan.json` follows. The measured controls already exist. The generated files need to exist only when their owners submit them.

```json
{
  "version": 1,
  "seed": 42,
  "protected": {"paths": ["camera.mjs"], "ids": ["tracked-eye"]},
  "tasks": [
    {
      "id": "arcade", "owner": "a", "role": "build", "layer": 0,
      "block": "court", "object": "outer-wall", "pass": "mesh",
      "writes": ["parts/arcade.mjs"], "ids": ["outer-wall"],
      "inputFiles": {"controls": "observations/arcade.csv"}
    },
    {
      "id": "join", "owner": "b", "role": "assemble", "layer": 1,
      "dependsOn": ["arcade"], "writes": ["scene.mjs"]
    },
    {
      "id": "clearance", "owner": "c", "role": "review", "layer": 2,
      "dependsOn": ["join"], "writes": ["results/clearance.json"]
    }
  ]
}
```

- Use roles `research`, `build`, `assemble` and `review`. Give dependencies an earlier integer layer. An assembler and reviewer each need at least one dependency. Use an independent reviewer who has no assembly assignment and owns none of that task's upstream work.
- List each output file in `writes`. Builds and assembly require write scopes. Avoid directories, aliases and overlaps. Keep the ledger separate from the protected and generated paths. Reserve scene IDs for builders and assemblers. Use separate tasks for independent parts, with one owner for the shared assembly.
- Keep the seed and `block`, `object`, `pass` stable to reproduce a task seed. Set a task-level `seed` only to override the master seed. Reserve `variant` for named alternatives. To replace an existing object, depend directly on the previous task, keep its files intact and use a new output. Declare the ID in the new task and record the three checks in `replaces`. An example entry is `{"id":"outer-wall","from":"arcade","checks":{"mesh":["one-shell"],"collision":["wall-contact"],"reflection":{"na":"no reflective surface"}}}`. The labels describe checks to perform. They do not certify a pass.
- `inputFiles` maps stable input names to files. Use project-relative paths with forward slashes. The project root defaults to the plan's directory. Supply `--root DIR` on every call if the files live elsewhere. The plan, ledger and event arguments themselves resolve from the current working directory. The CLI rejects absolute file bindings, traversal and symbolic links in bindings.
- Each run streams and hashes input bytes with SHA-256. For precomputed dependencies use `inputs` with different names and lowercase 64-character SHA-256 digests. Update these yourself when the source changes. Represent generated upstream work with `dependsOn` so a missing output can be rebuilt.

## Inspect and resume

```sh
node lib/crew-cli.mjs validate ../work/plan.json
node lib/crew-cli.mjs inspect ../work/plan.json --ledger ../work/state.json
node lib/crew-cli.mjs sync ../work/plan.json --ledger ../work/state.json
node lib/crew-cli.mjs event ../work/plan.json --ledger ../work/state.json --event ../work/handoff.json
```

`validate` checks the plan and reads declared inputs. `inspect` previews the state without saving. Omitting the ledger or pointing to a missing one starts from an empty history. Use `sync` to save the reconciled state without recording work. Use `event` with a JSON file or `--event -` for standard input. A single object records one action. An array records an ordered set of real handoffs in a single transaction. A rejected action leaves the prior state intact.

Read `ready`, `blocked`, `running`, `submitted`, `accepted`, `invalidated` and `staleOutputs` in the JSON result. Each entry in `tasks` gives its seed, key, attempt, observed input hashes, owner and unmet dependencies. Check `busyWith` if the owner is already working. A running record may outlive its worker. Count live agents from the host's current observations only. This offline CLI returns `observedRunning: null`. Neither a role count nor an owner count measures concurrency.

Changed inputs, ownership, protected scopes or parent contracts can invalidate the affected work and its consumers. The CLI also rehashes declared files after submission and acceptance. A changed or missing output marks its producer and downstream tasks stale. Recheck `ready` and retain independent accepted results. A missing required input stops the call. Restore the source or correct the binding before continuing.

## Record the actual handoff

A builder starts the work with the first event below. Submit after finishing the file. An independent reader records acceptance only after checking the same output. The example array is suitable for entering an already completed handoff from local records. Substitute the measured count and the actual review file.

```json
[
  {"type":"start","id":"arcade","actor":"a"},
  {"type":"submit","id":"arcade","actor":"a"},
  {"type":"accept","id":"arcade","actor":"c",
   "evidence":{"passed":true,"samples":12,"file":"results/arcade-check.json"}}
]
```

For delayed events copy both `key` and `attempt` from the most recent matching task record. The aliases `expectedKey` and `expectedAttempt` also work. A retry can reuse the same key with a new attempt number. Include `expectedOutput` at acceptance to bind the reviewed digest. Without these optional fields the event acts on the current attempt.

One declared output uses its byte digest. Multiple outputs use SHA-256 of the UTF-8 JSON array of sorted `[path,digest]` pairs with no spaces. An optional `output` must match. With no declared writes, research or review can submit an `outputFile` or an existing `output` digest. A review requires a positive integer `samples`, `passed: true` and an evidence `file` or `sha256` distinct from the submitted digest. The participant is responsible for the truth of these measurements. The CLI stores only the evidence count, result and digest. It hashes event-only files once. Declare a report as a task output if it must be monitored on later calls.

## Return a task for repair

An interrupted running task can be returned to ready by its owner. Use an event such as `{"type":"resume","id":"arcade","actor":"a","reason":"interrupted before submission"}` and start a new attempt. Do this only after checking the worker has stopped.

When the reviewer discovers a defect, record `{"type":"fail","id":"clearance","actor":"c","target":"arcade","reason":"west wall obscured the control point"}` while the review is active. Omit `target` to return the current task. The planner invalidates downstream results. Reassign the ready work, submit the repair, then repeat the independent checks and downstream assembly in order. Preserve the failure history.

The CLI exits 0 after a successful operation, including a recorded failure or stale result. Exit 2 returns a JSON error. Keep one writer per ledger. The writer uses an exclusive sibling `.lock`, syncs a fresh file and renames it into place. On `ledger-busy`, check the process ID in the lock. If a crash left it behind, verify the writer has exited before removing just that stale lock. Never replace a malformed ledger with an empty history. Keep plans and files stable during a transaction.

Run `node --test test/crew-cli.test.mjs` for the temporary offline regression. No agent or GPU is involved.
