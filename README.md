# ram-monitor

A Claude Code mod that shows memory use under the prompt, opens a panel with memory, CPU, disk and the heaviest programs, warns when memory is high, and stops a test run that would overload the computer. Windows only.

![The RAM monitor panel: bars for memory, CPU and disk, then the five heaviest programs](docs/panel.png)

## What it does

- **Readout.** A button in the row under the prompt, `RAM 53%`, refreshed every 5 seconds. A click opens the panel, a second click closes it.

  ![The RAM button in the row under the prompt, beside another mod's button](docs/button.png)

- **Warning.** A message when memory reaches the limit (85% unless you change it). It shows once, and again only after memory has dropped 5 points below the limit.
- **Test guard.** Before Claude runs a test command in Bash or PowerShell, the mod refuses the run when:
  - Jest or Vitest is called directly with no worker limit. The refusal tells Claude to add `--maxWorkers=50%`.
  - Memory is at or over the limit.
  - Another Jest, Vitest, Mocha or Playwright run is already going on the computer, from any session or terminal.
- **Leftover notice.** After a turn in which Claude ran a test command, a message says so if a test runner is still running.
- **Panel.** The button or `/ram` opens it beside the conversation. Each row has its figure at the right and a thin bar under it:
  - Memory and CPU. The memory row also shows the session peak and your limit.
  - The system drive, with the GB free.
  - Whether Docker is running.
  - The five programs using the most memory, under the names Windows gives them, each with its process count and its MB.

  A bar is blue, and red at the limit (your memory limit for memory and programs, 90% for CPU and disk). Memory and CPU follow the readout. Disk, Docker and the programs are read when the session starts, when the panel opens, and every 30 seconds while it is open.
- **`/ram` command.** It opens the panel and answers with one line: the reading and the highest memory use of the session.

  ```
  RAM 53% (session peak 71%) · CPU 12%
  ```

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
- **Test-run guard**: on by default. Turn it off to keep only the readout, the panel and the warning.

## Limits

- Windows only. It reads the counters with `typeperf` and PowerShell, by their English names. On another system it shows nothing.
- `npm test` and similar scripts are not checked for a worker limit, because the mod cannot see what the script runs. The memory check and the other-run check still apply to them.
- Only Node test runners count as "another run". A Python test run is not seen.
- The guard is a convenience, not a lock. If its own check fails, the command runs.
- Each open session starts its own small `typeperf` process (about 10 MB).
- The session peak starts over when the mod is updated or reloaded.
- A program's memory is the sum over its processes, which counts shared memory more than once. It ranks programs well; the numbers run high.
- Docker counts as running when Docker Desktop's or `dockerd`'s process is found. The disk line is for the system drive only.
- The leftover notice and each read of the panel's details start PowerShell once, which takes about a second.
- The button shows memory only. A longer button is cut to an ellipsis in that row, so CPU is in the panel.
- The button is drawn in the desktop app and the terminal. In the VS Code chat panel and on mobile, open the panel with `/ram`.
- A program with no description in Windows is listed under its process name.
- On the terminal the bars are lines of characters sized to the panel's width as the app reports it, so a bar can end a little short of the edge.
- A mod is not sandboxed: it runs with your own access. This one starts `typeperf` and PowerShell to read memory, CPU and the list of processes, and makes no network request.

## Checking a change

```
claude plugin validate .
claude plugin test .
```

Built and tested on Claude Code 2.1.341.
