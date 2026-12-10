import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const RAN = {
  exitCode: 0,
  stderr: '',
  isStdoutTruncated: false,
  isStderrTruncated: false,
}

// Stands for the computer: 16000 MB in all, `freeMb` of it free, and
// `running` test runs already going.
const computer = (on: On, { freeMb = 12000, running = 0 } = {}) => {
  const shown: (string | undefined)[] = []

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('ui.status', (_, e) => {
    shown.push(e.text)

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    shown.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => ({
    value: {
      ...RAN,
      stdout: e.argv.join(' ').includes('Win32_Process')
        ? `${running}\r\n`
        : `${16000 * 1_048_576}\r\n`,
    },
  }))
  on('process.spawn', async function* () {
    // The pieces as typeperf really writes them: the line break comes first,
    // and a row arrives in two pieces.
    const pieces = [
      '\r\n"(PDH-CSV 4.0)"',
      ',"\\\\PC\\Memory\\Available MBytes","\\\\PC\\Processor(_Total)\\% Processor Time"',
      '\r\n"12/10/2026 20:53:36.091"',
      `,"${freeMb}.000000","17.280085"`,
    ]

    for (const text of pieces) {
      yield { stream: 'stdout' as const, text }
    }

    // typeperf keeps running for the session's life.
    await new Promise(() => {})

    return { value: { code: 0, signal: null } }
  })

  return shown
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

test('a Jest run with no worker limit is refused; an install is not', async ($, on) => {
  computer(on)

  for (const tool of ['Bash', 'PowerShell'] as const) {
    const refused = await $.tool.call({ tool, command: 'cd app && npx jest src' })
    expect(refused.deny).toMatch(/--maxWorkers=50%/)
  }

  const install = await $.tool.call({ tool: 'Bash', command: 'npm install -D vitest' })
  expect(install.deny).toBeUndefined()

  const limited = await $.tool.call({ tool: 'Bash', command: 'npx vitest run --maxWorkers=50%' })
  expect(limited.deny).toBeUndefined()
})

test('a test run is refused while another one is going', async ($, on) => {
  computer(on, { running: 2 })

  const refused = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(refused.deny).toMatch(/another test run/)

  const other = await $.tool.call({ tool: 'Bash', command: 'npm run build' })
  expect(other.deny).toBeUndefined()
})

test('the reading is shown, and high memory warns and refuses a test run', async ($, on) => {
  const shown = computer(on, { freeMb: 960 })

  await $.session.start(START)

  // The reader runs on after session.start returns: wait for its first line.
  for (let i = 0; i < 1000 && shown.length < 2; i++) {
    await Promise.resolve()
  }

  expect(shown).toContain('RAM 94% · CPU 17%')
  expect(shown.some(text => /Memory is at 94%/.test(text ?? ''))).toBe(true)

  const refused = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(refused.deny).toMatch(/memory is at 94%/)
})

test('the guard can be turned off', { options: { testGuard: false } }, async ($, on) => {
  computer(on, { running: 2 })

  const ran = await $.tool.call({ tool: 'Bash', command: 'npx jest' })
  expect(ran.deny).toBeUndefined()
})
