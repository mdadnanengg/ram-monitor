import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Details, Reading } from '../types'

// ponytail: Windows only (typeperf and PowerShell), English counter names.
// Elsewhere typeperf cannot start and the mod stays silent. Add a
// /proc/meminfo or vm_stat reader when it has to run on Linux or macOS.
const SAMPLE_SECONDS = 5
const COUNTERS = [
  '\\Memory\\Available MBytes',
  '\\Processor(_Total)\\% Processor Time',
]
// "12/10/2026 20:53:36.091","6052.000000","17.280085"
const ROW = /^"[^"]*","([\d.]+)","([\d.]+)"$/
// Two lines: the memory in bytes, then the logical processors.
const MACHINE =
  '$c = Get-CimInstance Win32_ComputerSystem; $c.TotalPhysicalMemory; $c.NumberOfLogicalProcessors'
// The test runs going now: Node's runners (Jest, Vitest, Mocha, Playwright)
// and pytest, each by its process.
// ponytail: a runner of another kind (go test, cargo test) is not seen. Add
// its process here when it matters.
const RUNNING_TESTS =
  "@(Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'node_modules[\\\\/](jest|jest-cli|vitest|mocha|@playwright[\\\\/]test)[\\\\/]') -or ($_.Name -match '^(python[\\d.]*|py|pytest)\\.exe$' -and $_.CommandLine -match 'pytest') }).Count"
// A program's memory is what its processes have reserved for themselves
// (private bytes), not what is in RAM at the moment: when memory runs out,
// Windows moves a heavy program's pages to disk, and its share in RAM shrinks
// to almost nothing just when it is the one to find.
const DETAILS = [
  '$p = Get-Process',
  "$d = Get-PSDrive $env:SystemDrive.TrimEnd(':')",
  '$top = $p | Group-Object Name | ForEach-Object { [pscustomobject]@{ name = $_.Name; label = ($_.Group | Where-Object Description | Select-Object -First 1).Description; mb = [math]::Round(($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB); count = $_.Count } } | Sort-Object mb -Descending | Select-Object -First 5',
  "[pscustomobject]@{ top = @($top); isDockerRunning = [bool]($p | Where-Object { $_.Name -match '^(com\\.docker\\.backend|dockerd|Docker Desktop)$' }); diskFreeGb = [math]::Round($d.Free / 1GB); diskTotalGb = [math]::Round(($d.Free + $d.Used) / 1GB); totalMb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB) } | ConvertTo-Json -Depth 3 -Compress",
].join('; ')

// The guard stops work only after this many readings in a row over the
// limit (15 seconds), and only work that holds at least this much: stopping
// less would not bring memory down.
const STOP_AFTER = 3
const STOP_FROM_MB = 500
// Stops the heaviest command this session started, and prints its heaviest
// program and the MB the command held; prints nothing where it stops none.
//
// It stops one only when the session's commands together hold at least the
// MB by which memory is over the limit (written in for __NEED_MB__): then
// they are what holds memory over it, and stopping them brings it back
// under. Where other programs alone hold memory over the limit, stopping
// Claude's work would lose that work and still leave memory over.
// ponytail: a command's MB is what it has reserved, which can be more than it
// holds in RAM. Compare working sets if a stop ever fails to free enough.
//
// The session is the nearest claude.exe above this script. Its commands are
// the shells it started, each with everything under it; the app itself,
// other sessions and the programs the user opened are never under one.
// A child counts only if it is younger than its parent: Windows reuses
// process numbers, and a stale one must not put a stranger in the tree.
//
// ponytail: a helper the app starts through a shell (an MCP server, say)
// looks like a command here. It is left alone unless it is the heaviest and
// over the floor; tell them apart by their command line if one is ever hit.
const STOP = [
  '$all = Get-CimInstance Win32_Process',
  '$byId = @{}; $kids = @{}',
  'foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p; $k = [int]$p.ParentProcessId; if (-not $kids.ContainsKey($k)) { $kids[$k] = @() }; $kids[$k] += $p }',
  'function Get-Kids($p) { @($kids[[int]$p.ProcessId] | Where-Object { $_ -and $_.ProcessId -ne $p.ProcessId -and $_.CreationDate -ge $p.CreationDate }) }',
  'function Get-Tree($root) { $seen = @{}; $todo = @($root); $out = @(); while ($todo.Count -gt 0) { $p = $todo[0]; $todo = @($todo | Select-Object -Skip 1); if ($seen.ContainsKey([int]$p.ProcessId)) { continue }; $seen[[int]$p.ProcessId] = 1; $out += $p; $todo += Get-Kids $p }; $out }',
  '$session = $byId[$PID]; $n = 0',
  "while ($session -and $session.Name -ne 'claude.exe' -and $n -lt 8) { $session = $byId[[int]$session.ParentProcessId]; $n++ }",
  "if (-not $session -or $session.Name -ne 'claude.exe') { exit }",
  '$best = $null; $sum = 0',
  "foreach ($root in (Get-Kids $session)) { if ($root.Name -notmatch '^(cmd|bash|sh|powershell|pwsh)\\.exe$') { continue }; $tree = @(Get-Tree $root); if (@($tree | Where-Object { $_.ProcessId -eq $PID }).Count -gt 0) { continue }; $mb = [math]::Round(($tree | Measure-Object PrivatePageCount -Sum).Sum / 1MB); $sum += $mb; if ($best -eq $null -or $mb -gt $best.mb) { $best = @{ root = $root; tree = $tree; mb = $mb } } }",
  `if ($best -eq $null -or $best.mb -lt ${STOP_FROM_MB} -or $sum -lt __NEED_MB__) { exit }`,
  '$top = $best.tree | Sort-Object PrivatePageCount -Descending | Select-Object -First 1',
  // The shell may be one the app keeps for its next command: what it
  // started is stopped, and the shell itself only where it started nothing.
  '$targets = @(Get-Kids $best.root); if ($targets.Count -eq 0) { $targets = @($best.root) }',
  'foreach ($t in $targets) { taskkill /PID $t.ProcessId /T /F 2>$null | Out-Null }',
  "[pscustomobject]@{ name = ($top.Name -replace '\\.exe$', ''); mb = $best.mb } | ConvertTo-Json -Compress",
].join('; ')

// A program counts only where it is the command: at the start of a line,
// after ; & | ( or after npx and the like, with any NAME=value settings in
// front of it. `npm install vitest` is not a test run, and a command that
// only mentions one (`echo npm test`, a commit message) is not one either.
const AS_COMMAND = String.raw`(?:^\s*|[;&|(]\s*|(?:\b(?:npx|bunx|pnpm|yarn|exec)|\s-m)\s+)(?:\w+=\S*\s+)*`
const TEST_COMMAND = new RegExp(
  AS_COMMAND +
    String.raw`(?:jest|vitest|mocha|pytest|playwright\s+test)(?=\s|$)` +
    '|' +
    AS_COMMAND +
    String.raw`(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?t(?:est[\w:-]*)?(?=\s|$)|(?:go|cargo|dotnet)\s+test\b)`,
  'm',
)
const JEST_OR_VITEST = new RegExp(
  AS_COMMAND + String.raw`(?:jest|vitest)(?=\s|$)`,
  'm',
)
// Other work that takes memory by the GB: builds, installs, dev servers and
// Docker.
// ponytail: a list of the common ones. A heavy command it does not name
// starts freely and is stopped like any other if memory stays over the limit.
const HEAVY_COMMAND = new RegExp(
  AS_COMMAND +
    '(?:' +
    String.raw`(?:npm|pnpm|yarn|bun)\s+(?:(?:run\s+)?(?:build|dev|start|serve)[\w:-]*|install|ci|i|add)(?=\s|$)` +
    String.raw`|(?:tsc|vite|next|nest|webpack|turbo|nx)(?=\s|$)` +
    String.raw`|(?:go|cargo|dotnet)\s+(?:build|run)\b` +
    String.raw`|docker(?:-compose)?\s+(?:compose\s+)?(?:build|up|run)\b` +
    ')',
  'm',
)
const WORKER_LIMIT =
  /--maxWorkers|--max-workers|\s-w[= ]?\d|--runInBand|\s-i(\s|$)|--no-file-parallelism|--fileParallelism|--poolOptions/
const WORKERS = /(?:--maxWorkers|--max-workers|\s-w)[= ]?(\d+)(%?)/
const ONE_WORKER =
  /--runInBand|\s-i(\s|$)|--no-file-parallelism|--fileParallelism[= ]false/

// How many workers a Jest or Vitest command asks for; null where it limits
// them some other way, or by a share of processors that are not known.
const askedWorkers = (command: string, cores: number) => {
  if (ONE_WORKER.test(command)) {
    return 1
  }

  const asked = WORKERS.exec(command)

  if (asked === null) {
    return null
  }

  const count = Number(asked[1])

  if (asked[2] !== '%') {
    return count
  }

  return cores > 0 ? Math.max(1, Math.floor((cores * count) / 100)) : null
}

const PANE = 'ram-monitor'
// What the panel offers for the memory guard: off, or on at one of these
// limits.
const LIMITS = [null, 70, 80, 85, 90]
// The panel's details are read again after this many readings while it is
// open: every 30 seconds.
const DETAILS_EVERY = 6
// A program is listed under the description Windows holds for it (Google
// Chrome, Windows Explorer). These are the common ones it describes badly or
// not at all.
const NAMES: Record<string, string> = {
  svchost: 'Windows services',
  MsMpEng: 'Microsoft Defender',
  vmmem: 'Virtual machine (WSL, Docker)',
  vmmemWSL: 'Virtual machine (WSL, Docker)',
}
const LINE = '━'
// The bar's blue and red, and a grey track that reads on a dark and a light
// theme. A drawing takes no theme key.
const BLUE = '#3b82f6'
const RED = '#ef4444'
const reading = atom({ plugin: 'ram-monitor', key: 'reading' } as const, null)
const details = atom({ plugin: 'ram-monitor', key: 'details' } as const, null)
const chosen = atom({ plugin: 'ram-monitor', key: 'limit' } as const, null)

const powershell = (script: string) => [
  'powershell',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  script,
]

const countRunningTests = ($: EngineInterface) =>
  $.process
    .run(powershell(RUNNING_TESTS), { timeoutMs: 20_000 })
    .then(ran => Number.parseInt(ran.stdout, 10) || 0)
    .catch(() => 0)

// What was stopped; null where what this session started does not hold the
// `needMb` by which memory is over the limit, or the script could not run.
const stopHeaviest = ($: EngineInterface, needMb: number) =>
  $.process
    .run(powershell(STOP.replace('__NEED_MB__', String(needMb))), {
      timeoutMs: 20_000,
    })
    .then(ran => {
      const found = JSON.parse(ran.stdout) as { name?: unknown; mb?: unknown }

      return { name: String(found.name), mb: Number(found.mb) || 0 }
    })
    .catch(() => null)

// What the PowerShell script printed, held to the shape the card draws.
const toDetails = (text: string): Details | null => {
  try {
    const found = JSON.parse(text) as {
      [K in keyof Details]?: K extends 'top'
        ? { name?: unknown; label?: unknown; mb?: unknown; count?: unknown }[]
        : Details[K]
    } | null

    if (found === null || !Array.isArray(found.top)) {
      return null
    }

    return {
      top: found.top.slice(0, 5).map(program => ({
        name:
          NAMES[String(program.name)] ??
          (String(program.label ?? '').trim() || String(program.name)),
        mb: Number(program.mb) || 0,
        count: Number(program.count) || 1,
      })),
      isDockerRunning: found.isDockerRunning === true,
      diskFreeGb: Number(found.diskFreeGb) || 0,
      diskTotalGb: Number(found.diskTotalGb) || 0,
      totalMb: Number(found.totalMb) || 0,
    }
  } catch {
    return null
  }
}

// Never rejects: it is started and left to finish.
const loadDetails = async ($: EngineInterface) => {
  try {
    const ran = await $.process.run(powershell(DETAILS), { timeoutMs: 20_000 })
    const found = toDetails(ran.stdout)
    await update($, details, () => found)
  } catch {
    // The panel keeps what it had.
  }
}

const isPanelShown = async ($: EngineInterface) =>
  (await $.ui.panes()).some(pane => pane.id === PANE && pane.isShown)

// The panel opens at once, beside the conversation, with the details it last
// had; fresh ones replace them when they have been read. A press that waited
// for them would show a spinner for a second.
const openPanel = ($: EngineInterface) => {
  void loadDetails($)

  return $.ui.open({ id: PANE, title: 'RAM monitor' })
}

const togglePanel = async ($: EngineInterface) => {
  if (await isPanelShown($)) {
    return $.ui.close({ id: PANE })
  }

  await openPanel($)
}

// The memory guard's limit is chosen in the panel and kept in the mod's
// store, which every session shares. Null is off, and so is a store with
// nothing chosen yet: the mod only shows memory until its user asks for more.
// Undefined where the store cannot be read.
const keptLimit = async ($: EngineInterface) => {
  try {
    const kept = Number(await $.store.get('ramLimit'))

    return kept >= 50 && kept <= 99 ? kept : null
  } catch {
    return undefined
  }
}

// Keeps the choice for every session, and draws this one's panel again. Off
// is kept as 0, which the drawing can tell from nothing pressed yet.
const keepLimit = async ($: EngineInterface, value: number | null) => {
  await update($, chosen, () => value ?? 0)
  await $.store.set('ramLimit', value ?? 0)
}

// The MB a test worker took the last time tests ran in this folder; null
// where no run has been measured there.
const keptSize = async ($: EngineInterface, folder: string) => {
  try {
    const kept = Number(await $.store.get(`size:${folder}`))

    return kept > 0 ? kept : null
  } catch {
    return null
  }
}

// Never rejects: a size that could not be kept is measured again next time.
const keepSize = ($: EngineInterface, folder: string, size: number) =>
  $.store.set(`size:${folder}`, size).catch(() => {})

const readingLine = (now: Reading | null) =>
  now === null
    ? 'No reading yet.'
    : `RAM ${now.ram ?? '?'}% (session peak ${now.peak ?? '?'}%) · CPU ${now.cpu}%`

// A thin bar as a drawing, `value` of 100 filled: blue, and red from `redAt`.
// It is as wide as its slot (a width past any panel is cut to it) and 4 px tall.
const barDrawing = (value: number, redAt: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4" viewBox="0 0 100 4" preserveAspectRatio="none"><rect width="100" height="4" fill="#888888" fill-opacity="0.35"/><rect width="${value}" height="4" fill="${value >= redAt ? RED : BLUE}"/></svg>`

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 100))) : 0

export const register: Register = (on, options) => {
  // What a test worker is taken to need in a folder where no test run has
  // been measured yet.
  const workerMb = typeof options.workerMb === 'number' ? options.workerMb : 2000
  // The memory guard's limit. Null while the guard is off, as it is until a
  // limit is chosen in the panel.
  let limit: number | null = null
  let machine = { totalMb: 0, cores: 0 }
  let freeNowMb: number | null = null
  // The folder the session works in: a measured test size is kept for it.
  let folder = ''

  // Where the store could not be read, the choice in force stays.
  const take = (kept: number | null | undefined) => {
    if (kept !== undefined) {
      limit = kept
    }
  }

  // The MB in use now; null before the first reading.
  const usedMb = () =>
    machine.totalMb > 0 && freeNowMb !== null
      ? machine.totalMb - freeNowMb
      : null

  // ponytail: the reading and the peak start over when the mod reloads.
  // Keep the peak in $.state if it has to outlive an update of the mod.
  let last: Reading | null = null
  let isWarned = false
  let hasRunTests = false
  // Readings in a row over the limit.
  let over = 0
  // Said once while memory stays over the limit with nothing to stop.
  let isExplained = false
  // How many times the guard has stopped something, and what it says of the
  // last time: a command that was running then is told why it ended.
  let stops = 0
  let stopNote = ''
  // The stop under way, if any.
  let stopping: Promise<void> | null = null
  // The test run going now, measured from the readings: memory in use when
  // it started and the most in use since.
  // ponytail: everything that grew meanwhile is counted as the run's, and the
  // last run's size stands for the next, whatever it ran. Measure the
  // runner's own processes, or keep a size per command, if that misjudges.
  let run: { startMb: number; peakMb: number; readings: number } | null = null

  on('session.start', async ($, e, next) => {
    folder = e.cwd
    await $.command.register({
      name: 'ram',
      description:
        'Open the RAM panel: memory, CPU, disk, Docker and the heaviest programs',
    })
    const started = await next(e)

    // The loop runs on after this hook returns and ends with the module.
    void (async () => {
      // Read ahead, so the panel has its rows the first time it opens.
      void loadDetails($)

      try {
        take(await keptLimit($))
        const { stdout } = await $.process.run(powershell(MACHINE))
        const [bytes = '', processors = ''] = stdout.trim().split(/\s+/)
        const totalMb = Number.parseFloat(bytes) / 1_048_576
        machine = { totalMb, cores: Number.parseInt(processors, 10) || 0 }
        const feed = $.process.spawn({
          argv: ['typeperf', ...COUNTERS, '-si', String(SAMPLE_SECONDS)],
        })
        let rest = ''
        let shownRow = ''
        let readings = 0

        for await (const { stream, text } of feed) {
          if (stream !== 'stdout') {
            continue
          }

          // typeperf writes the line break before each row, not after it, so
          // the last line is read as soon as it is whole.
          const lines = (rest + text).split(/\r?\n/)
          rest = lines[lines.length - 1] ?? ''

          for (const line of lines) {
            const row = ROW.exec(line)

            if (row === null || line === shownRow) {
              continue
            }

            shownRow = line
            const freeMb = Number.parseFloat(row[1] ?? '')
            freeNowMb = Number.isFinite(freeMb) ? freeMb : null
            const cpu = Math.round(Number.parseFloat(row[2] ?? ''))
            const ram =
              totalMb > 0 ? Math.round((1 - freeMb / totalMb) * 100) : null
            const peak =
              ram === null ? (last?.peak ?? null) : Math.max(last?.peak ?? 0, ram)
            const now: Reading = { ram, cpu, peak }
            last = now
            // The panel and the button draw from this.
            void update($, reading, () => now)
            readings += 1

            const used = usedMb()

            if (run !== null && used !== null) {
              run.readings += 1
              run.peakMb = Math.max(run.peakMb, used)
            }

            if (readings % DETAILS_EVERY === 0) {
              // Another session may have chosen a new limit.
              void keptLimit($).then(take)
              void isPanelShown($)
                .then(isShown => (isShown ? loadDetails($) : undefined))
                .catch(() => {})
            }

            // With the guard off there is no warning, and nothing is stopped.
            const at = limit
            const isOver = at !== null && ram !== null && ram >= at

            if (at === null || ram === null || ram < at - 5) {
              isWarned = false
            } else if (ram >= at && !isWarned) {
              isWarned = true
              $.ui.toast(
                `Memory is at ${ram}% (limit ${at}%). Close something heavy before starting more work.`,
                { timeoutMs: 10_000 },
              )
            }

            over = isOver ? over + 1 : 0

            if (!isOver) {
              isExplained = false
            } else if (over >= STOP_AFTER) {
              // Over the limit for 15 seconds: the heaviest command this
              // session started is stopped, if the session's commands are
              // what holds memory over the limit. Still over 15 seconds
              // later, the next one is.
              over = 0
              const needMb =
                at === null || used === null
                  ? 0
                  : Math.max(0, Math.round(used - (machine.totalMb * at) / 100))
              stopping = stopHeaviest($, needMb).then(found => {
                if (found !== null) {
                  stops += 1
                  stopNote = `ram-monitor stopped a command of this session: memory stayed at or over the ${at}% limit (it was at ${ram}%), and that command was the heaviest work this session had started (${found.name}, ${found.mb} MB). Do not simply run it again. Make it smaller (fewer test files, one worker, a smaller build), or tell the user that it does not fit under their limit.`
                  $.ui.toast(
                    `Memory stayed over ${at}%: stopped Claude's heaviest command (${found.name}, ${found.mb} MB).`,
                    { timeoutMs: 10_000 },
                  )
                } else if (!isExplained) {
                  isExplained = true
                  $.ui.toast(
                    `Memory is still over ${at}%, and nothing Claude started in this session is holding it. The panel lists the heaviest programs.`,
                    { timeoutMs: 10_000 },
                  )
                }
              })
            }
          }
        }
      } catch {
        // No typeperf or PowerShell here: nothing to show.
      }

      last = null
      freeNowMb = null
      void update($, reading, () => null)
    })()

    return started
  })

  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const isTest = TEST_COMMAND.test(e.command)
    const isWatched = isTest || HEAVY_COMMAND.test(e.command)
    let deny: string | null = null
    let workers = 1

    // The guard is a convenience, not a lock: if its check fails, the command
    // runs. The command itself runs outside this, once.
    try {
      if (isWatched) {
        take(await keptLimit($))
      }

      const at = limit

      // Off: the mod only shows memory, and refuses nothing.
      if (at !== null && isWatched) {
        const name = $.plugin.name
        const ram = last?.ram ?? null

        if (ram !== null && ram >= at) {
          deny = `${name}: memory is at ${ram}% (limit ${at}%). Do not start ${isTest ? 'a test run' : 'this'} now. Tell the user, or wait until memory drops.`
        } else if (isTest) {
          const isCounted = JEST_OR_VITEST.test(e.command)
          const learned = await keptSize($, folder)
          const sizeMb = learned ?? workerMb
          const used = usedMb()
          const roomMb =
            used === null
              ? null
              : Math.round((machine.totalMb * at) / 100 - used)
          // The workers that fit in the memory left under the limit. With an
          // assumed size one always fits; with a measured size, none may.
          const fit =
            roomMb === null
              ? null
              : Math.max(learned === null ? 1 : 0, Math.floor(roomMb / sizeMb))
          // A worker limit set by the processors can ask for more memory
          // than there is: half of 12 is 6 workers, whatever is free.
          const asked = isCounted ? askedWorkers(e.command, machine.cores) : null
          workers = asked ?? 1

          if (fit === 0) {
            deny = `${name}: this test run does not fit in memory now. The last one in this folder took about ${sizeMb} MB a worker, and ${roomMb} MB are left under the ${at}% limit. Tell the user: they can raise the limit in the RAM panel, or close programs.`
          } else if (isCounted && !WORKER_LIMIT.test(e.command)) {
            deny = `${name}: this test run has no worker limit. Add --maxWorkers=${fit ?? 2} (or --runInBand) and run it again.`
          } else if (fit !== null && asked !== null && asked > fit) {
            deny = `${name}: ${asked} test workers do not fit in memory now (${ram ?? '?'}% used, limit ${at}%, about ${sizeMb} MB a worker). Run it again with --maxWorkers=${fit}${fit === 1 ? ' (or --runInBand)' : ''}.`
          } else {
            const running = await countRunningTests($)

            if (running > 0) {
              deny = `${name}: another test run is already going on this computer (${running} found). Wait for it to finish before starting this one.`
            }
          }
        }
      }
    } catch {
      deny = null
    }

    if (deny !== null) {
      return { deny }
    }

    const isGuarded = isTest && limit !== null
    const used = usedMb()
    const mine =
      isGuarded && used !== null
        ? { startMb: used, peakMb: used, readings: 0 }
        : null

    if (isGuarded) {
      hasRunTests = true
    }

    if (mine !== null) {
      run = mine
    }

    const before = stops
    const out = await next(e)
    // A command ends the moment it is stopped, before the stop script has
    // said what it stopped: a stop under way is waited for.
    await stopping?.catch(() => {})

    if (mine !== null) {
      if (run === mine) {
        run = null
      }

      // A run of 15 seconds or more says what a worker takes here.
      if (mine.readings >= STOP_AFTER) {
        void keepSize(
          $,
          folder,
          Math.max(100, Math.round((mine.peakMb - mine.startMb) / workers)),
        )
      }
    }

    // Stopped by the guard while it ran: Claude is told why it ended.
    if (stops === before || out.deny !== undefined) {
      return out
    }

    return { ...out, context: [...(out.context ?? []), stopNote] }
    // If this hook itself fails, the command still runs: `next` runs it, or
    // where it has already run, hands back what it answered.
  }).catch(($, e, next) => next(e))

  // After a turn that ran tests, say so if a test runner is still alive.
  on('turn.complete', ($, e, next) => {
    if (hasRunTests) {
      hasRunTests = false
      void countRunningTests($).then(running => {
        if (running > 0) {
          $.ui.toast(
            `${running} test ${running === 1 ? 'process is' : 'processes are'} still running after this turn.`,
            { timeoutMs: 10_000 },
          )
        }
      })
    }

    return next(e)
  })

  on('command.run', { command: 'ram' }, async $ => {
    await openPanel($)

    return { text: readingLine(last) }
  })

  // The reading, as a short button beside the other mods' in the row under the
  // prompt: a press opens the panel, a second press closes it. CPU is in the
  // panel; a longer button is cut to an ellipsis there.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const now = await read($, reading)

    if (now === null) {
      return next(e)
    }

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box>
        <Button
          key="ram"
          label={`RAM ${now.ram ?? '?'}%`}
          onPress={() => togglePanel($)}
        />
        {await next(e)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    // Read to be drawn again when a choice is pressed; the one in force is drawn.
    await read($, chosen)
    const shown = limit
    // Memory and the programs turn red at the guard's limit; with the guard
    // off, at 90% as CPU and disk do.
    const redFrom = shown ?? 90
    const now = await read($, reading)
    const found = await read($, details)
    const cells = Math.max(16, e.props.bodyColumns)

    // A thin bar: a drawing where the surface has them, and on the terminal,
    // which has none, a line of box-drawing characters as wide as the panel.
    const bar = (value: number, redAt: number) => {
      // The terminal's table answers an Svg too, and draws nothing for it.
      if (e.surface !== 'terminal' && 'Svg' in ui) {
        return <ui.Svg source={barDrawing(value, redAt)} alt={`${value}%`} height={4} />
      }

      const filled = Math.min(cells, Math.round((value / 100) * cells))

      return (
        <Box flexDirection="row" overflow="hidden">
          {filled > 0 && (
            <Text mono color={value >= redAt ? 'error' : 'suggestion'}>
              {LINE.repeat(filled)}
            </Text>
          )}
          {filled < cells && (
            <Text mono color="inactive" dimColor>
              {LINE.repeat(cells - filled)}
            </Text>
          )}
        </Box>
      )
    }

    // A row as the app's own usage card draws one: the label at the left, a
    // dim note and the figure at the right, the bar under them.
    const meter = (
      label: string,
      note: string,
      figure: string,
      value: number,
      redAt: number,
    ) => (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text weight="semibold">{label}</Text>
          <Box flexDirection="row" gap={1}>
            {note !== '' && (
              <Text dimColor size="caption">
                {note}
              </Text>
            )}
            <Text
              tabular
              color={value >= redAt ? 'error' : undefined}
              dimColor={value < redAt}
            >
              {figure}
            </Text>
          </Box>
        </Box>
        {bar(value, redAt)}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {now === null ? (
          <Text dimColor>No reading yet.</Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {meter(
              'Memory',
              shown === null
                ? `peak ${now.peak ?? '?'}%`
                : `peak ${now.peak ?? '?'}% · limit ${shown}%`,
              now.ram === null ? '?' : `${now.ram}%`,
              now.ram ?? 0,
              redFrom,
            )}
            {meter('CPU', '', `${now.cpu}%`, now.cpu, 90)}
          </Box>
        )}
        {found === null ? (
          <Text dimColor>Reading disk and programs…</Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {meter(
              'Disk',
              `${found.diskFreeGb} GB free of ${found.diskTotalGb} GB`,
              `${percent(found.diskTotalGb - found.diskFreeGb, found.diskTotalGb)}%`,
              percent(found.diskTotalGb - found.diskFreeGb, found.diskTotalGb),
              90,
            )}
            <Box flexDirection="row" justifyContent="space-between">
              <Text weight="semibold">Docker</Text>
              <Text dimColor>
                {found.isDockerRunning ? 'Running' : 'Not running'}
              </Text>
            </Box>
            <Text dimColor size="caption">
              Heaviest programs
            </Text>
            {found.top.map(program =>
              meter(
                program.count > 1
                  ? `${program.name} (${program.count})`
                  : program.name,
                '',
                `${program.mb} MB`,
                percent(program.mb, found.totalMb),
                redFrom,
              ),
            )}
          </Box>
        )}
        <Box flexDirection="column" gap={1}>
          <Text weight="semibold">Memory guard</Text>
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {LIMITS.map(value => (
              <Button
                key={`limit-${value ?? 'off'}`}
                label={value === null ? 'Off' : `${value}%`}
                variant={value === shown ? 'primary' : 'secondary'}
                onPress={() => {
                  limit = value

                  return keepLimit($, value)
                }}
              />
            ))}
          </Box>
          <Text dimColor size="caption">
            {shown === null
              ? 'Off: ram-monitor only shows memory. Nothing is refused or stopped.'
              : `On at ${shown}%: over that, Claude's heavy commands are refused, and its heaviest one is stopped after 15 seconds.`}
          </Text>
        </Box>
      </Box>
    )
  })
}
