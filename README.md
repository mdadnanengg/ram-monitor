# ram-monitor

A Claude Code mod that shows memory and CPU use under the prompt, warns when memory is high, and stops a test run that would overload the computer. Windows only.

## What it does

- **Readout.** A line under the prompt, refreshed every 5 seconds:

  ```
  RAM 53% · CPU 12%
  ```

- **Warning.** A message when memory reaches the limit (85% unless you change it). It shows once, and again only after memory has dropped 5 points below the limit.
- **Test guard.** Before Claude runs a test command in Bash or PowerShell, the mod refuses the run when:
  - Jest or Vitest is called directly with no worker limit. The refusal tells Claude to add `--maxWorkers=50%`.
  - Memory is at or over the limit.
  - Another Jest, Vitest, Mocha or Playwright run is already going on the computer, from any session or terminal.
- **Leftover notice.** After a turn in which Claude ran a test command, a message says so if a test runner is still running.
- **`/ram` command.** It answers with the current reading, the highest memory use of the session, free disk space, whether Docker is running, and the five programs using the most memory:

  ```
  RAM 53% (session peak 71%) · CPU 12%
  Disk 255 GB free of 476 GB · Docker not running
  Heaviest programs:
    chrome  3677 MB (25 processes)
    node  900 MB
  ```

- **Panel.** `/ram` also opens a panel beside the conversation with the same lines. The first line follows the readout; **Refresh** reads the disk, Docker and the programs again.

## Install

At the prompt of a terminal session:

```
/plugin install ram-monitor --marketplace mdadnanengg/ram-monitor
```

From a shell:

```
claude plugin install ram-monitor --marketplace mdadnanengg/ram-monitor
```

Answer `y` to add the marketplace, then choose a scope.

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `mdadnanengg/ram-monitor`, then Add plugin.

This repository is private. It installs only for people who can read it on GitHub and whose computer already holds a git credential for github.com (an SSH key, or `gh auth login` then `gh auth setup-git`).

To try it for one session without installing it, run `claude --plugin-dir path/to/ram-monitor`.

## Settings

- **Memory limit (%)**: 85 by default. At or above it, the warning shows and new test runs are refused.
- **Test-run guard**: on by default. Turn it off to keep only the readout and the warning.

## Limits

- Windows only. It reads the counters with `typeperf` and PowerShell, by their English names. On another system it shows nothing.
- `npm test` and similar scripts are not checked for a worker limit, because the mod cannot see what the script runs. The memory check and the other-run check still apply to them.
- Only Node test runners count as "another run". A Python test run is not seen.
- The guard is a convenience, not a lock. If its own check fails, the command runs.
- Each open session starts its own small `typeperf` process (about 10 MB).
- The session peak starts over when the mod is updated or reloaded.
- A program's memory is the sum over its processes, which counts shared memory more than once. It ranks programs well; the numbers run high.
- Docker counts as running when Docker Desktop's or `dockerd`'s process is found. The disk line is for the system drive only.
- The leftover notice and the `/ram` details each start PowerShell once, which takes about a second.
- A mod is not sandboxed: it runs with your own access. This one starts `typeperf` and PowerShell to read memory, CPU and the list of processes, and makes no network request.

## Checking a change

```
claude plugin validate .
claude plugin test .
```

Built and tested on Claude Code 2.1.341.
