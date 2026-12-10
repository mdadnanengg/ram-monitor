import type { Register } from 'claude-code'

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

const powershell = (script: string) => [
  'powershell',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  script,
]

export const register: Register = (on, options) => {
  const limit = typeof options.ramLimit === 'number' ? options.ramLimit : 85
  const isGuardOn = options.testGuard !== false
  let ram: number | null = null
  let isWarned = false

  on('session.start', async ($, e, next) => {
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

        for await (const { stream, text } of feed) {
          if (stream !== 'stdout') {
            continue
          }

          // typeperf writes the line break before each row, not after it, so
          // the last line is read as soon as it is whole. A row seen again
          // with the next piece only repeats the same reading.
          const lines = (rest + text).split(/\r?\n/)
          rest = lines[lines.length - 1] ?? ''

          for (const line of lines) {
            const row = ROW.exec(line)

            if (row === null) {
              continue
            }

            const freeMb = Number.parseFloat(row[1] ?? '')
            const cpu = Number.parseFloat(row[2] ?? '')
            ram =
              totalMb > 0 ? Math.round((1 - freeMb / totalMb) * 100) : null
            $.ui.status(`RAM ${ram ?? '?'}% · CPU ${Math.round(cpu)}%`)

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

      ram = null
      $.ui.status(undefined)
    })()

    return started
  })

  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    if (!isGuardOn || !TEST_COMMAND.test(e.command)) {
      return next(e)
    }

    const name = $.plugin.name

    if (JEST_OR_VITEST.test(e.command) && !WORKER_LIMIT.test(e.command)) {
      return {
        deny: `${name}: this test run has no worker limit. Add --maxWorkers=50% (or --runInBand) and run it again.`,
      }
    }

    if (ram !== null && ram >= limit) {
      return {
        deny: `${name}: memory is at ${ram}% (limit ${limit}%). Do not start a test run now. Tell the user, or wait until memory drops.`,
      }
    }

    const running = await $.process
      .run(powershell(RUNNING_TESTS), { timeoutMs: 20_000 })
      .then(ran => Number.parseInt(ran.stdout, 10) || 0)
      .catch(() => 0)

    if (running > 0) {
      return {
        deny: `${name}: another test run is already going on this computer (${running} found). Wait for it to finish before starting this one.`,
      }
    }

    return next(e)
    // The guard is a convenience, not a lock: if it fails, the command runs.
  }).catch(($, e, next) => next(e))
}
