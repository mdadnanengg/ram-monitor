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
const TOTAL_MEMORY = '(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory'
// ponytail: counts node test runners only (Jest, Vitest, Mocha, Playwright).
// Add python.exe and pytest here when Python test runs matter.
const RUNNING_TESTS =
  "@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'node_modules[\\\\/](jest|jest-cli|vitest|mocha|@playwright[\\\\/]test)[\\\\/]' }).Count"
// ponytail: memory per program is the sum of its processes' working sets,
// which counts shared memory more than once. Good enough to rank them.
const DETAILS = [
  '$p = Get-Process',
  "$d = Get-PSDrive $env:SystemDrive.TrimEnd(':')",
  '$top = $p | Group-Object Name | ForEach-Object { [pscustomobject]@{ name = $_.Name; mb = [math]::Round(($_.Group | Measure-Object WorkingSet64 -Sum).Sum / 1MB); count = $_.Count } } | Sort-Object mb -Descending | Select-Object -First 5',
  "[pscustomobject]@{ top = @($top); isDockerRunning = [bool]($p | Where-Object { $_.Name -match '^(com\\.docker\\.backend|dockerd|Docker Desktop)$' }); diskFreeGb = [math]::Round($d.Free / 1GB); diskTotalGb = [math]::Round(($d.Free + $d.Used) / 1GB); totalMb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB) } | ConvertTo-Json -Depth 3 -Compress",
].join('; ')

// A runner counts only where it is the command: at the start, after ; & | (
// or after npx and the like. `npm install vitest` is not a test run.
const AS_COMMAND = String.raw`(?:^|[;&|(]\s*|(?:\b(?:npx|bunx|pnpm|yarn|exec)|\s-m)\s+)`
const TEST_COMMAND = new RegExp(
  AS_COMMAND +
    String.raw`(?:jest|vitest|mocha|pytest|playwright\s+test)\b` +
    String.raw`|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?t(?:est[\w:-]*)?(?=\s|$)` +
    String.raw`|\b(?:go|cargo|dotnet)\s+test\b`,
  'm',
)
const JEST_OR_VITEST = new RegExp(AS_COMMAND + String.raw`(?:jest|vitest)\b`, 'm')
const WORKER_LIMIT =
  /--maxWorkers|--max-workers|\s-w[= ]?\d|--runInBand|\s-i(\s|$)|--no-file-parallelism|--fileParallelism|--poolOptions/

const PANE = 'ram-monitor'
const LINE = '\u2501'
const reading = atom({ plugin: 'ram-monitor', key: 'reading' } as const, null)
const details = atom({ plugin: 'ram-monitor', key: 'details' } as const, null)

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

// What the PowerShell script printed, held to the shape the card draws.
const toDetails = (text: string): Details | null => {
  try {
    const found = JSON.parse(text) as Partial<Details> | null

    if (found === null || !Array.isArray(found.top)) {
      return null
    }

    return {
      top: found.top.slice(0, 5).map(program => ({
        name: String(program.name),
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

const loadDetails = async ($: EngineInterface) => {
  const found = await $.process
    .run(powershell(DETAILS), { timeoutMs: 20_000 })
    .then(ran => toDetails(ran.stdout))
    .catch(() => null)
  await update($, details, () => found)
}

// The card opens at once, as a small floating widget where the surface has
// them (the desktop app) and as an ordinary pane elsewhere; the details fill
// in when they have been read.
const openCard = async ($: EngineInterface) => {
  const opened = $.ui.open({
    id: PANE,
    title: 'RAM monitor',
    placement: 'widget',
  })
  await loadDetails($)
  await opened
}

const toggleCard = async ($: EngineInterface) => {
  const panes = await $.ui.panes()

  if (panes.some(pane => pane.id === PANE && pane.isShown)) {
    return $.ui.close({ id: PANE })
  }

  await openCard($)
}

const readingLine = (now: Reading | null) =>
  now === null
    ? 'No reading yet.'
    : `RAM ${now.ram ?? '?'}% (session peak ${now.peak ?? '?'}%) · CPU ${now.cpu}%`

// Green when low, amber from 70, red from `redAt`.
const level = (value: number, redAt: number) =>
  value >= redAt ? 'error' : value >= 70 ? 'warning' : 'success'

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 100))) : 0

export const register: Register = (on, options) => {
  const limit = typeof options.ramLimit === 'number' ? options.ramLimit : 85
  const isGuardOn = options.testGuard !== false
  // ponytail: the reading and the peak start over when the mod reloads.
  // Keep the peak in $.state if it has to outlive an update of the mod.
  let last: Reading | null = null
  let isWarned = false
  let hasRunTests = false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'ram',
      description:
        'Open the RAM card: memory, CPU, disk, Docker and the heaviest programs',
    })
    const started = await next(e)

    // The loop runs on after this hook returns and ends with the module.
    void (async () => {
      try {
        const { stdout } = await $.process.run(powershell(TOTAL_MEMORY))
        const totalMb = Number.parseFloat(stdout) / 1_048_576
        const feed = $.process.spawn({
          argv: ['typeperf', ...COUNTERS, '-si', String(SAMPLE_SECONDS)],
        })
        let rest = ''
        let shownRow = ''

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
            const cpu = Math.round(Number.parseFloat(row[2] ?? ''))
            const ram =
              totalMb > 0 ? Math.round((1 - freeMb / totalMb) * 100) : null
            const peak =
              ram === null ? (last?.peak ?? null) : Math.max(last?.peak ?? 0, ram)
            const now: Reading = { ram, cpu, peak }
            last = now
            // The button under the prompt and the card both draw from this.
            void update($, reading, () => now)

            if (ram !== null && ram >= limit && !isWarned) {
              isWarned = true
              $.ui.toast(
                `Memory is at ${ram}% (limit ${limit}%). Close something heavy before starting more work.`,
                { timeoutMs: 10_000 },
              )
            } else if (ram !== null && ram < limit - 5) {
              isWarned = false
            }
          }
        }
      } catch {
        // No typeperf or PowerShell here: nothing to show.
      }

      last = null
      void update($, reading, () => null)
    })()

    return started
  })

  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    if (!TEST_COMMAND.test(e.command)) {
      return next(e)
    }

    const name = $.plugin.name

    if (isGuardOn) {
      if (JEST_OR_VITEST.test(e.command) && !WORKER_LIMIT.test(e.command)) {
        return {
          deny: `${name}: this test run has no worker limit. Add --maxWorkers=50% (or --runInBand) and run it again.`,
        }
      }

      const ram = last?.ram ?? null

      if (ram !== null && ram >= limit) {
        return {
          deny: `${name}: memory is at ${ram}% (limit ${limit}%). Do not start a test run now. Tell the user, or wait until memory drops.`,
        }
      }

      const running = await countRunningTests($)

      if (running > 0) {
        return {
          deny: `${name}: another test run is already going on this computer (${running} found). Wait for it to finish before starting this one.`,
        }
      }
    }

    hasRunTests = true

    return next(e)
    // The guard is a convenience, not a lock: if it fails, the command runs.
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
    await openCard($)

    return { text: readingLine(last) }
  })

  // The reading, as a button in the band above the prompt: a press opens the
  // card, a second press closes it. The row under the prompt has room for one
  // mod's button only, so a second one there is cut to an ellipsis.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, reading)

    if (now === null || e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box>
        <Button
          key="ram"
          label={`RAM ${now.ram ?? '?'}% · CPU ${now.cpu}%`}
          onPress={() => toggleCard($)}
        />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, reading)
    const found = await read($, details)

    // A thin bar: one line of box-drawing characters, `cells` wide, the part
    // up to `value` in the level's colour and the rest dim. A Box with a
    // background is a whole text row tall, and rows of them merge into a block.
    const bar = (value: number, redAt: number, cells: number) => {
      const filled = Math.min(cells, Math.round((value / 100) * cells))

      return (
        <Box flexDirection="row" overflow="hidden">
          {filled > 0 && (
            <Text mono color={level(value, redAt)}>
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
    const columns = Math.max(16, e.props.bodyColumns)
    // A program's row: 20 cells of name, the bar, 8 cells of MB, two gaps.
    const programCells = Math.max(6, columns - 30)

    // A label, a note and the percent on one row, the bar under them.
    const meter = (
      label: string,
      value: number | null,
      redAt: number,
      note: string,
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
              weight="bold"
              tabular
              color={value === null ? 'inactive' : level(value, redAt)}
            >
              {value === null ? '?' : `${value}%`}
            </Text>
          </Box>
        </Box>
        {bar(value ?? 0, redAt, columns)}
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
              now.ram,
              limit,
              `peak ${now.peak ?? '?'}% · limit ${limit}%`,
            )}
            {meter('CPU', now.cpu, 90, '')}
          </Box>
        )}
        {found === null ? (
          <Text dimColor>Reading disk and programs…</Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {meter(
              'Disk',
              percent(found.diskTotalGb - found.diskFreeGb, found.diskTotalGb),
              90,
              `${found.diskFreeGb} GB free of ${found.diskTotalGb} GB`,
            )}
            <Box flexDirection="row" justifyContent="space-between">
              <Text weight="semibold">Docker</Text>
              <Text
                color={found.isDockerRunning ? 'success' : 'inactive'}
                dimColor={!found.isDockerRunning}
              >
                {found.isDockerRunning ? 'Running' : 'Not running'}
              </Text>
            </Box>
            <Box flexDirection="column">
              <Text dimColor size="caption">
                Heaviest programs
              </Text>
              {found.top.map(program => (
                <Box flexDirection="row" gap={1}>
                  <Box width={20}>
                    <Text>
                      {(program.count > 1
                        ? `${program.name} (${program.count})`
                        : program.name
                      ).slice(0, 20)}
                    </Text>
                  </Box>
                  {bar(
                    percent(program.mb, found.totalMb),
                    limit,
                    programCells,
                  )}
                  <Box width={8} justifyContent="flex-end">
                    <Text dimColor tabular>
                      {program.mb} MB
                    </Text>
                  </Box>
                </Box>
              ))}
            </Box>
          </Box>
        )}
        {/* As a widget the card is a glance: presses may not reach it. */}
        {e.props.placement !== 'widget' && (
          <Box flexDirection="row" justifyContent="flex-end">
            <Button
              key="refresh"
              label="Refresh"
              onPress={() => loadDetails($)}
            />
          </Box>
        )}
      </Box>
    )
  })
}
