# ram-monitor

A Claude Code mod that shows memory use under the prompt and opens a panel with memory, CPU, disk and the heaviest programs. An optional memory guard keeps Claude's own work under a limit you choose: it refuses heavy commands while memory is over the limit, and stops the heaviest one if memory stays there. Windows only.

https://github.com/user-attachments/assets/21c585de-0c35-4b45-ab70-e22c22703ed7

![The RAM monitor panel: bars for memory, CPU and disk, the five heaviest programs, then the memory guard, on at 70%](docs/panel.png)

## What it does

- **Readout.** A button in the row under the prompt, `RAM 53%`, refreshed every 5 seconds. A click opens the panel, a second click closes it.

  ![The RAM button in the row under the prompt, beside another mod's button](docs/button.png)

- **Panel.** The button or `/ram` opens it beside the conversation. Each row has its figure at the right and a thin bar under it:
  - Memory and CPU. The memory row also shows the session peak.
  - The system drive, with the GB free.
  - Whether Docker is running.
  - The five programs using the most memory, under the names Windows gives them, each with its process count and its MB.
  - The memory guard: Off, or on at 70%, 80%, 85% or 90%.

  A bar is blue, and red from 90%. While the memory guard is on, memory and the programs turn red at its limit instead. Memory and CPU follow the readout. Disk, Docker and the programs are read when the session starts, when the panel opens, and every 30 seconds while it is open.
- **`/ram` command.** It opens the panel and answers with one line: the reading and the highest memory use of the session.

  ```
  RAM 53% (session peak 71%) · CPU 12%
  ```

## Memory guard (optional)

The guard is off after an install. Until you turn it on, the mod only shows memory: it warns about nothing, refuses nothing and stops nothing.

**What it is for.** Claude can start work that takes more memory than the computer has left. A test runner starts several workers at once, and a worker of a large project can grow to 3 GB or more; a build or a dev server can do the same. Memory fills up, Windows moves programs to disk, and everything slows down until the work ends. The guard keeps what Claude starts under a limit you choose.

**What it cannot do.** It limits only what Claude starts in a session. It cannot shrink the Claude app, your browser or anything you opened yourself. If those alone are over the limit, the guard says so and stops nothing.

![The message when memory is over the limit and nothing Claude started is holding it](docs/nothing-to-stop.png)

**Turning it on and off.** Open the panel and press a limit under Memory guard: 70%, 80%, 85% or 90% of memory. Press Off to turn it off again. The choice is kept, and every session follows it. A lower limit leaves more memory for your other programs and less for Claude's work.

**What it does while it is on.**

- **Warning.** A message when memory reaches the limit. It shows once, and again only after memory has dropped 5 points below the limit.

  ![The warning: memory is at 93%, over the limit of 85%](docs/warning.png)

- **Refusals at the start.** While memory is at or over the limit, Claude's heavy commands in Bash or PowerShell are refused: test runs, builds, installs, dev servers and Docker. Light commands always run. A test run is also refused when:
  - Jest or Vitest is called directly with no worker limit.
  - It asks for more workers than fit in the memory left under the limit. A limit such as `--maxWorkers=50%` follows the processors, not the memory: on 12 processors it starts six workers, whatever is free.
  - Another Jest, Vitest, Mocha or Playwright run is already going on the computer, from any session or terminal.

  A refusal for workers names the number that fits, for example `--maxWorkers=2`, so Claude can run the command again with it.
- **Stopping.** If memory stays at or over the limit for 15 seconds, the mod stops the heaviest command the session started, with everything that command started, and tells you and Claude what it stopped and why. If memory is still over the limit 15 seconds later, it stops the next one. A command holding less than 500 MB is left alone. So is every command when it is other programs that hold memory over the limit: stopping Claude's work then would lose that work and still leave memory over. The stopped command's results are lost.
- **Learning the real size.** The mod measures how much memory a test run of 15 seconds or more took and keeps that figure for the folder. The next run there is judged by it. Until a folder has been measured, the figure in the settings is used. With a measured size a run can be refused outright because it does not fit; the answer is then a higher limit or fewer open programs.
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

- **Memory per test worker (MB)**: 2000 by default. What a test worker is taken to need in a folder where no test run has been measured yet.

The guard's limit is not a setting. It is chosen in the panel.

## What it runs on your computer

A mod is not sandboxed: it runs with your own access. This is everything this one starts, keeps and sends.

- **`typeperf`**, a Windows tool: one process for each open session, to read free memory and CPU use every 5 seconds.
- **PowerShell**, for short reads:
  - the computer's memory size and processor count, once a session;
  - the heaviest programs, the system drive and whether Docker is running, when the panel opens and every 30 seconds while it is open;
  - with the memory guard on, the test runners now running, before a test run starts and after a turn that ran one.
- **`taskkill`**, only with the memory guard on and only after memory has stayed over your limit for 15 seconds: it stops the heaviest command the session itself started. It never stops the app, another session or a program you opened.
- **Kept on your computer**, in the mod's own store: the limit you chose, and the memory a test run took in each folder. Nothing else is kept.
- **Sent anywhere**: nothing. The mod makes no network request.

## Limits

- Windows only. It reads the counters with `typeperf` and PowerShell, by their English names. On another system it shows nothing.
- `npm test` and similar scripts are not checked for a worker limit, because the mod cannot see what the script runs. The memory check and the other-run check still apply to them.
- Node's test runners and pytest count as "another run". A run of another kind, such as `go test`, is not seen.
- The guard is a convenience, not a lock. If its own check fails, the command runs.
- Each open session starts its own small `typeperf` process (about 10 MB).
- The session peak starts over when the mod is updated or reloaded.
- A program's memory is what its processes have reserved, not what is in RAM at that moment. When memory runs out, Windows moves a heavy program's pages to disk; counted by RAM alone, the program that filled the memory would drop out of the list.
- The guard is not a hard cap. A command can pass the limit for up to 15 seconds before it is stopped, and a command that is not on the list of heavy ones starts freely.
- Stopping works on the commands of the session the mod runs in. Each session watches its own.
- A measured test size counts everything that grew while the run was going, and the last run's size stands for the next, whatever that one runs. A run of one small file teaches a small figure.
- Docker counts as running when Docker Desktop's or `dockerd`'s process is found. The disk line is for the system drive only.
- The leftover notice and each read of the panel's details start PowerShell once, which takes about a second.
- The button shows memory only. A longer button is cut to an ellipsis in that row, so CPU is in the panel.
- The button is drawn in the desktop app and the terminal. In the VS Code chat panel and on mobile, open the panel with `/ram`.
- A program with no description in Windows is listed under its process name.
- On the terminal the bars are lines of characters sized to the panel's width as the app reports it, so a bar can end a little short of the edge.

## Checking a change

```
claude plugin validate .
claude plugin test .
```

Built and tested on Claude Code 2.1.341.
