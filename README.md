# ram-monitor

A Claude Code mod that shows memory and CPU use under the prompt, warns when memory is high, and stops a test run that would overload the computer. Windows only.

## What it does

- **Readout.** A button in the band just above the prompt, refreshed every 5 seconds:

  ```
  RAM 53% · CPU 12%
  ```

  Click it to open the card. Click it again to close the card.

- **Warning.** A message when memory reaches the limit (85% unless you change it). It shows once, and again only after memory has dropped 5 points below the limit.
- **Test guard.** Before Claude runs a test command in Bash or PowerShell, the mod refuses the run when:
  - Jest or Vitest is called directly with no worker limit. The refusal tells Claude to add `--maxWorkers=50%`.
  - Memory is at or over the limit.
  - Another Jest, Vitest, Mocha or Playwright run is already going on the computer, from any session or terminal.
- **Leftover notice.** After a turn in which Claude ran a test command, a message says so if a test runner is still running.
- **Card.** A small floating card in the desktop app, and a panel beside the conversation elsewhere. It shows:
  - Memory and CPU, each as a thin bar with its percent. The memory row also shows the session peak and your limit.
  - The system drive as a bar, with the GB free.
  - Whether Docker is running.
  - The five programs using the most memory, each with its process count, a bar for its share of memory, and its MB.

  A bar is green when low, amber from 70% and red at the limit (your memory limit for memory and programs, 90% for CPU and disk). Memory and CPU follow the readout. Disk, Docker and the programs are read when the card opens. Expanded or as a panel, the card has a **Refresh** button that reads them again.
- **`/ram` command.** It opens the card and answers with one line: the reading and the highest memory use of the session.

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
- The leftover notice and each opening or refresh of the card start PowerShell once, which takes about a second.
- The button is in the band above the prompt, not in the row under it: that row has room for one mod's button, and a second one is cut to an ellipsis.
- The bars are lines of characters sized to the card's width as the app reports it, so on some surfaces a bar can end a little short of the edge.
- As a small floating card, presses may not reach the card, so it has no Refresh button there. Close and open it, or expand it, to read the details again.
- A mod is not sandboxed: it runs with your own access. This one starts `typeperf` and PowerShell to read memory, CPU and the list of processes, and makes no network request.

## Checking a change

```
claude plugin validate .
claude plugin test .
```

Built and tested on Claude Code 2.1.341.
