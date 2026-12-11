# ram-monitor

A Claude Code mod that shows memory use under the prompt and opens a panel with memory, CPU, disk and the heaviest programs. An optional test guard stops Claude from starting test runs that would fill the computer's memory. Windows only.

![The RAM monitor panel: bars for memory, CPU and disk, the five heaviest programs, then the test guard with its Off button and four limits](docs/panel.png)

## What it does

- **Readout.** A button in the row under the prompt, `RAM 53%`, refreshed every 5 seconds. A click opens the panel, a second click closes it.

  ![The RAM button in the row under the prompt, beside another mod's button](docs/button.png)

- **Panel.** The button or `/ram` opens it beside the conversation. Each row has its figure at the right and a thin bar under it:
  - Memory and CPU. The memory row also shows the session peak.
  - The system drive, with the GB free.
  - Whether Docker is running.
  - The five programs using the most memory, under the names Windows gives them, each with its process count and its MB.
  - The test guard: Off, or on at 70%, 80%, 85% or 90%.

  A bar is blue, and red from 90%. While the test guard is on, memory and the programs turn red at its limit instead. Memory and CPU follow the readout. Disk, Docker and the programs are read when the session starts, when the panel opens, and every 30 seconds while it is open.
- **`/ram` command.** It opens the panel and answers with one line: the reading and the highest memory use of the session.

  ```
  RAM 53% (session peak 71%) · CPU 12%
  ```

## Test guard (optional)

The guard is off after an install. Until you turn it on, the mod only shows memory: it warns about nothing and refuses nothing.

**What it is for.** A test runner starts several workers at once, by default about one for each processor, and a worker of a large project can grow to 2 or 3 GB. Six workers of 3 GB do not fit in a 16 GB computer: memory fills up, Windows moves programs to disk, and everything slows down until the run ends. When Claude is about to start such a run, the guard stops it before it begins and tells Claude how many workers fit.

**Turning it on and off.** Open the panel and press a limit under Test guard: 70%, 80%, 85% or 90% of memory. Press Off to turn it off again. The choice is kept, and every session follows it. A lower limit refuses sooner and leaves more memory for your other programs.

**What it does while it is on.**

- **Warning.** A message when memory reaches the limit. It shows once, and again only after memory has dropped 5 points below the limit.

  ![The warning: memory is at 93%, over the limit of 85%](docs/warning.png)

- **Refusals.** Before Claude runs a test command in Bash or PowerShell, the mod refuses the run when:
  - Jest or Vitest is called directly with no worker limit.
  - Memory is at or over the limit.
  - Jest or Vitest asks for more workers than fit in the memory left under the limit. A limit such as `--maxWorkers=50%` follows the processors, not the memory: on 12 processors it starts six workers, whatever is free.
  - Another Jest, Vitest, Mocha or Playwright run is already going on the computer, from any session or terminal.

  A refusal for workers names the number that fits, for example `--maxWorkers=2`, so Claude can run the command again with it. One worker always fits while memory is under the limit.
- **Leftover notice.** After a turn in which Claude ran a test command, a message says so if a test runner is still running.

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

To try it for one session without installing it, run `claude --plugin-dir path/to/ram-monitor`.

## Settings

- **Memory per test worker (MB)**: 2000 by default. While the test guard is on, it divides the memory left under its limit by this figure to find how many workers fit. Raise it for a project whose workers grow larger.

The guard's limit is not a setting. It is chosen in the panel.

## Limits

- Windows only. It reads the counters with `typeperf` and PowerShell, by their English names. On another system it shows nothing.
- `npm test` and similar scripts are not checked for a worker limit, because the mod cannot see what the script runs. The memory check and the other-run check still apply to them.
- Only Node test runners count as "another run". A Python test run is not seen.
- The guard is a convenience, not a lock. If its own check fails, the command runs.
- Each open session starts its own small `typeperf` process (about 10 MB).
- The session peak starts over when the mod is updated or reloaded.
- A program's memory is what its processes have reserved, not what is in RAM at that moment. When memory runs out, Windows moves a heavy program's pages to disk; counted by RAM alone, the program that filled the memory would drop out of the list.
- The guard cannot limit a run that is already going, and it does not know how large a project's workers grow. It refuses at the start, from the memory free at that moment and the per-worker figure in the settings.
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
