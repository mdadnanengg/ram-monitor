import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const RAN = {
  exitCode: 0,
  stderr: '',
  isStdoutTruncated: false,
  isStderrTruncated: false,
}

const DETAILS = {
  top: [
    { name: 'chrome', mb: 2100, count: 24 },
    { name: 'node', mb: 900, count: 1 },
  ],
  isDockerRunning: true,
  diskFreeGb: 120,
  diskTotalGb: 475,
}

// Stands for the computer: 16000 MB in all, `freeMb` of it free, and
// `running` test runs already going (a test may change it later).
const computer = (on: On, { freeMb = 12000, running = 0 } = {}) => {
  const pc = { shown: [] as (string | undefined)[], running }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('command.register', () => ({ value: { command: 'ram' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', (_, e) => {
    pc.shown.push(e.text)

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    pc.shown.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => {
    const script = e.argv.join(' ')

    return {
      value: {
        ...RAN,
        stdout: script.includes('Win32_Process')
          ? `${pc.running}\r\n`
          : script.includes('ConvertTo-Json')
            ? `${JSON.stringify(DETAILS)}\r\n`
            : `${16000 * 1_048_576}\r\n`,
      },
    }
  })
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

  return pc
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

// Work the mod leaves running unawaited: wait until it has shown something.
const until = async (isThere: () => boolean) => {
  for (let i = 0; i < 1000 && !isThere(); i++) {
    await Promise.resolve()
  }
}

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
  const pc = computer(on, { freeMb: 960 })

  await $.session.start(START)
  await until(() => pc.shown.length >= 2)

  expect(pc.shown).toContain('RAM 94% · CPU 17%')
  expect(pc.shown.some(text => /Memory is at 94%/.test(text ?? ''))).toBe(true)

  const refused = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(refused.deny).toMatch(/memory is at 94%/)
})

test('the guard can be turned off', { options: { testGuard: false } }, async ($, on) => {
  computer(on, { running: 2 })

  const ran = await $.tool.call({ tool: 'Bash', command: 'npx jest' })
  expect(ran.deny).toBeUndefined()
})

test('a test runner still alive after the turn is reported, once', async ($, on) => {
  const pc = computer(on)
  const END = {
    answer: 'done',
    durationMs: 1,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  } as const

  // A turn that ran no test says nothing, whatever is running.
  pc.running = 1
  await $.turn.complete(END)
  await until(() => pc.shown.length > 0)
  expect(pc.shown).toEqual([])

  pc.running = 0
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  pc.running = 1
  await $.turn.complete(END)
  await until(() => pc.shown.length > 0)
  expect(pc.shown).toEqual(['1 test process is still running after this turn.'])

  await $.turn.complete(END)
  await until(() => pc.shown.length > 1)
  expect(pc.shown.length).toBe(1)
})

const RAM = {
  command: 'ram',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

test('/ram answers with the reading, the session peak and the heaviest programs', async ($, on) => {
  const pc = computer(on, { freeMb: 8000 })

  await $.session.start(START)
  await until(() => pc.shown.length >= 1)

  const ran = await $.command.run(RAM)
  expect(ran.text).toMatch(/RAM 50% \(session peak 50%\) · CPU 17%/)
  expect(ran.text).toMatch(/Disk 120 GB free of 475 GB · Docker running/)
  expect(ran.text).toMatch(/chrome {2}2100 MB \(24 processes\)/)
})

// No session here: the stand-in for typeperf never ends, and a mounted
// drawing waits for such work before it unmounts.
test('the panel draws what /ram loaded, on every surface', async ($, on) => {
  computer(on)
  await $.command.run(RAM)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'ram-monitor',
      component: 'Pane',
      requestId: 'ram-monitor',
      props: {
        title: 'RAM monitor',
        isFocused: false,
        bodyColumns: 40,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 20 },
        view: {},
      },
      surface,
    })

    expect((await ui.find({ type: 'Text', text: /reading/ }))?.text).toBe('No reading yet.')
    expect((await ui.find({ type: 'Text', text: /node/ }))?.text).toBe('  node  900 MB')
    expect((await ui.find({ type: 'Button', key: 'refresh' }))?.text).toBe('Refresh')
    await ui.unmount()
  }
})
